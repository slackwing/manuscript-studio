// The tab bar + its LIVE PANELS — real, stateful tabs.
//
// home.html is the SHELL: Home is the landing page itself, and every pin
// (manuscript, pad, board, settings, cheatsheet) gets a PANEL — a
// same-origin iframe below the chrome, created on first activation and then
// KEPT ALIVE. Switching tabs only flips which panel is visible; nothing
// reloads, scroll and editor state survive. Framed pages detect the embed
// and hide their own chrome (html.embedded — see book.css).
//
// SPLIT PANE (SPLIT_PANE_PLAN.md): the panel area splits into LEFT and
// RIGHT panes, each with its own bar. The split button moves the focused
// tab right; tabs drag between bars; the last right tab leaving collapses
// the split. Panels NEVER reparent (that reloads an iframe) — pane
// assignment is a class, position is CSS off --split-x. Home is the shell
// page itself, so it lives in the left pane only and never drags.
//
// Outside the shell (a standalone book page from an old link, settings),
// the bar still renders but tab clicks travel to the shell
// (home.html#tab=<key>) — state lives in ONE place. Pins and the split are
// shared by every browser tab (layout-store.mjs); which tab is active in
// each pane and which pane has focus are PER-BROWSER-TAB (sessionStorage).
//
// The parts: layout-store (pins + split), classify (the link table),
// strip (the bar, a view), divider, drag. This file owns the state and the
// panels, and is window.WriteSysTabs for the classic scripts.
import {
  STORAGE_KEYS, keyOf, readPins, savePins, onPinsChanged, findByKey, isPinned,
  pin, unpin, rename, readSplit, writeSplit, isSplit, paneOf,
} from './tabs/layout-store.mjs';
import { classify as classifyHref } from './tabs/classify.mjs';
import { renderStrip, revealTab } from './tabs/strip.mjs';
import { ensureDivider, setEdgeClasses } from './tabs/divider.mjs';
import { createTabDrag } from './tabs/drag.mjs';

const SESSION_KEY = 'ms_split_session'; // { leftActive, rightActive, focused }
// Inside a panel iframe: no bar, no auto-pin, the page hides its chrome.
const EMBED = window.WriteSysShell.embedded;
if (EMBED) document.documentElement.classList.add('embedded');
const onHomePage = () => /home\.html$/.test(location.pathname);
const SHELL = !EMBED && onHomePage();
const bookId = () => parseInt(new URLSearchParams(location.search).get('manuscript_id'), 10) || null;
const classify = (href, base) => classifyHref(href, { href: base || location.href, origin: location.origin });

// The windowed pad modal: WriteSysScratchpadModal starts as a lazy-loader
// shim (scratchpad-modal.js) that grows currentId/close only once the real
// module loads — nothing can be open before that.
const padModal = () => window.WriteSysScratchpadModal || null;
const openPadId = () => {
  const m = padModal();
  return (m && typeof m.currentId === 'function' && m.currentId()) || 0;
};
const closePad = () => {
  const m = padModal();
  if (m && typeof m.close === 'function') m.close();
};

// ---- per-browser-tab pane state (shell only) ----
let leftActive = null;  // key | null (null = Home)
let rightActive = null; // key | null (null = unsplit)
let focused = 'left';   // which pane keyboard and opens target
let revealKey = null;   // the tab the next render scrolls into view
const mru = [];         // keys, most recent first — the fallbacks
const touchMru = (key) => {
  if (!key) return;
  const i = mru.indexOf(key);
  if (i >= 0) mru.splice(i, 1);
  mru.unshift(key);
  if (mru.length > 24) mru.pop();
};
const mruFallback = (pane, exclude) => {
  const ok = (k) => k && k !== exclude && findByKey(k) && (!isSplit() || paneOf(k) === pane);
  return mru.find(ok) || readPins().map(keyOf).filter(ok)[0] || null;
};
const saveSession = () => {
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify({ leftActive, rightActive, focused })); } catch (e) { /* private mode */ }
};
const loadSession = () => {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY)) || {};
    leftActive = s.leftActive || null;
    rightActive = s.rightActive || null;
    focused = s.focused === 'right' ? 'right' : 'left';
  } catch (e) { /* defaults stand */ }
};
// Derived state goes stale (another browser tab unpinned or moved a tab):
// prune the right set to live pins, then re-seat any active that no longer
// sits in its pane. A vacated LEFT pane falls back to Home (the landing is
// its resting state); only the right pane MRU-hops, since it has no Home.
const reconcileSplit = () => {
  const s = readSplit();
  const live = s.right.filter((k) => !!findByKey(k));
  if (live.length !== s.right.length) writeSplit({ right: live, dividerPct: s.dividerPct });
  if (!live.length) { rightActive = null; if (focused === 'right') focused = 'left'; }
  else if (!rightActive || paneOf(rightActive) !== 'right') rightActive = mruFallback('right');
  if (leftActive && (!findByKey(leftActive) || paneOf(leftActive) === 'right')) leftActive = null;
  saveSession();
};
const focusedActive = () => (focused === 'right' ? rightActive : leftActive);
onPinsChanged(() => { reconcileSplit(); render(); });

