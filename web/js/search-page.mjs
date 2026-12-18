// The search page (search.html?id=N&q=…): one search, opened by the top
// bar's Enter as its own tab (tabs.mjs openSearch). The server finds
// everything (GET /api/search — internal/search, the one matching rule);
// this page shows it, newest created first in each section:
//   notes  every note holding the phrase, ONCE PER OCCURRENCE — THE note
//          tile, live, its text scrolled to that occurrence and marked
//          (the note's `find` option). Copies follow each other's edits.
//   cards  one full-width card per occurrence in a pad, a sketch variation
//          or a manuscript: the match with a few lines around it. A card
//          is a link — the shell's router opens (or focuses) its tab at the
//          spot (pad: scratchpad/find.mjs; book: #at=, position-restore).

const q = (new URLSearchParams(location.search).get('q') || '').trim();
const root = document.getElementById('search-root');
const $ = (sel) => root.querySelector(sel);
const esc = (t) => window.escapeHTML(t);

function head() {
  const h = $('.search-head');
  h.innerHTML = (window.WriteSysIcons ? window.WriteSysIcons.search(20) : '') + '<span class="search-terms"></span>';
  h.querySelector('.search-terms').textContent = q;
  document.title = q + ' — Search';
}

function shortDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

// ---- notes -----------------------------------------------------------------

function renderNotes(hits) {
  const W = window.WriteSysNoteWidget;
  const section = $('#search-notes');
  const grid = section.querySelector('.search-notes');
  grid.replaceChildren();
  hits.forEach((h) => {
    const tile = W.buildNoteTile(h.note, {
      find: { start: h.start, end: h.end },
      onGone: () => removeNote(h.note.note_id),
    });
    tile.dataset.find = h.note.body.slice(h.start, h.end); // what this copy marks
    grid.appendChild(tile);
  });
  section.hidden = !hits.length;
  count(section);
}

const tilesOf = (noteId) => [...root.querySelectorAll(`.note-tile[data-note-id="${CSS.escape(String(noteId))}"]`)];

// Completed or deleted in one copy: every copy goes.
function removeNote(noteId) {
  tilesOf(noteId).forEach((t) => t.remove());
  const section = $('#search-notes');
  section.hidden = !section.querySelector('.note-tile');
  count(section);
}

// A copy re-mounting after another copy's edit marks its occurrence where
// it now is — the nearest one to where it was — or nothing, if it's gone.
function refind(tile) {
  return (rec) => {
    if (!rec.find) return;
    const r = window.WriteSysSearchPhrase.nearest(tile.dataset.find || q, rec.note.body || '', rec.find.start);
    rec.find = r ? { start: r[0], end: r[1] } : null;
  };
}

function followCopies() {
  const W = window.WriteSysNoteWidget;
  W.subscribe((ev) => {
    if (ev.type === 'gone') { removeNote(ev.id); return; }
    if (ev.type !== 'changed') return;
    tilesOf(ev.id).forEach((tile) => W.followNoteChange([tile], ev, refind(tile)));
  });
}

// ---- cards -----------------------------------------------------------------

const LABEL = { manuscript: 'Book', pad: 'Pad', sketch: 'Sketch' };

function hrefOf(c) {
  const find = 'find=' + encodeURIComponent(c.match);
  if (c.kind === 'manuscript') return `./?manuscript_id=${c.manuscript_id}#at=${encodeURIComponent(c.sentence_id)}`;
  if (!c.scratchpad_id) return '';
  const pad = `pad.html?scratchpad_id=${c.scratchpad_id}#scratchpad=${c.scratchpad_id}`;
  if (c.kind === 'pad') return `${pad}&${find}&near=${c.block}.${c.offset}`;
  return `${pad}&sketch=${encodeURIComponent(c.sketch_id)}&variation=${c.ordinal}&${find}&near=${c.offset}.${c.text_length}`;
}

function cardEl(c) {
  const href = hrefOf(c);
  const el = document.createElement(href ? 'a' : 'div');
  el.className = `search-card search-card-${c.kind}` + (href ? '' : ' search-card-homeless');
  if (href) el.href = href;
  else el.title = 'This sketch is in no pad';
  const letter = c.kind === 'sketch' && window.WriteSysEditPane ? ' ' + window.WriteSysEditPane.letterOf(c.ordinal) : '';
  // .card-title names a tab the router opens from this link.
  el.innerHTML = `<div class="search-card-head">
      <span class="search-kind">${esc(LABEL[c.kind] + letter)}</span>
      <span class="card-title">${esc(c.title || '')}</span>
      <span class="search-card-date">${esc(shortDate(c.created_at))}</span>
    </div>
    <div class="search-card-text">${c.cut_before ? '…' : ''}${esc(c.before)}<mark>${esc(c.match)}</mark>${esc(c.after)}${c.cut_after ? '…' : ''}</div>`;
  return el;
}

function renderCards(cards) {
  const section = $('#search-texts');
  const list = section.querySelector('.search-cards');
  list.replaceChildren(...cards.map(cardEl));
  section.hidden = !cards.length;
  count(section);
}

function count(section) {
  const n = section.querySelectorAll('.note-tile, .search-card').length;
  section.querySelector('.home-count').textContent = String(n);
}

function empty(text) {
  const el = $('#search-empty');
  el.textContent = text;
  el.hidden = !text;
}

async function main() {
  head();
  if (!q) { empty('Nothing to search for.'); return; }
  if (!(await window.startSession())) return;
  let data;
  try {
    data = await window.WriteSysHttp.get('api/search?q=' + encodeURIComponent(q));
  } catch (e) {
    empty((e && e.message) || 'Search failed.');
    return;
  }
  renderNotes(data.notes || []);
  renderCards(data.cards || []);
  followCopies();
  if (!(data.notes || []).length && !(data.cards || []).length) empty('Nothing matches.');
  else if (data.truncated) empty('Showing the newest matches only.');
}

main();
