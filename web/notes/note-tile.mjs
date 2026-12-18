// THE note tile — a note in a grid (the landing, a board, the daily board,
// the search page): the live note itself (mountLiveNote — every chip and
// control, bound to the API), then a caption with where it lives, which
// opens the note modal (placements). No frame of its own: the rounded card
// is for manuscripts / scratchpads / boards. Someone else's note keeps its
// text theirs (lockBody). Layout and look: home.css (.note-tile).
//   buildNoteTile(n, { onGone(tile, note), find }) → the tile element
//   tileRecord(tile) → { note, find, mount() } — what a page re-mounts
//   followNoteChange(tiles, ev, refind) — a note 'changed' event reaching
//       every tile of that note on the page: a tile holding ANOTHER copy
//       takes the fields and re-mounts (refind(record) first, for a tile
//       marking a found range); the tile's colour class follows either way
import { mountLiveNote } from './note-controller.mjs';

const records = new WeakMap(); // tile → { note, find, mount }

export function buildNoteTile(n, opts) {
  opts = opts || {};
  const tile = document.createElement('div');
  tile.className = `note-tile color-${window.escapeHTML(n.color || '')}`;
  if (n.completed_at) tile.classList.add('note-done'); // All-notes shows completed
  tile.dataset.noteId = n.note_id;
  if (n.scratchpad_id) tile.dataset.scratchpadId = n.scratchpad_id;
  if (n.manuscript_id) tile.dataset.manuscriptId = n.manuscript_id;
  if (n.sentence_id) tile.dataset.sentenceId = n.sentence_id;

  const slot = document.createElement('div');
  slot.className = 'note-tile-note';
  tile.appendChild(slot);
  const me = (window.currentSession && window.currentSession.username) || '';
  const rec = { note: n, find: opts.find || null };
  rec.mount = () => {
    const el = mountLiveNote(slot, n, {
      lockBody: !!(n.owner && me && n.owner !== me),
      onGone: () => { if (opts.onGone) opts.onGone(tile, n); else tile.remove(); },
      onPinned: () => {},
      find: rec.find,
    });
    // Typing retires the mark (the text under it moves): a later re-mount
    // must not mark a stale range.
    const ta = el.querySelector('.note-input');
    if (ta) ta.addEventListener('input', () => { rec.find = null; }, { once: true });
    return el;
  };
  rec.mount();
  records.set(tile, rec);

  const foot = document.createElement('div');
  foot.className = 'note-tile-foot';
  const ctxBtn = document.createElement('span');
  ctxBtn.className = 'note-tile-ctx';
  ctxBtn.textContent = n.context || 'no context';
  ctxBtn.title = 'Open';
  ctxBtn.setAttribute('role', 'button');
  ctxBtn.tabIndex = 0;
  // The caption opens the note modal (placements); the note itself is
  // live — clicks in it edit.
  const open = () => { if (window.WriteSysNoteModal) window.WriteSysNoteModal.open(n.note_id); };
  ctxBtn.addEventListener('click', open);
  ctxBtn.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
  foot.appendChild(ctxBtn);
  tile.appendChild(foot);
  return tile;
}

export const tileRecord = (tile) => records.get(tile) || null;

export function followNoteChange(tiles, ev, refind) {
  tiles.forEach((tile) => {
    const rec = records.get(tile);
    if (!rec) return;
    if (rec.note !== ev.origin) {
      Object.assign(rec.note, ev.fields);
      if (refind) refind(rec);
      rec.mount();
    }
    if (ev.fields.color) tile.className = tile.className.replace(/\bcolor-\S+/, `color-${rec.note.color}`);
  });
}