// After any change to the pane state: position the panels, the URL, the
// session, the strip — in that order, every time.
const settle = () => {
  applyLayout();
  updateHash();
  saveSession();
  render();
};

const setFocus = (pane) => {
  if (!SHELL || focused === pane || (pane === 'right' && !isSplit())) return;
  focused = pane;
  revealKey = focusedActive();
  updateHash();
  saveSession();
  render();
};
const revealPane = (pane) => {
  const k = pane === 'right' ? rightActive : leftActive;
  if (k) { revealTab(document.querySelector(`#ms-tabs .ms-tab[data-key="${k}"]`)); return; }
  const bar = document.querySelector('#ms-tabs .ms-tabbar-left'); // Home sits at the far left
  if (bar) bar.scrollLeft = 0;
};

// ---- panels (shell only): one kept-alive iframe per activated pin ----
const panels = new Map();      // key → iframe
const pendingHash = new Map(); // key → '#…' a NEW panel loads with (the link router)
const panelsHost = () => {
  let host = document.getElementById('ms-tab-panels');
  if (!host) {
    host = document.createElement('div');
    host.id = 'ms-tab-panels';
    host.hidden = true;
    document.body.appendChild(host);
  }
  return host;
};
// A search tab's query is its name — the pin carries it.
const PANEL_SRC = {
  search: (id, p) => 'search.html?id=' + id + '&q=' + encodeURIComponent(p.name),
  manuscript: (id) => './?manuscript_id=' + id,
  scratchpad: (id) => 'pad.html?scratchpad_id=' + id,
  board: (id) => 'home.html?view=board&board_id=' + id,
  settings: () => 'settings.html',
  cheatsheet: () => 'cheatsheet.html',
};
const ensureFrame = (key) => {
  if (!key || panels.has(key)) return;
  const p = findByKey(key);
  if (!p) return;
  const frame = document.createElement('iframe');
  frame.className = 'ms-panel';
  frame.src = PANEL_SRC[p.type](p.id, p) + (pendingHash.get(key) || ''); // a deep link rides in
  pendingHash.delete(key);
  // Clicks inside an iframe never bubble out — reach in (same-origin) so
  // interacting with a pane focuses it; the pane is computed at event time
  // (the tab may have been dragged across since).
  frame.addEventListener('load', () => {
    try {
      frame.contentWindow.addEventListener('pointerdown', () => {
        const pane = isSplit() ? paneOf(key) : 'left';
        setFocus(pane);
        revealPane(pane); // even when the pane already had focus
      });
    } catch (e) { /* teardown race */ }
  });
  panels.set(key, frame);
  panelsHost().appendChild(frame);
};

// paneRoot: the element a page-covering overlay (a modal with its backdrop)
// attaches to in THIS document — its pane, never the screen. In a panel the
// document IS the pane: body. In the shell, Home is the shell document
// itself, so its overlays go in #ms-pane-overlay, a layer with a panel's
// region and layout containment — position:fixed inside it fills the
// layer, not the window (2026-11-29: the note modal from Home covered both
// panes).
const paneRoot = () => {
  if (!SHELL) return document.body;
  let el = document.getElementById('ms-pane-overlay');
  if (!el) {
    el = document.createElement('div');
    el.id = 'ms-pane-overlay';
    document.body.appendChild(el);
  }
  return el;
};

