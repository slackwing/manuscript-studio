// One behaviour for a note, on every surface (notes review F7).
// createNoteController(note, hooks) → the handler set buildNoteElement takes,
// for the margin, the pad, the modal, the tiles and the veil alike. Every
// change is a field patch through WriteSysNoteAPI. What the writer sees
// changes at once (colour, dims) and goes back if the server refuses; a
// refused write marks the note "not saved" (markSaveFailed) — never an
// alert, never a silent catch. The note leaves a surface (completed,
// deleted) only once the server agrees. Hooks are only what a surface
// genuinely adds:
//   el()        the note's current element (the mark, in-place dims)
//   rerender()  re-mount after a colour change (the chrome follows it)
//   changed(f)  a change the server took: f is the fields — the host
//               mirrors it into its caches and views
//   gone(how)   the note left this surface: 'completed' | 'deleted'
//   remove()    the trash when it is not a plain delete (a margin note on
//               several sentences, a pad's doc-driven delete); may return a
//               promise — a rejection marks the note. null: no trash.
//   local()     what the note shows changed (optimistic, or put back) — a
//               host whose re-renders read a copy syncs it here
//   track(p)    wrap each write (the pad counts writes in flight)
// Anything else (onFocus, onBlur, onInput, onCommit, onHidden, onPinned,
// showManuscriptChip, …) passes through to buildNoteElement.
import { buildNoteElement } from './note-element.mjs';
import { autoResize, markSaveFailed, updateDims } from './note-controls.mjs';
import { revealFind } from './note-find.mjs';
import { publish } from './note-events.mjs';

// Every note write in flight in this document. settled() resolves once they
// have all answered — a page that reloads its notes waits for it, or its GET
// can overtake the last save (the modal closed inside the save debounce:
// the tile came back with the old text).
const inflight = new Set();
export const settled = () => Promise.allSettled([...inflight]);
function inFlight(p) {
  const tracked = Promise.resolve(p);
  inflight.add(tracked);
  const done = () => inflight.delete(tracked);
  tracked.then(done, done);
  return tracked;
}

export function createNoteController(note, hooks) {
  const { el: elOf, rerender, changed, gone, remove, track, local, ...pass } = hooks || {};
  const A = window.WriteSysNoteAPI;
  const write = (p) => inFlight(track ? track(p) : p);
  const el = () => (elOf ? elOf() : null);
  const saved = (fields) => {
    if (note.saveFailed && note.unsavedBody == null) { delete note.saveFailed; markSaveFailed(el(), false); }
    if (changed) changed(fields);
    publish({ type: 'changed', id: note.note_id, fields, origin: note });
  };
  const failed = (what) => (err) => {
    console.warn(`note ${note.note_id}: ${what} failed:`, err && err.message ? err.message : err);
    note.saveFailed = true;
    markSaveFailed(el(), true);
  };
  const left = (how) => () => {
    if (gone) gone(how);
    publish({ type: 'gone', id: note.note_id, how, origin: note });
  };
  const shown = () => { if (local) local(); };
  // Tags and the manuscript link change note.* only once saved; the chips
  // re-render from note.
  const keep = (what, fn) => async (...args) => { try { await fn(...args); } catch (e) { failed(what)(e); } };
  return Object.assign({}, pass, {
    // Resolves once the server has the text; rejects otherwise (the note
    // shows it and retries — note-element's wireText). '' — not null: the
    // server reads a null body as "unchanged".
    onSaveText: async (text) => {
      await write(A.update(note.note_id, { body: text.trim() }));
      note.body = text.trim() || null;
      saved({ body: note.body });
    },
    onColor: (color) => {
      const was = note.color;
      if (color === was) return;
      note.color = color;
      shown();
      if (rerender) rerender();
      write(A.update(note.note_id, { color })).then(() => saved({ color }), (err) => {
        note.color = was;
        failed('recolour')(err);
        shown();
        if (rerender) rerender(); // the fresh element carries the mark
      });
    },
    onDims: (patch) => {
      const was = {};
      Object.keys(patch).forEach((k) => { was[k] = note[k]; });
      Object.assign(note, patch);
      shown();
      if (el()) updateDims(el(), note);
      write(A.update(note.note_id, patch)).then(() => saved(patch), (err) => {
        Object.assign(note, was);
        failed('change')(err);
        shown();
        if (el()) updateDims(el(), note);
      });
    },
    onDelete: remove === null ? null
      : (remove
        ? () => { Promise.resolve().then(remove).catch(failed('delete')); }
        : () => { write(A.remove(note.note_id)).then(left('deleted'), failed('delete')); }),
    onComplete: () => { write(A.complete(note.note_id)).then(left('completed'), failed('complete')); },
    onScorePoints: (points) => {
      write(A.scorePoints(note.note_id, points))
        .then(() => publish({ type: 'scored', id: note.note_id, points, origin: note }), failed('points'));
    },
    onAddTag: keep('add tag', async (name) => {
      const r = await write(A.addTag(note.note_id, name));
      note.tags = (r && r.tags) || note.tags;
      saved({ tags: note.tags });
    }),
    onRemoveTag: keep('remove tag', async (tagId) => {
      await write(A.removeTag(note.note_id, tagId));
      note.tags = (note.tags || []).filter((x) => x.tag_id !== tagId);
      saved({ tags: note.tags });
    }),
    onLinkManuscript: keep('link manuscript', async (mid) => {
      const r = await write(A.linkManuscript(note.note_id, mid));
      note.manuscript_id = r.manuscript_id || null;
      note.manuscript_name = r.manuscript_name || '';
      saved({ manuscript_id: note.manuscript_id, manuscript_name: note.manuscript_name });
    }),
    onUnlinkManuscript: keep('unlink manuscript', async () => {
      await write(A.linkManuscript(note.note_id, 0));
      note.manuscript_id = null;
      note.manuscript_name = '';
      saved({ manuscript_id: null, manuscript_name: '' });
    }),
  });
}

