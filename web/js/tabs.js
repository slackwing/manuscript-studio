// The tab bar + its LIVE PANELS — real, stateful tabs.
//
// home.html is the SHELL: Home is the landing page itself, and every pin
// (manuscript or scratchpad) gets a PANEL — a same-origin iframe below the
// chrome that is created on first activation and then KEPT ALIVE. Switching
// tabs only flips which panel is visible; nothing reloads, scroll and
// editor state survive. Panels host the existing pages (./?manuscript_id=N,
// pad.html?scratchpad_id=N); framed pages detect the embed and hide their
// own chrome (html.embedded — see book.css) and skip auto-pin.
//
// SPLIT PANE (SPLIT_PANE_PLAN.md): the shell can split the panel area into
// LEFT and RIGHT panes, each with its own tab bar. The split button at the
// strip's right end moves the focused tab right; tabs drag between bars;
// the last right tab leaving (drag or ×) collapses the split. Panels NEVER
// reparent (that reloads an iframe) — pane assignment is a class, position
// is CSS off --split-x. Each pane is its own iframe viewport, so the framed
// pages' 1239px mobile breakpoint fires per pane for free. Home is the
// shell page itself, so it lives in the left pane only and never drags.
//
// Outside the shell (a standalone book page from an old link, settings),
// the bar still renders but tab clicks travel to the shell
// (home.html#tab=<key>) — state lives in ONE place.
//
// The bar is ALWAYS visible: Home first (uncloseable — it's the landing
// page, not a pin), then one tab per pin, each with its own ×. × closes
// what it shows: the panel is destroyed (pads flush their save first).
// Pins live in localStorage (shared across browser tabs); the split layout
// (right-pane keys + divider) does too. Which tab is active in each pane
// and which pane has focus are PER-BROWSER-TAB (sessionStorage) — two
// browser tabs may focus different documents. There is no full-screen mode.
window.WriteSysTabs = (function () {
  const KEY = 'ms_pinned_tabs';
  const SPLIT_KEY = 'ms_split'; // { right: [keys], dividerPct } — shared layout
  const SESSION_KEY = 'ms_split_session'; // { leftActive, rightActive, focused }
  const MIN_PANE = 480; // px — a pane's CONTENT never lays out narrower than this
  const SNAP = 140;     // px — closer than this to a screen edge, the divider magnets shut
  // Inside a panel iframe: no bar, no auto-pin, page hides its own chrome.
  const EMBED = window.WriteSysShell.embedded;
  if (EMBED) document.documentElement.classList.add('embedded');

  // Links — in the shell and inside every panel iframe — go through the
  // LINK ROUTER below (route / onLinkClick): a link to a page the shell
  // hosts becomes a tab move, never a navigation.

  const read = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; }
  };
  const write = (tabs) => {
    localStorage.setItem(KEY, JSON.stringify(tabs));
    reconcileSplit();
    render();
  };

  const splitRead = () => {
    try {
      const s = JSON.parse(localStorage.getItem(SPLIT_KEY)) || {};
      return { right: Array.isArray(s.right) ? s.right : [], dividerPct: Number.isFinite(+s.dividerPct) ? +s.dividerPct : 50 };
    } catch (e) { return { right: [], dividerPct: 50 }; }
  };
  const splitWrite = (s) => localStorage.setItem(SPLIT_KEY, JSON.stringify(s));
  const isSplit = () => splitRead().right.length > 0;
  const paneOf = (key) => (splitRead().right.includes(key) ? 'right' : 'left');

  const bookId = () => parseInt(new URLSearchParams(location.search).get('manuscript_id'), 10) || null;
  const onHomePage = () => /home\.html$/.test(location.pathname);
  const SHELL = !EMBED && onHomePage();
  // 'm42' / 's7877' / 'g1' / 'c1' — settings takes 'g' (gear), the syntax
  // cheatsheet 'c'; 's' is scratchpads'.
  const keyOf = (p) => (p.type === 'settings' ? 'g' : p.type[0]) + p.id;
  const findByKey = (key) => read().find((p) => keyOf(p) === key);
  // WriteSysScratchpadModal starts as a lazy-loader shim (scratchpad-modal.js)
  // that only grows currentId/close once the real module loads — and nothing
  // can be open before that.
  const modal = () => window.WriteSysScratchpadModal || null;
  const openPadId = () => {
    const m = modal();
    return (m && typeof m.currentId === 'function' && m.currentId()) || 0;
  };
  const closePad = () => {
    const m = modal();
    if (m && typeof m.close === 'function') m.close();
  };
  const isPinned = (type, id) => read().some((p) => p.type === type && p.id === id);

  const pin = (type, id, name) => {
    if (!id || isPinned(type, id)) return;
    write([...read(), { type, id, name: name || (type === 'manuscript' ? 'Manuscript' : 'Untitled') }]);
  };
  const unpin = (type, id) => write(read().filter((p) => !(p.type === type && p.id === id)));
  const toggle = (type, id, name) => (isPinned(type, id) ? unpin(type, id) : pin(type, id, name));
  const rename = (type, id, name) => {
    const tabs = read();
    const t = tabs.find((p) => p.type === type && p.id === id);
    if (t && name && t.name !== name) { t.name = name; write(tabs); }
  };

  // ---- per-browser-tab pane state (shell only) ---------------------------
  let leftActive = null; // key | null (null = Home)
  let rightActive = null; // key | null (null = unsplit)
  let focused = 'left'; // which pane keyboard/opens target
  const mru = []; // keys, most recent first — "next most recent" fallbacks
  const touchMru = (key) => {
    if (!key) return;
    const i = mru.indexOf(key);
    if (i >= 0) mru.splice(i, 1);
    mru.unshift(key);
    if (mru.length > 24) mru.pop();
  };
  const mruFallback = (pane, exclude) => {
    const ok = (k) => k && k !== exclude && findByKey(k) && (!isSplit() || paneOf(k) === pane);
    const hit = mru.find(ok);
    if (hit) return hit;
    const pool = read().map(keyOf).filter(ok);
    return pool[0] || null;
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
  // Derived state can go stale (another browser tab unpinned or moved a
  // tab, a pin vanished): prune the right set to live pins, then re-seat
  // any active that no longer sits in its pane.
  const reconcileSplit = () => {
    const s = splitRead();
    const live = s.right.filter((k) => !!findByKey(k));
    if (live.length !== s.right.length) splitWrite({ right: live, dividerPct: s.dividerPct });
    if (!live.length) { rightActive = null; if (focused === 'right') focused = 'left'; }
    else if (!rightActive || paneOf(rightActive) !== 'right') rightActive = mruFallback('right');
    // A vacated LEFT pane falls back to Home (the landing page is its
    // resting state); only the right pane MRU-hops, since it has no Home.
    if (leftActive && (!findByKey(leftActive) || paneOf(leftActive) === 'right')) leftActive = null;
    saveSession();
  };
  const focusedActive = () => (focused === 'right' ? rightActive : leftActive);
  const setFocus = (pane) => {
    if (!SHELL || focused === pane || (pane === 'right' && !isSplit())) return;
    focused = pane;
    revealKey = pane === 'right' ? rightActive : leftActive;
    updateHash();
    saveSession();
    render();
  };

  // ---- tab strip scrolling ----------------------------------------------
  // A bar holding more tabs than fit scrolls (overflow-x) — the wheel does
  // it, and the strip scrolls back to the tab in focus whenever a tab opens
  // or its content is clicked (revealKey is consumed by the next render;
  // revealPane does it without a render).
  let revealKey = null;
  const revealTab = (tab) => {
    const bar = tab && tab.closest('.ms-tabbar');
    if (!bar) return;
    const tr = tab.getBoundingClientRect(), br = bar.getBoundingClientRect();
    if (tr.left < br.left) bar.scrollLeft += tr.left - br.left - 8;
    else if (tr.right > br.right) bar.scrollLeft += tr.right - br.right + 8;
  };
  const revealPane = (pane) => {
    const k = pane === 'right' ? rightActive : leftActive;
    if (k) { revealTab(document.querySelector(`#ms-tabs .ms-tab[data-key="${k}"]`)); return; }
    const bar = document.querySelector('#ms-tabs .ms-tabbar-left'); // Home sits at the far left
    if (bar) bar.scrollLeft = 0;
  };

  // ---- panels (shell only): one kept-alive iframe per activated pin ------
  const panels = new Map(); // key → iframe
  const pendingHash = new Map(); // key → '#…' to load a NEW panel with (link router)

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

  const panelSrc = (p) => (p.type === 'manuscript'
    ? './?manuscript_id=' + p.id
    : (p.type === 'settings' ? 'settings.html'
      : (p.type === 'cheatsheet' ? 'cheatsheet.html'
        : (p.type === 'board' ? 'home.html?view=board&board_id=' + p.id : 'pad.html?scratchpad_id=' + p.id))));

  const ensureFrame = (key) => {
    if (!key || panels.has(key)) return;
    const p = findByKey(key);
    if (!p) return;
    const frame = document.createElement('iframe');
    frame.className = 'ms-panel';
    frame.src = panelSrc(p) + (pendingHash.get(key) || ''); // deep link rides in
    pendingHash.delete(key);
    // Clicks inside an iframe never bubble out — reach in (same-origin) so
    // interacting with a pane focuses it. Pane is computed at event time
    // (the tab may have been dragged across since load).
    frame.addEventListener('load', () => {
      try {
        frame.contentWindow.addEventListener('pointerdown', () => {
          const pane = isSplit() ? paneOf(key) : 'left';
          setFocus(pane);
          revealPane(pane); // even when the pane was already the focused one
        });
      } catch (e) { /* teardown race */ }
    });
    panels.set(key, frame);
    panelsHost().appendChild(frame);
  };

  // paneRoot: the element a page-covering overlay (a modal with its
  // backdrop) attaches to in THIS document — its pane, never the screen.
  // Inside a panel iframe the document IS the pane: body. In the shell,
  // Home is the shell document itself (SPLIT_PANE_PLAN.md §1), so its
  // overlays go in #ms-pane-overlay, a layer with a panel's region (below
  // the chrome, left of the seam when Home is in the left pane) and layout
  // containment — position:fixed inside it fills the layer, not the window
  // (2026-11-29: the note modal opened from Home covered both panes).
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

  // Position everything from state. Panels never move in the DOM — only
  // classes flip. When Home shows in the left pane the host shrinks to the
  // right region (.home-left) so the landing page stays interactive.
  const applyLayout = () => {
    if (!SHELL) return;
    const host = panelsHost();
    const s = splitRead();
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
    ensureDivider(split);
  };

  // Where the reader is in each manuscript panel (key → sentence id), as
  // the panel reports it (renderer rememberPosition → rememberAt). The
  // shell's hash carries the FOCUSED panel's spot — #tab=m1&at=<id> — so a
  // refresh (and a copied link) lands back on the sentence.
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
  // The &at= of a shell hash, as a panel hash (#at=…) for the manuscript
  // panel it names — ridden in by ensureFrame (new) or forwarded (live).
  const atHashOf = (hash) => {
    const m = (hash || '').match(/[#&]at=([^&]+)/);
    return m ? '#at=' + m[1] : '';
  };

  const activate = (key) => {
    if (!SHELL) return;
    if (openPadId()) closePad(); // a windowed modal never sits over a panel
    if (!key) { leftActive = null; focused = 'left'; }
    else {
      const p = findByKey(key);
      if (!p) { leftActive = null; focused = 'left'; applyLayout(); updateHash(); render(); return; }
      const pane = isSplit() ? paneOf(key) : 'left';
      if (pane === 'right') rightActive = key; else leftActive = key;
      focused = pane;
      touchMru(key);
      revealKey = key;
    }
    applyLayout();
    updateHash();
    saveSession();
    render();
  };

  // A pad panel lets go only once its work is saved: a failed save keeps
  // the tab (its status shows the retry), so × never discards writing.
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

  // ---- splitting ---------------------------------------------------------
  // Eligible only when the focused tab is a pin (Home never splits) and
  // another pin remains for the left pane to fall back to.
  const canSplit = () => SHELL && !isSplit() && !!leftActive && read().length >= 2;
  const doSplit = () => {
    if (!canSplit()) return;
    const key = leftActive;
    splitWrite({ right: [key], dividerPct: splitRead().dividerPct });
    rightActive = key;
    leftActive = mruFallback('left', key); // next most recent stays left
    focused = 'right';
    revealKey = key;
    applyLayout();
    updateHash();
    saveSession();
    render();
  };
  const unsplit = (keepLeft) => {
    splitWrite({ right: [], dividerPct: splitRead().dividerPct });
    if (keepLeft) { leftActive = keepLeft; touchMru(keepLeft); }
    rightActive = null;
    focused = 'left';
    applyLayout();
    updateHash();
    saveSession();
    render();
  };

  // ---- divider -----------------------------------------------------------
  // The seam moves freely from edge to edge. A pane's content scales down
  // with it until MIN_PANE, then holds that width and is pushed off its
  // screen edge (chrome.css: left pane slides left, right pane right);
  // within SNAP of an edge the divider magnets shut and parks there as a
  // visible handle (html.ms-split-edge-*) to pull the pane back.
  let dividerPending = null;
  const setEdgeClasses = (pct) => {
    document.documentElement.classList.toggle('ms-split-edge-left', pct <= 0.01);
    document.documentElement.classList.toggle('ms-split-edge-right', pct >= 99.99);
  };
  const ensureDivider = (split) => {
    let d = document.getElementById('ms-split-divider');
    if (!split) { if (d) d.remove(); return; }
    if (d) return;
    d = document.createElement('div');
    d.id = 'ms-split-divider';
    d.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { d.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointers can't capture */ }
      // Iframes swallow pointermove — freeze them for the drag's duration.
      document.documentElement.classList.add('ms-divider-drag');
      dividerPending = null;
    });
    d.addEventListener('pointermove', (e) => {
      if (!document.documentElement.classList.contains('ms-divider-drag')) return;
      let px = Math.min(Math.max(e.clientX, 0), window.innerWidth);
      if (px < SNAP) px = 0; else if (px > window.innerWidth - SNAP) px = window.innerWidth;
      dividerPending = (px / window.innerWidth) * 100;
      document.documentElement.style.setProperty('--split-x', dividerPending + 'vw');
      setEdgeClasses(dividerPending);
    });
    d.addEventListener('pointerup', () => {
      document.documentElement.classList.remove('ms-divider-drag');
      const s = splitRead();
      splitWrite({ right: s.right, dividerPct: dividerPending === null ? s.dividerPct : dividerPending });
      dividerPending = null;
      applyLayout();
      render(); // bar widths track the seam
    });
    d.addEventListener('dblclick', () => {
      const s = splitRead();
      splitWrite({ right: s.right, dividerPct: 50 });
      applyLayout();
      render();
    });
    document.body.appendChild(d);
  };

  // ---- tab drag & drop (the people.js live-reorder pattern) --------------
  let dragKey = null;
  const wireTabDrag = (tab, key) => {
    tab.draggable = true;
    tab.dataset.key = key;
    tab.addEventListener('dragstart', (e) => {
      dragKey = key;
      tab.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', key); } catch (err) { /* IE-ism */ }
    });
    tab.addEventListener('dragend', () => {
      tab.classList.remove('dragging');
      if (dragKey) commitDrag();
      dragKey = null;
    });
  };
  const wireBarDrop = (bar) => {
    bar.addEventListener('dragover', (e) => {
      if (!dragKey) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const dragged = bar.closest('#ms-tabs').querySelector('.ms-tab.dragging');
      if (!dragged) return;
      const target = e.target.closest('.ms-tab');
      if (!target || target === dragged) {
        if (!target && dragged.parentElement !== bar) bar.appendChild(dragged);
        return;
      }
      if (target.classList.contains('ms-tab-home')) { // nothing lands before Home
        if (target.nextSibling !== dragged) target.after(dragged);
        return;
      }
      const r = target.getBoundingClientRect();
      const before = e.clientX < r.left + r.width / 2;
      if (before && target.previousSibling !== dragged) bar.insertBefore(dragged, target);
      else if (!before && target.nextSibling !== dragged) bar.insertBefore(dragged, target.nextSibling);
    });
    bar.addEventListener('drop', (e) => { if (dragKey) e.preventDefault(); });
  };
  // The DOM is the drag's source of truth: read both bars back into pin
  // order + the right set, then re-seat actives if the tab changed panes.
  const commitDrag = () => {
    const strip = document.getElementById('ms-tabs');
    if (!strip) return;
    const bars = [...strip.querySelectorAll('.ms-tabbar')];
    const keysIn = (bar) => (bar ? [...bar.querySelectorAll('.ms-tab[data-key]')].map((t) => t.dataset.key) : []);
    const leftKeys = keysIn(bars[0]);
    const rightKeys = keysIn(bars[1]);
    const wasPane = paneOf(dragKey);
    const pins = read();
    const byKey = new Map(pins.map((p) => [keyOf(p), p]));
    const ordered = [...leftKeys, ...rightKeys].map((k) => byKey.get(k)).filter(Boolean);
    if (ordered.length !== pins.length) { render(); return; } // lost one — bail, re-render truth
    const s = splitRead();
    const wasSplit = s.right.length > 0;
    localStorage.setItem(KEY, JSON.stringify(ordered));
    splitWrite({ right: rightKeys, dividerPct: s.dividerPct });
    if (wasSplit && !rightKeys.length) { unsplit(dragKey); return; } // last tab moved over
    const nowPane = rightKeys.includes(dragKey) ? 'right' : 'left';
    if (nowPane !== wasPane) {
      if (nowPane === 'right') { rightActive = dragKey; if (leftActive === dragKey) leftActive = mruFallback('left', dragKey); }
      else { leftActive = dragKey; if (rightActive === dragKey) rightActive = mruFallback('right', dragKey); }
      focused = nowPane;
      touchMru(dragKey);
    }
    reconcileSplit();
    applyLayout();
    updateHash();
    saveSession();
    render();
  };

  // ---- opening things as tabs --------------------------------------------
  const openTab = (type, id, name) => {
    const existed = isPinned(type, id);
    pin(type, id, name);
    const key = keyOf({ type, id });
    // A NEW tab lands in the focused pane; an existing one stays put.
    if (SHELL && !existed && isSplit() && focused === 'right') {
      const s = splitRead();
      splitWrite({ right: [...s.right, key], dividerPct: s.dividerPct });
    }
    if (SHELL) activate(key);
    else location.href = 'home.html#tab=' + key;
  };
  const openManuscript = (id, name) => openTab('manuscript', id, name);
  const openPad = (id, name) => openTab('scratchpad', id, name);
  const openBoard = (id, name) => openTab('board', id, name);
  // Settings is a NORMAL tab (drags, closes, one instance — pin() dedupes
  // the singleton id); the gear in the header opens it instead of navigating.
  const openSettings = () => openTab('settings', 1, 'Settings');
  // The syntax cheatsheet: the same kind of singleton icon tab (ⓘ in the header).
  const openCheatsheet = () => openTab('cheatsheet', 1, 'Syntax');

  // ---- LINK ROUTER (2026-09-11) ------------------------------------------
  // ONE layer for every same-origin link: a click on any <a href> in the
  // shell or inside a panel iframe, and every programmatic jump through
  // route(href). A target the shell hosts becomes a TAB MOVE, never a
  // navigation:
  //   home.html[?view=…]          → the HOME tab: shell URL swapped in
  //                                 (history entry), landing re-rendered
  //   home.html#tab=k             → tab k (link compat)
  //   ./?manuscript_id=N[#hash]   → that manuscript's tab, pinned on demand;
  //                                 the hash is forwarded into the panel
  //                                 (#note-sentence deep links)
  //   pad.html?scratchpad_id=N    → that pad's tab, pinned on demand
  //   settings.html               → the Settings tab
  //   anything else               → not ours (null): the browser navigates
  // Before this, eight hand-rolled jumps across five files each decided
  // on their own whether to stay in the shell — "← Home" from an All view
  // reloaded the whole site. Panels delegate to the shell's router (its
  // state, its panels); a standalone page pins and lands in the shell.
  const classify = (href, base) => {
    let u;
    try { u = new URL(href, base || location.href); } catch (e) { return null; }
    if (u.origin !== location.origin) return null;
    const file = u.pathname.split('/').pop();
    const q = u.searchParams;
    // A board (BOARDS_PLAN.md) is a landing VIEW that opens as its own tab.
    if (file === 'home.html' && q.get('view') === 'board' && +q.get('board_id')) {
      return { kind: 'tab', type: 'board', id: +q.get('board_id'), hash: u.hash };
    }
    if (file === 'home.html') return { kind: 'home', url: u };
    if (file === 'settings.html') return { kind: 'tab', type: 'settings', id: 1, name: 'Settings', hash: u.hash };
    if (file === 'cheatsheet.html') return { kind: 'tab', type: 'cheatsheet', id: 1, name: 'Syntax', hash: u.hash };
    if (file === 'pad.html' && +q.get('scratchpad_id')) {
      return { kind: 'tab', type: 'scratchpad', id: +q.get('scratchpad_id'), hash: u.hash };
    }
    if ((file === '' || file === 'index.html') && +q.get('manuscript_id')) {
      return { kind: 'tab', type: 'manuscript', id: +q.get('manuscript_id'), hash: u.hash };
    }
    return null;
  };
  // A tab pinned from a bare link still deserves its real name: the
  // landing page's data has it.
  const nameFor = (type, id) => {
    try {
      const d = window.WriteSysHome && window.WriteSysHome.data;
      if (!d) return '';
      if (type === 'manuscript') {
        const m = (d.manuscripts || []).find((x) => x.manuscript_id === id);
        return m ? (m.display_name || m.name || '') : '';
      }
      if (type === 'scratchpad') {
        const s = (d.scratchpads || []).find((x) => x.scratchpad_id === id);
        return s ? (s.title || '') : '';
      }
      if (type === 'board') {
        const b = (d.boards || []).find((x) => x.board_id === id);
        return b ? (b.name || '') : '';
      }
    } catch (e) { /* no landing data */ }
    return '';
  };
  // Forward a hash into a LIVE panel; the same hash again re-dispatches
  // hashchange so the page follows it anew (a new panel loads with the
  // hash in its src — see ensureFrame / pendingHash).
  const forwardHash = (key, hash) => {
    const f = panels.get(key);
    if (!f || !hash) return;
    try {
      const w = f.contentWindow;
      if (w.location.hash === hash) w.dispatchEvent(new Event('hashchange'));
      else w.location.hash = hash;
    } catch (e) { /* teardown race */ }
  };
  const route = (href, opts = {}) => {
    const c = classify(href, opts.base);
    if (!c) return false;
    if (EMBED) {
      // The shell's own router (shell.js); false → the caller navigates.
      return window.WriteSysShell.route(new URL(href, opts.base || location.href).href, { name: opts.name });
    }
    if (!SHELL) {
      // Standalone page: tabs live in the shell — pin here, land there.
      if (c.kind === 'tab') {
        pin(c.type, c.id, opts.name || c.name);
        location.href = 'home.html#tab=' + keyOf(c);
      } else {
        location.href = c.url.href;
      }
      return true;
    }
    if (c.kind === 'home') {
      const m = (c.url.hash || '').match(/[#&]tab=([msgcb]\d+)/);
      if (m && findByKey(m[1])) {
        const at = atHashOf(c.url.hash);
        if (at && m[1][0] === 'm') {
          atByKey.set(m[1], decodeURIComponent(at.slice(4)));
          if (panels.has(m[1])) forwardHash(m[1], at); else pendingHash.set(m[1], at);
        }
        activate(m[1]);
        return true;
      }
      if (location.search !== c.url.search) history.pushState(null, '', 'home.html' + c.url.search);
      activate(null); // its updateHash keeps the search, drops the hash
      if (window.WriteSysHome) {
        // reload(), not render(): a view's data is fetched per URL (the
        // daily view pulls api/daily-tasks) — and the landing should be
        // fresh after whatever happened in a panel.
        window.WriteSysHome._noteDeepLinked = false;
        if (typeof window.WriteSysHome.reload === 'function') window.WriteSysHome.reload();
        else window.WriteSysHome.render();
      }
      return true;
    }
    const key = keyOf(c);
    const live = panels.has(key);
    if (c.hash && !live) pendingHash.set(key, c.hash); // consumed by ensureFrame
    openTab(c.type, c.id, opts.name || c.name || nameFor(c.type, c.id) || undefined);
    if (c.hash && live) forwardHash(key, c.hash);
    return true;
  };
  // Plain left-clicks only: modified clicks, other targets and downloads
  // stay with the browser. The name for a fresh pin comes off the link
  // (a card's title, else the title attribute).
  const onLinkClick = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    // A control INSIDE the link (a card's gear, its "daily tasks" span —
    // role=button) has its own handler; the link itself is not the target.
    const ctl = e.target.closest('a[href], button, [role="button"], input, select, textarea, label');
    if (ctl !== a) return;
    // A same-document fragment ("#", "#note-3") resolves to THIS page's URL
    // and would classify as its own tab — inline references, the edit
    // pane and the settings go-to arrow use such hrefs with their own
    // handlers. Not ours.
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
  // flush first); the pane falls back to its next most recent tab — the
  // right pane collapsing the split when its last tab goes. On a
  // standalone book page, closing your own tab goes home.
  const closeTab = async (p) => {
    const k = keyOf(p);
    if (SHELL && !(await panelLetsGo(k))) return;
    const i = mru.indexOf(k);
    if (i >= 0) mru.splice(i, 1);
    unpin(p.type, p.id); // write() prunes the right set + re-seats actives
    if (SHELL) {
      destroyPanel(k);
      reconcileSplit();
      applyLayout();
      updateHash();
      saveSession();
      render();
      return;
    }
    if (p.type === 'scratchpad' && p.id === openPadId()) closePad();
    if (p.type === 'manuscript' && p.id === bookId()) location.href = 'home.html';
  };

  const render = () => {
    if (EMBED) return; // panels have no bar of their own
    const host = document.getElementById('ms-tabs');
    if (!host) return;
    const pins = read();
    const split = SHELL && isSplit();
    // The tab bar is ALWAYS there (Home anchors it, uncloseable).
    document.documentElement.classList.add('has-ms-tabs');
    host.hidden = false;
    // The bars are rebuilt below; their scroll positions must survive it.
    const keepScroll = {};
    host.querySelectorAll('.ms-tabbar').forEach((b) => { keepScroll[b.classList.contains('ms-tabbar-right') ? 'right' : 'left'] = b.scrollLeft; });
    if (!host.dataset.wheel) {
      host.dataset.wheel = '1';
      host.addEventListener('wheel', (e) => {
        // The strip is chrome: a wheel over it never reaches the page
        // behind (the shell document would scroll under the panels and
        // its scrollbar would wander for no visible reason).
        e.preventDefault();
        const bar = e.target.closest && e.target.closest('.ms-tabbar');
        if (!bar || bar.scrollWidth <= bar.clientWidth + 1) return;
        const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 16 : 1);
        bar.scrollLeft += d;
      }, { passive: false });
    }
    host.replaceChildren();
    host.classList.toggle('split', split);
    const controls = document.getElementById('controls');
    if (controls) {
      const h = Math.round(controls.getBoundingClientRect().height);
      host.style.top = h + 'px';
      // Where the fixed chrome ends — panels start here (CSS has a static
      // fallback so a late measurement can never swallow the header).
      document.documentElement.style.setProperty('--ms-chrome-b', (h + 36) + 'px'); // 36 = strip height (chrome.css)
    }

    const mkTab = (bar, cls, name, active, onClick) => {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'ms-tab ' + cls + (active ? ' active' : '');
      tab.title = name;
      const label = document.createElement('span');
      label.className = 'ms-tab-label';
      label.textContent = name;
      tab.appendChild(label);
      tab.addEventListener('click', onClick);
      bar.appendChild(tab);
      return tab;
    };
    // The active tab's refresh control: same box as the ×, same hover
    // reveal (chrome.css). Pinned tabs reload their iframe; Home — which
    // has no iframe and no other refresh affordance — reloads the landing
    // page's data (points grid, recents) in place (2026-09-11).
    const mkRefresh = (tab, onRefresh) => {
      const r = document.createElement('span');
      r.className = 'ms-tab-refresh';
      r.title = 'Refresh';
      r.textContent = '↻';
      r.addEventListener('click', (e) => { e.stopPropagation(); onRefresh(); });
      tab.appendChild(r);
      return r;
    };
    const mkPinTab = (bar, p, active) => {
      const tab = mkTab(bar, 'ms-tab-' + p.type, p.name, active, () => go(p));
      if (p.type === 'cheatsheet') {
        // Icon tab, like Home and Settings — the ⓘ; title carries the name.
        tab.querySelector('.ms-tab-label').innerHTML =
          '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.5"/>'
          + '<circle cx="8" cy="5" r="1" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M8 7.4v4"/></svg>';
      }
      if (p.type === 'settings') {
        // Icon tab, like Home — the gear; title carries the name.
        tab.querySelector('.ms-tab-label').innerHTML =
          '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">'
          + '<path fill="currentColor" d="M8 4.75a3.25 3.25 0 100 6.5 3.25 3.25 0 000-6.5zM6.5 8a1.5 1.5 0 113 0 1.5 1.5 0 01-3 0z"/>'
          + '<path fill="currentColor" d="M9.4 1l.35 1.8c.4.14.78.33 1.13.55l1.73-.63 1.4 2.42-1.38 1.17a5.6 5.6 0 010 1.38l1.38 1.17-1.4 2.42-1.73-.63c-.35.22-.73.41-1.13.55L9.4 13H6.6l-.35-1.8a5.6 5.6 0 01-1.13-.55l-1.73.63L2 8.86l1.38-1.17a5.6 5.6 0 010-1.38L2 5.14l1.4-2.42 1.73.63c.35-.22.73-.41 1.13-.55L6.6 1h2.8z"/></svg>';
      }
      if (active) {
        // The ACTIVE tab (only) carries a refresh beside its ×. In the
        // shell it reloads the tab's iframe; on a direct page (no panels)
        // it reloads the page (2026-09-11).
        mkRefresh(tab, () => {
          const f = SHELL ? panels.get(keyOf(p)) : null;
          if (f) {
            try { f.contentWindow.location.reload(); } catch (err) { f.setAttribute('src', f.getAttribute('src')); }
          } else if (!SHELL) {
            location.reload();
          }
        });
      }
      const x = document.createElement('span');
      x.className = 'ms-tab-x';
      x.title = 'Close';
      x.textContent = '×';
      x.addEventListener('click', (e) => { e.stopPropagation(); closeTab(p); });
      tab.appendChild(x);
      if (SHELL) wireTabDrag(tab, keyOf(p));
      return tab;
    };
    const mkBar = (side) => {
      const bar = document.createElement('div');
      bar.className = 'ms-tabbar ms-tabbar-' + side
        + (split ? (focused === side ? ' focused' : ' unfocused') : '');
      host.appendChild(bar);
      if (SHELL) wireBarDrop(bar);
      return bar;
    };

    const leftBar = mkBar('left');
    const homeActive = SHELL ? (!leftActive && !openPadId()) : onHomePage();
    // Home wears the house ICON, not a word — a smaller tab (the label
    // span keeps the layout; title carries the name).
    const homeTab = mkTab(leftBar, 'ms-tab-home', 'Home', homeActive, goHome);
    homeTab.querySelector('.ms-tab-label').innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">'
      + '<path fill="currentColor" d="M8 1 1 7h2v7h4v-4h2v4h4V7h2L8 1z"/></svg>';
    if (SHELL && homeActive) {
      mkRefresh(homeTab, () => {
        const H = window.WriteSysHome;
        if (!H) return;
        H._noteDeepLinked = false;
        if (typeof H.reload === 'function') H.reload(); else H.render();
      });
    }

    const activeOf = (p) => {
      if (!SHELL) {
        if (p.type === 'settings') return /settings\.html$/.test(location.pathname);
        if (p.type === 'cheatsheet') return /cheatsheet\.html$/.test(location.pathname);
        return p.type === 'manuscript' ? p.id === bookId() && !openPadId() : p.id === openPadId();
      }
      const k = keyOf(p);
      return split ? (k === leftActive || k === rightActive) : k === leftActive;
    };
    pins.filter((p) => !split || paneOf(keyOf(p)) === 'left')
      .forEach((p) => mkPinTab(leftBar, p, activeOf(p)));
    leftBar.scrollLeft = keepScroll.left || 0;
    if (split) {
      const rightBar = mkBar('right');
      pins.filter((p) => paneOf(keyOf(p)) === 'right')
        .forEach((p) => mkPinTab(rightBar, p, activeOf(p)));
      rightBar.scrollLeft = keepScroll.right || 0;
    }

    // Split button: shell-only, hidden while split (the split ends by
    // dragging or closing the right pane's last tab, not by a button).
    if (SHELL && !split) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'ms-split-btn';
      btn.title = 'Split right';
      btn.disabled = !canSplit();
      btn.innerHTML = (window.WriteSysIcons && window.WriteSysIcons.splitPane)
        ? window.WriteSysIcons.splitPane(13) : '';
      btn.addEventListener('click', doSplit);
      host.appendChild(btn);
    }
    // Reveal LAST: the split button just took its share of the strip, so
    // the bar's width is final only now.
    if (revealKey) {
      revealTab(host.querySelector(`.ms-tab[data-key="${revealKey}"]`));
      revealKey = null;
    }
  };

  if (!EMBED) {
    // Cross-tab sync + late layout (fonts can nudge the header height) +
    // active-tab tracking as (unpinned, windowed) pads open and close.
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY && e.key !== SPLIT_KEY) return;
      if (SHELL) { reconcileSplit(); applyLayout(); }
      render();
    });
    window.addEventListener('resize', render);
    window.addEventListener('scratchpad-modal-opened', render);
    window.addEventListener('scratchpad-modal-closed', render);
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (EMBED) return;
    // The header gear opens Settings as a TAB (pin + panel in the shell;
    // elsewhere it routes to the shell like any tab click).
    const gear = document.getElementById('settings-link');
    if (gear) gear.addEventListener('click', (e) => { e.preventDefault(); openSettings(); });
    const info = document.getElementById('cheatsheet-link');
    if (info) info.addEventListener('click', (e) => { e.preventDefault(); openCheatsheet(); });
    if (SHELL) {
      // Manuscript cards (and every other link) open IN PLACE as tabs —
      // the link router above, installed at module init.
      // Clicking the landing page focuses the left pane.
      document.addEventListener('pointerdown', (e) => {
        if (e.target.closest && (e.target.closest('#ms-tabs') || e.target.closest('#ms-split-divider'))) return;
        setFocus('left');
      });
      // Restore: split layout from localStorage, pane actives from this
      // browser tab's session, then let #tab=m42 (link compat) win focus.
      loadSession();
      reconcileSplit();
      const m = (location.hash || '').match(/[#&]tab=([msgcb]\d+)/);
      if (m && read().some((p) => keyOf(p) === m[1])) {
        const at = atHashOf(location.hash);
        if (at && m[1][0] === 'm') { atByKey.set(m[1], decodeURIComponent(at.slice(4))); pendingHash.set(m[1], at); }
        activate(m[1]);
      }
      [leftActive, rightActive].forEach((k) => touchMru(k));
      applyLayout();
      revealKey = focused === 'right' ? rightActive : leftActive;
      render(); // icons.js has loaded by now — the split button gets its glyph
      return;
    }
    // Standalone book page (old link): opening a manuscript IS opening a
    // tab, so the visit pins it. The display name lands async (renderer's
    // setName retry loop); follow it.
    const id = bookId();
    const nameEl = document.getElementById('mc-name');
    if (id && nameEl) {
      const nameNow = () => (nameEl.textContent || '').trim();
      if (!isPinned('manuscript', id)) pin('manuscript', id, nameNow() || 'Manuscript');
      new MutationObserver(() => {
        const tabs = read();
        const t = tabs.find((p) => p.type === 'manuscript' && p.id === id);
        if (t && nameNow() && t.name !== nameNow()) { t.name = nameNow(); write(tabs); }
      }).observe(nameEl, { childList: true, characterData: true, subtree: true });
    }
    render();
  });
  render();

  // Close a tab from outside (a deleted board): the same full path as its ×
  // — panel destroyed, layout, hash. (A bare unpin left the panel alive and
  // the split open with no tab to close it.)
  const close = (type, id) => {
    const p = read().find((x) => x.type === type && x.id === id);
    return p ? closeTab(p) : undefined;
  };

  // keyFor: a tab's key, so callers never hand-build one ('m' + id).
  const keyFor = (type, id) => keyOf({ type, id });
  return { pin, close, rename, isPinned, render, openManuscript, openPad, openSettings, openCheatsheet, openBoard, activate, rememberAt,
    keyFor, route, paneRoot, _classify: classify };
})();