// Position everything from state. Panels never move in the DOM — classes
// flip. With Home in the left pane the host shrinks to the right region
// (.home-left) so the landing stays interactive.
const applyLayout = () => {
  if (!SHELL) return;
  const host = panelsHost();
  const s = readSplit();
  const split = s.right.length > 0;
  document.documentElement.classList.toggle('ms-split', split);
  document.documentElement.style.setProperty('--split-x', s.dividerPct + 'vw');
  setEdgeClasses(split ? s.dividerPct : 50);
  ensureFrame(leftActive);
  ensureFrame(rightActive);
  host.classList.toggle('split', split);
  host.classList.toggle('home-left', split && !leftActive);
  paneRoot().classList.toggle('home-left', split && !leftActive); // Home's overlay layer follows its pane
  host.hidden = !split && !leftActive;
  panels.forEach((f, k) => {
    f.classList.toggle('pane-right', split && paneOf(k) === 'right');
    f.classList.toggle('active', k === leftActive || (split && k === rightActive));
  });
  ensureDivider(split, () => { applyLayout(); render(); }); // bar widths track the seam
};

// Where the reader is in each manuscript panel (key → sentence id), as the
// panel reports it (renderer rememberPosition → rememberAt). The shell's
// hash carries the FOCUSED panel's spot — #tab=m1&at=<id> — so a refresh
// (and a copied link) lands back on the sentence.
const atByKey = new Map();
const updateHash = () => {
  const url = new URL(location.href);
  const k = focusedActive();
  const at = k && atByKey.get(k);
  url.hash = k ? 'tab=' + k + (at ? '&at=' + encodeURIComponent(at) : '') : '';
  history.replaceState(null, '', url);
};
const rememberAt = (key, sentenceId) => {
  if (!SHELL || !key || !sentenceId) return;
  atByKey.set(key, sentenceId);
  if (focusedActive() === key) updateHash();
};
// The &at= of a shell hash, as a panel hash (#at=…) for the manuscript panel
// it names — ridden in by ensureFrame (new) or forwarded (live).
const atHashOf = (hash) => {
  const m = (hash || '').match(/[#&]at=([^&]+)/);
  return m ? '#at=' + m[1] : '';
};
const TAB_HASH = /[#&]tab=([msgcbq]\d+)/;
// A shell hash naming a manuscript's spot: remembered, and carried into its
// panel (forwarded live, or ridden in on load).
const takeAt = (key, hash) => {
  const at = atHashOf(hash);
  if (!at || key[0] !== 'm') return;
  atByKey.set(key, decodeURIComponent(at.slice(4)));
  if (panels.has(key)) forwardHash(key, at); else pendingHash.set(key, at);
};

const activate = (key) => {
  if (!SHELL) return;
  if (openPadId()) closePad(); // a windowed modal never sits over a panel
  if (!key) { leftActive = null; focused = 'left'; }
  else if (!findByKey(key)) { leftActive = null; focused = 'left'; applyLayout(); updateHash(); render(); return; }
  else {
    const pane = isSplit() ? paneOf(key) : 'left';
    if (pane === 'right') rightActive = key; else leftActive = key;
    focused = pane;
    touchMru(key);
    revealKey = key;
  }
  settle();
};

// A pad panel lets go only once its work is saved: a failed save keeps the
// tab (its status shows the retry), so × never discards writing.
const panelLetsGo = async (key) => {
  const frame = panels.get(key);
  let ed = null;
  try { ed = frame && frame.contentWindow && frame.contentWindow.WriteSysScratchpad; } catch (e) { return true; }
  if (!ed || typeof ed.isDirty !== 'function' || !ed.isDirty()) return true;
  try { return !!(await ed.saveNow()); } catch (e) { return false; }
};
// Destroy a panel; a live pad flushes its save first (same-origin reach-in).
const destroyPanel = async (key) => {
  const frame = panels.get(key);
  if (!frame) return;
  panels.delete(key);
  try {
    const ed = frame.contentWindow && frame.contentWindow.WriteSysScratchpad;
    if (ed && typeof ed.saveNow === 'function') await ed.saveNow();
  } catch (e) { /* cross-frame teardown races are non-fatal */ }
  frame.remove();
};

// ---- splitting: only from a focused pin (Home never splits), with another
// pin left for the left pane to fall back to ----
const canSplit = () => SHELL && !isSplit() && !!leftActive && readPins().length >= 2;
const doSplit = () => {
  if (!canSplit()) return;
  const key = leftActive;
  writeSplit({ right: [key], dividerPct: readSplit().dividerPct });
  rightActive = key;
  leftActive = mruFallback('left', key); // the next most recent stays left
  focused = 'right';
  revealKey = key;
  settle();
};
const unsplit = (keepLeft) => {
  writeSplit({ right: [], dividerPct: readSplit().dividerPct });
  if (keepLeft) { leftActive = keepLeft; touchMru(keepLeft); }
  rightActive = null;
  focused = 'left';
  settle();
};

// A drag ended: the DOM is its truth — read both bars back into pin order
// and the right set, then re-seat the actives if the tab changed panes.
const commitDrag = (dragKey) => {
  const strip = document.getElementById('ms-tabs');
  if (!strip) return;
  const bars = [...strip.querySelectorAll('.ms-tabbar')];
  const keysIn = (bar) => (bar ? [...bar.querySelectorAll('.ms-tab[data-key]')].map((t) => t.dataset.key) : []);
  const leftKeys = keysIn(bars[0]);
  const rightKeys = keysIn(bars[1]);
  const wasPane = paneOf(dragKey);
  const pins = readPins();
  const byKey = new Map(pins.map((p) => [keyOf(p), p]));
  const ordered = [...leftKeys, ...rightKeys].map((k) => byKey.get(k)).filter(Boolean);
  if (ordered.length !== pins.length) { render(); return; } // lost one — bail, re-render the truth
  const s = readSplit();
  savePins(ordered);
  writeSplit({ right: rightKeys, dividerPct: s.dividerPct });
  if (s.right.length && !rightKeys.length) { unsplit(dragKey); return; } // the last tab moved over
  const nowPane = rightKeys.includes(dragKey) ? 'right' : 'left';
  if (nowPane !== wasPane) {
    if (nowPane === 'right') { rightActive = dragKey; if (leftActive === dragKey) leftActive = mruFallback('left', dragKey); }
    else { leftActive = dragKey; if (rightActive === dragKey) rightActive = mruFallback('right', dragKey); }
    focused = nowPane;
    touchMru(dragKey);
  }
  reconcileSplit();
  settle();
};
const drag = SHELL ? createTabDrag(commitDrag) : null;

// ---- opening things as tabs ----
const openTab = (type, id, name) => {
  const existed = isPinned(type, id);
  pin(type, id, name);
  const key = keyOf({ type, id });
  // A NEW tab lands in the focused pane; an existing one stays put.
  if (SHELL && !existed && isSplit() && focused === 'right') {
    const s = readSplit();
    writeSplit({ right: [...s.right, key], dividerPct: s.dividerPct });
  }
  if (SHELL) activate(key);
  else location.href = 'home.html#tab=' + key;
};
const openManuscript = (id, name) => openTab('manuscript', id, name);
const openPad = (id, name) => openTab('scratchpad', id, name);
const openBoard = (id, name) => openTab('board', id, name);
// Settings and the syntax cheatsheet are NORMAL tabs (they drag, close,
// one instance each — pin() dedupes the singleton id); the header's gear
// and ⓘ open them instead of navigating.
const openSettings = () => openTab('settings', 1, 'Settings');
const openCheatsheet = () => openTab('cheatsheet', 1, 'Syntax');
// Every search is a NEW tab (several stay open side by side); its query is
// its name, its id when it was asked — unique across browser tabs.
let lastSearchId = 0;
const openSearch = (q) => {
  const text = String(q || '').trim().replace(/\s+/g, ' ');
  if (!text) return;
  lastSearchId = Math.max(Date.now(), lastSearchId + 1);
  openTab('search', lastSearchId, text);
};

// ---- LINK ROUTER (2026-09-11): ONE layer for every same-origin link — a
// click on any <a href> in the shell or a panel, and every programmatic
// jump through route(href). A target the shell hosts (classify.mjs)
// becomes a TAB MOVE, never a navigation; the hash of a manuscript link is
// forwarded into its panel (#note-sentence deep links). Panels delegate to
// the shell's router; a standalone page pins and lands in the shell. ----

// A tab pinned from a bare link still deserves its real name: the landing
// page's data has it.
const nameFor = (type, id) => {
  const d = window.WriteSysHome && window.WriteSysHome.data;
  if (!d) return '';
  const row = {
    manuscript: () => (d.manuscripts || []).find((x) => x.manuscript_id === id),
    scratchpad: () => (d.scratchpads || []).find((x) => x.scratchpad_id === id),
    board: () => (d.boards || []).find((x) => x.board_id === id),
  }[type];
  const r = row && row();
  if (!r) return '';
  return (type === 'manuscript' ? (r.display_name || r.name) : type === 'scratchpad' ? r.title : r.name) || '';
};
// Forward a hash into a LIVE panel; the same hash again re-dispatches
// hashchange so the page follows it anew.
const forwardHash = (key, hash) => {
  const f = panels.get(key);
  if (!f || !hash) return;
  try {
    const w = f.contentWindow;
    if (w.location.hash === hash) w.dispatchEvent(new Event('hashchange'));
    else w.location.hash = hash;
  } catch (e) { /* teardown race */ }
};
// Home again: the landing reloads, not just re-renders — a view's data is
// fetched per URL, and it should be fresh after whatever happened in a panel.
const reloadHome = () => {
  const H = window.WriteSysHome;
  if (!H) return;
  H._noteDeepLinked = false;
  if (typeof H.reload === 'function') H.reload(); else H.render();
};
const route = (href, opts = {}) => {
  const c = classify(href, opts.base);
  if (!c) return false;
  if (EMBED) {
    // The shell's own router (shell.js); false → the caller navigates.
    return window.WriteSysShell.route(new URL(href, opts.base || location.href).href, { name: opts.name });
  }
  if (!SHELL) {
    // A standalone page: tabs live in the shell — pin here, land there.
    if (c.kind === 'tab') {
      pin(c.type, c.id, opts.name || c.name);
      location.href = 'home.html#tab=' + keyOf(c);
    } else {
      location.href = c.url.href;
    }
    return true;
  }
  if (c.kind === 'home') {
    const m = (c.url.hash || '').match(TAB_HASH);
    if (m && findByKey(m[1])) {
      takeAt(m[1], c.url.hash);
      activate(m[1]);
      return true;
    }
    if (location.search !== c.url.search) history.pushState(null, '', 'home.html' + c.url.search);
    activate(null); // its updateHash keeps the search, drops the hash
    reloadHome();
    return true;
  }
  const key = keyOf(c);
  const live = panels.has(key);
  if (c.hash && !live) pendingHash.set(key, c.hash); // consumed by ensureFrame
  openTab(c.type, c.id, opts.name || c.name || nameFor(c.type, c.id) || undefined);
  if (c.hash && live) forwardHash(key, c.hash);
  return true;
};
// Plain left-clicks only: modified clicks, other targets and downloads stay
// with the browser. The name for a fresh pin comes off the link (a card's
// title, else its title attribute).
const onLinkClick = (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  // A control INSIDE the link (a card's gear, role=button) has its own
  // handler; the link itself is not the target.
  if (e.target.closest('a[href], button, [role="button"], input, select, textarea, label') !== a) return;
  // A same-document fragment ("#", "#note-3") resolves to THIS page and
  // would classify as its own tab — inline references and the edit pane
  // use such hrefs with their own handlers. Not ours.
  const raw = a.getAttribute('href') || '';
  if (raw.startsWith('#') || /^javascript:/i.test(raw)) return;
  if (!classify(a.href)) return;
  e.preventDefault();
  e.stopPropagation();
  const name = ((a.querySelector('.card-title') || {}).textContent || a.getAttribute('title') || '').trim();
  if (!route(a.href, { name: name || undefined })) location.href = a.href;
};
if (EMBED || SHELL) document.addEventListener('click', onLinkClick, true);

const goHome = () => {
  if (SHELL) { activate(null); return; }
  location.href = 'home.html';
};
const go = (p) => {
  if (SHELL) { activate(keyOf(p)); return; }
  if (p.type === 'manuscript' && p.id === bookId()) { if (openPadId()) closePad(); return; }
  location.href = 'home.html#tab=' + keyOf(p);
};

// Closing a tab (×) closes what it shows: its panel is destroyed (pads
// flush first); the pane falls back to its next most recent tab — the right
// pane collapsing the split when its last tab goes. On a standalone book
// page, closing your own tab goes home.
const closeTab = async (p) => {
  const k = keyOf(p);
  if (SHELL && !(await panelLetsGo(k))) return;
  const i = mru.indexOf(k);
  if (i >= 0) mru.splice(i, 1);
  unpin(p.type, p.id); // → reconcileSplit + render (onPinsChanged)
  if (SHELL) {
    destroyPanel(k);
    reconcileSplit();
    settle();
    return;
  }
  if (p.type === 'scratchpad' && p.id === openPadId()) closePad();
  if (p.type === 'manuscript' && p.id === bookId()) location.href = 'home.html';
};
// A tab's refresh: its panel reloads in the shell; standalone, the page.
const refreshPin = (p) => {
  const f = SHELL ? panels.get(keyOf(p)) : null;
  if (f) {
    try { f.contentWindow.location.reload(); } catch (err) { f.setAttribute('src', f.getAttribute('src')); }
  } else if (!SHELL) {
    location.reload();
  }
};

// Which pins read as active: in the shell, the panes' actives; standalone,
// the page itself (or the windowed pad open over it).
const isActive = (p) => {
  if (!SHELL) {
    if (p.type === 'settings') return /settings\.html$/.test(location.pathname);
    if (p.type === 'cheatsheet') return /cheatsheet\.html$/.test(location.pathname);
    if (p.type === 'search') return /search\.html$/.test(location.pathname) && +new URLSearchParams(location.search).get('id') === p.id;
    return p.type === 'manuscript' ? p.id === bookId() && !openPadId() : p.id === openPadId();
  }
  const k = keyOf(p);
  return isSplit() ? (k === leftActive || k === rightActive) : k === leftActive;
};

function render() {
  if (EMBED) return; // panels have no bar of their own
  const host = document.getElementById('ms-tabs');
  if (!host) return;
  const split = SHELL && isSplit();
  renderStrip(host, {
    shell: SHELL,
    split,
    focused,
    pins: readPins(),
    paneOf,
    homeActive: SHELL ? (!leftActive && !openPadId()) : onHomePage(),
    isActive,
    canSplit: canSplit(),
    revealKey,
  }, {
    go, goHome, close: closeTab, refresh: refreshPin, refreshHome: reloadHome, split: doSplit, drag,
  });
  revealKey = null;
}

if (!EMBED) {
  // Cross-tab sync, late layout (fonts can nudge the header height), and the
  // active tab following (unpinned, windowed) pads as they open and close.
  window.addEventListener('storage', (e) => {
    if (!STORAGE_KEYS.includes(e.key)) return;
    if (SHELL) { reconcileSplit(); applyLayout(); }
    render();
  });
  window.addEventListener('resize', render);
  window.addEventListener('scratchpad-modal-opened', render);
  window.addEventListener('scratchpad-modal-closed', render);
}

document.addEventListener('DOMContentLoaded', () => {
  if (EMBED) return;
  const gear = document.getElementById('settings-link');
  if (gear) gear.addEventListener('click', (e) => { e.preventDefault(); openSettings(); });
  const info = document.getElementById('cheatsheet-link');
  if (info) info.addEventListener('click', (e) => { e.preventDefault(); openCheatsheet(); });
  if (SHELL) {
    // Clicking the landing page focuses the left pane.
    document.addEventListener('pointerdown', (e) => {
      if (e.target.closest && (e.target.closest('#ms-tabs') || e.target.closest('#ms-split-divider'))) return;
      setFocus('left');
    });
    // Restore: the split from localStorage, the pane actives from this
    // browser tab's session, then a #tab=m42 (link compat) wins focus.
    loadSession();
    reconcileSplit();
    const m = (location.hash || '').match(TAB_HASH);
    if (m && findByKey(m[1])) {
      takeAt(m[1], location.hash);
      activate(m[1]);
    }
    [leftActive, rightActive].forEach(touchMru);
    applyLayout();
    revealKey = focusedActive();
    render(); // icons.js has loaded by now — the split button gets its glyph
    return;
  }
  // A standalone book page (old link): opening a manuscript IS opening a
  // tab, so the visit pins it. The display name lands async (the
  // renderer's setName retry loop); follow it.
  const id = bookId();
  const nameEl = document.getElementById('mc-name');
  if (id && nameEl) {
    const nameNow = () => (nameEl.textContent || '').trim();
    if (!isPinned('manuscript', id)) pin('manuscript', id, nameNow() || 'Manuscript');
    new MutationObserver(() => { if (nameNow()) rename('manuscript', id, nameNow()); })
      .observe(nameEl, { childList: true, characterData: true, subtree: true });
  }
  render();
});
render();

// Close a tab from outside (a deleted board): the same full path as its × —
// panel destroyed, layout, hash. (A bare unpin left the panel alive and the
// split open with no tab to close it.)
const close = (type, id) => {
  const p = readPins().find((x) => x.type === type && x.id === id);
  return p ? closeTab(p) : undefined;
};
// keyFor: a tab's key, so callers never hand-build one ('m' + id).
const keyFor = (type, id) => keyOf({ type, id });

window.WriteSysTabs = {
  pin, close, rename, isPinned, render, openManuscript, openPad, openSettings, openCheatsheet, openBoard, openSearch,
  activate, rememberAt, keyFor, route, paneRoot, _classify: classify,
};
