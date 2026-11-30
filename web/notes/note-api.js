/**
 * note-api.js — a PURE CRUD wrapper over /api/notes/* (NOTES_PLAN.md Phase 1c).
 *
 * No cache, no rendering, no rainbow bars — just the app's one transport. The manuscript margin
 * (js/notes.js) keeps its own cache-coupled API logic; this standalone client is
 * what the scratchpad float (Phase 2) and the landing grid (Phase 3) use, so
 * every context speaks the same /api/notes contract.
 *
 * Notes are user-owned with optional context: a note may set any of
 * manuscript_id / sentence_id / scratchpad_id (or none). Create takes whichever
 * context applies.
 */
(function () {
  const BASE = 'api/notes';
  // The app's one transport (auth.js), looked up at call time. Rejects with
  // an ApiError (.status, .data); resolves to the JSON body or null.
  const http = (method, url, body, opts) => window.WriteSysHttp.request(method, url, body, opts);

  const WriteSysNoteAPI = {
    // Create a note. `ctx` carries any of {sentence_id, manuscript_id,
    // scratchpad_id}; color is required (a scratchpad note is born colored).
    create({ color, body = null, priority = 'none', flagged = false, ctx = {} }) {
      return http('POST', BASE, { color, body, priority, flagged, ...ctx }); // { note_id, version }
    },

    update(noteId, fields) {
      return http('PUT', `${BASE}/${noteId}`, fields); // any of {color, body, priority, flagged}
    },

    remove(noteId) {
      return http('DELETE', `${BASE}/${noteId}`);
    },

    // Hide from / show in MY view (note_hide — per viewer; the owner of
    // someone else's note never knows).
    setHidden(noteId, hidden) {
      return http('POST', `${BASE}/${noteId}/${hidden ? 'hide' : 'unhide'}`);
    },

    // Pin to / unpin from the manuscript's daily-tasks board (048).
    setPinned(noteId, pinned) {
      return http('POST', `${BASE}/${noteId}/${pinned ? 'pin' : 'unpin'}`);
    },

    complete(noteId) {
      return http('POST', `${BASE}/${noteId}/complete`);
    },

    // One point_event on a task (027) — repeatable; independent of completion.
    scorePoints(noteId, points) {
      return http('POST', `${BASE}/${noteId}/points`, { points });
    },

    // The picker's feed (NOTE_UI_PLAN.md): notes I may place somewhere —
    // mine, plus others' on manuscripts I hold a role on — newest first.
    // The viewer focused a note (2026-11-25): it joins their last 3, which
    // `recent` lists first. Fire-and-forget.
    touch(noteId) {
      return http('POST', `${BASE}/${noteId}/touch`, undefined, { keepalive: true }).catch(() => {});
    },
    recent(q = '', limit = 40) {
      return http('GET', `${BASE}/recent?q=${encodeURIComponent(q)}&limit=${limit}`); // { notes: [...] }
    },

    // Where a note lives (NOTE_PLACEMENTS_PLAN.md): { sentences: [...], scratchpads: [{..., live}] }.
    placements(noteId) {
      return http('GET', `${BASE}/${noteId}/placements`);
    },
    // Place an existing note on a sentence / take it off one (the note lives on).
    attachSentence(noteId, sentenceId) {
      return http('PUT', `${BASE}/${noteId}/sentences/${encodeURIComponent(sentenceId)}`);
    },
    detachSentence(noteId, sentenceId) {
      return http('DELETE', `${BASE}/${noteId}/sentences/${encodeURIComponent(sentenceId)}`);
    },

    get(noteId) {
      return http('GET', `${BASE}/id/${noteId}`); // the full note {note_id, color, body, priority, flagged, tags, ...}
    },

    tags(noteId) {
      return http('GET', `${BASE}/${noteId}/tags`); // { tags: [...] }
    },

    addTag(noteId, tagName) {
      return http('POST', `${BASE}/${noteId}/tags`, { tag_name: tagName });
    },

    removeTag(noteId, tagId) {
      return http('DELETE', `${BASE}/${noteId}/tags/${tagId}`);
    },

    // Link (manuscriptId != 0) or unlink (0) a note to a manuscript. Returns
    // { manuscript_id, manuscript_name }.
    linkManuscript(noteId, manuscriptId) {
      return http('PUT', `${BASE}/${noteId}/manuscript`, { manuscript_id: manuscriptId });
    },
  };

  if (typeof window !== 'undefined') window.WriteSysNoteAPI = WriteSysNoteAPI;
})();