// mountLiveNote(host, note, { onGone, onPinned, lockBody, focus, find }):
// THE note — every chip and control, bound to the API — into host
// (replacing a previous mount): the modal, the grid tiles, the mantras
// veil, the search page. lockBody for someone else's note (the text is
// theirs; chips stay live). find ({start, end}) marks a found range and
// scrolls the text to it (note-find.mjs); typing retires it, so a re-mount
// (a colour change) doesn't mark a stale range. Completing or deleting it
// hands it back (onGone). Returns the element.
export function mountLiveNote(host, note, opts) {
  opts = Object.assign({}, opts || {}, { host });
  const had = host.querySelector(':scope > .sticky-note');
  const focused = !!(had && document.activeElement && had.contains(document.activeElement));
  const el = buildNoteElement(note, createNoteController(note, {
    el: () => host.querySelector(':scope > .sticky-note'),
    rerender: () => mountLiveNote(host, note, opts),
    gone: () => { if (opts.onGone) opts.onGone(note); },
    onPinned: () => { if (opts.onPinned) opts.onPinned(note); },
  }), {
    showDelete: true, showComplete: true, lockBody: !!opts.lockBody,
    find: opts.find ? { start: opts.find.start, end: opts.find.end, cleared: () => { opts.find = null; } } : null,
  });
  if (had) had.replaceWith(el); else host.appendChild(el);
  const ta = el.querySelector('.note-input');
  // The note grows with its text — measured where it is laid out. A host
  // still detached (a grid tile built before it is placed) measures 0 and
  // the text was clipped at the textarea's minimum; so fit again once it is
  // in the document, and once the hand (Caveat) has loaded, whose metrics
  // differ. Then a found range scrolls into view (note-find.mjs).
  const fit = () => {
    if (!el.isConnected) return;
    if (ta) autoResize(ta);
    if (opts.find) revealFind(el);
  };
  if (ta) autoResize(ta);
  if (ta && (focused || opts.focus)) {
    ta.focus();
    try { const n = ta.value.length; ta.setSelectionRange(n, n); } catch (e) { /* not a text control */ }
  }
  requestAnimationFrame(fit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  return el;
}
