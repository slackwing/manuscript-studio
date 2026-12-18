// THE note element. Every place a note shows mounts buildNoteElement; a
// context supplies the note and handlers (createNoteController), never looks.
// Text always goes in via .value / .textContent — never innerHTML — as the
// manuscript widget does (stored-XSS defence; see test-xss-annotation.js).
import { PIN_SVG } from './note-model.mjs';
import { buildColorCircle, wireHideChip } from './note-chips.mjs';
import { renderTags, startTagInput, tagCounts } from './note-tags.mjs';
import { autoResize, twoClick, armStar, markSaveFailed, touchRecent, updateDims, fillReadonlyBody } from './note-controls.mjs';
import { markFind } from './note-find.mjs';

const CHECK_SVG = '<svg width="14" height="14" viewBox="0 0 20 20"><path d="M4 10l4 4 8-8" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TRASH_SVG = '<svg width="14" height="14" viewBox="0 0 20 20"><path d="M6 2h8M3 5h14M5 5l1 12h8l1-12M8 8v6M12 8v6" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round"/></svg>';
const BLOCKED_SVG = '<svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M5.5 5.5l9 9"/></svg>';

// The element's markup. The bottom row is EIGHT fixed slots: the manuscript
// chip spans 1-4 (or empty space), then ⊘ blocked (5), ★ (6), ✓ (7), and the
// trash ALWAYS holds 8 (right-pinned). Blocked / ✓ exist for tasks, ★ for
// anything that scores — updateDims toggles them. The ★ is the POINTER
// surface (award-points): hosts gate it with showPoints. The eye (hide from
// YOUR view, note_hide) sits right of ✓ where a host offers hiding
// (allowHide — the book's notes), read-only notes included.
function markup(note, opts, readOnly, lockBody) {
  const body = (readOnly || lockBody)
    ? '<div class="note-readonly-body"></div>'
    : '<textarea class="note-input" placeholder="Write a note..." rows="3"></textarea>';
  const showComplete = opts.showComplete !== false;
  const hide = opts.allowHide ? '<div class="hide-chip"></div>' : '';
  const actions = readOnly ? hide : [
    showComplete && opts.showPoints !== false
      ? `<div class="points-star" title="Score points — click, type 1-2 digits, Enter or click again">${window.WriteSysIcons.star(14)}</div>` : '',
    showComplete ? `<div class="complete-check" title="Mark complete">${CHECK_SVG}</div>` : '',
    hide,
    opts.showDelete !== false ? `<div class="note-trash" title="Delete note">${TRASH_SVG}</div>` : '',
  ].join('');
  return `
    <div class="note-container">${body}</div>
    <div class="sticky-bottom-controls">
      <div class="tags-container"><div class="tags-list"></div></div>
    </div>
    <div class="priority-flag-container" style="display: ${note.color ? 'flex' : 'none'}">
      <div class="priority-flag-chips">
        <span class="note-ms-slot"></span>
        <div class="blocked-chip" title="Blocked — no further action possible right now (independent of priority/impact)">${BLOCKED_SVG}</div>
        <div class="pin-chip" title="Pin to daily tasks">${PIN_SVG(13)}</div>${actions}
      </div>
    </div>`;
}

// The text. The note owns whether it is saved: savedBody is what the server
// last CONFIRMED; handlers.onSaveText returns a promise that rejects on
// failure, which leaves savedBody alone — the note shows it is not saved
// and the next debounce, blur or re-login sends the text again. Only the
// latest save's outcome counts. unsavedBody (a failed save's text) survives
// a re-render until a save succeeds.
function wireText(noteEl, ta, note, handlers, commit) {
  const shown = note.unsavedBody != null ? note.unsavedBody : (note.body || '');
  ta.value = shown;
  ta.textContent = shown; // readable as text (hasText, innerText), not only as a value
  // 052: a blank note shows its DEFAULT (fill-ins / first words) as the
  // placeholder — typing replaces it, clearing brings it back.
  ta.placeholder = note.default_body || 'Write a note...';
  autoResize(ta);

  let savedBody = note.body || null;
  let saveSeq = 0;
  let saveTimer;
  const saveText = () => {
    const normalized = ta.value.trim() || null;
    if (normalized === savedBody || !handlers.onSaveText) return;
    const seq = ++saveSeq;
    const result = handlers.onSaveText(ta.value);
    if (!result || typeof result.then !== 'function') { savedBody = normalized; return; }
    const sent = ta.value;
    result.then(() => {
      if (seq !== saveSeq) return;
      savedBody = normalized;
      delete note.unsavedBody;
      delete note.saveFailed;
      markSaveFailed(noteEl, false);
    }, (err) => {
      if (seq !== saveSeq) return;
      console.warn('note text not saved:', err && err.message ? err.message : err);
      note.unsavedBody = sent;
      markSaveFailed(noteEl, true);
      document.addEventListener('ms:session-restored', saveText, { once: true });
    });
  };
  ta.addEventListener('focus', () => { touchRecent(note); if (handlers.onFocus) handlers.onFocus(); });
  ta.addEventListener('blur', () => { if (handlers.onBlur) handlers.onBlur(); });
  ta.addEventListener('input', () => {
    autoResize(ta);
    clearTimeout(saveTimer);
    // The owner may intercept (never-mind deletes an emptied note): true
    // means it handled this input, and no save follows.
    if (handlers.onInput && handlers.onInput(ta.value) === true) return;
    saveTimer = setTimeout(saveText, 1000);
  });
  ta.addEventListener('blur', () => {
    commit();
    clearTimeout(saveTimer);
    saveText();
  });
  // A host that put text into the note itself (the margin moving what was
  // typed during a create round trip) asks for it to be saved now.
  ta.addEventListener('ms:save-now', () => { clearTimeout(saveTimer); saveText(); });
}

// The pin (048): its own endpoint, not a note edit — optimistic, reverted
// if the server says no.
function wirePin(noteEl, note, handlers, commit) {
  const chip = noteEl.querySelector('.pin-chip');
  if (!chip) return;
  chip.addEventListener('click', async () => {
    commit();
    const was = note.pinned_at || null;
    note.pinned_at = was ? null : new Date().toISOString();
    updateDims(noteEl, note);
    try {
      await window.WriteSysNoteAPI.setPinned(note.note_id || note.noteId, !was);
      if (handlers.onPinned) handlers.onPinned(note.pinned_at);
    } catch (e) {
      note.pinned_at = was;
      updateDims(noteEl, note);
    }
  });
}

function wireBlocked(noteEl, note, handlers, commit) {
  const chip = noteEl.querySelector('.blocked-chip');
  if (!chip) return;
  chip.addEventListener('click', () => {
    commit();
    note.blocked = !note.blocked;
    chip.classList.toggle('active', note.blocked);
    if (handlers.onDims) handlers.onDims({ blocked: note.blocked });
  });
}

// The tag row: × removes a tag, "+ tag" opens the inline input.
function wireTagRow(noteEl, note, handlers, commit) {
  const list = noteEl.querySelector('.tags-list');
  if (!list) return;
  list.addEventListener('click', async (e) => {
    commit();
    if (e.target.classList.contains('tag-chip-remove')) {
      const chip = e.target.closest('.tag-chip');
      if (!handlers.onRemoveTag) return;
      await handlers.onRemoveTag(parseInt(chip.dataset.tagId, 10), chip.dataset.tagName);
      tagCounts.bust();
      renderTags(noteEl, note, handlers);
    } else if (e.target.closest('.new-tag')) {
      startTagInput(noteEl, note, handlers);
    }
  });
}

const CONTROLS = '.note-trash, .complete-check, .points-star, .blocked-chip, .pin-chip, .hide-chip, .dim-chip, .color-circle, .tag-chip, .note-input';

// buildNoteElement(note, handlers, opts):
//   note     — { note_id, color, body, default_body, priority, task_type,
//                impact, blocked, tags:[{tag_id,tag_name}], manuscript_id,
//                manuscript_name, pinned_at, hidden, sketch_id }
//   handlers — createNoteController's set, plus pass-throughs (onFocus,
//                onBlur, onInput, onCommit, onHidden, onPinned, onExpand,
//                showManuscriptChip), all optional
//   opts     — { readOnly (nothing editable), lockBody (someone else's
//                words: text read-only, chips live), showDelete,
//                showComplete, showPoints, allowHide, hideColorCircle,
//                collapsed, expandable, find ({start, end} — the text
//                scrolls in a fixed height with that range marked:
//                note-find.mjs) }
export function buildNoteElement(note, handlers, opts) {
  handlers = handlers || {};
  opts = opts || {};
  const readOnly = !!opts.readOnly;
  const lockBody = !!opts.lockBody && !readOnly;

  const noteEl = document.createElement('div');
  noteEl.className = 'sticky-note';
  if (opts.collapsed) noteEl.classList.add('sticky-note-collapsed');
  if (readOnly) noteEl.classList.add('sticky-note-readonly');
  noteEl.dataset.noteId = note.note_id == null ? '' : String(note.note_id);
  if (note.unsavedBody != null || note.saveFailed) markSaveFailed(noteEl, true);
  noteEl.addEventListener('pointerdown', () => touchRecent(note));
  if (note.color) noteEl.classList.add(`color-${note.color}`);
  noteEl.innerHTML = markup(note, opts, readOnly, lockBody);

  if (!readOnly && !opts.hideColorCircle) noteEl.appendChild(buildColorCircle(note, handlers));
  renderTags(noteEl, note, handlers, opts);
  updateDims(noteEl, note);

  if (readOnly) {
    // A clamped preview, no events. The bottom row is edit-only — except
    // the eye where the host offers hiding (the row then holds it alone).
    fillReadonlyBody(noteEl, note);
    markFind(noteEl, opts.find);
    const row = noteEl.querySelector('.priority-flag-container');
    if (opts.allowHide) row.classList.add('row-hide-only');
    else row.style.display = 'none';
    wireHideChip(noteEl, note, handlers);
    return noteEl;
  }

  // onCommit: any REAL interaction (blur, a chip, a tag) — the margin uses
  // it to commit a just-created note out of its never-mind window.
  const commit = () => { if (handlers.onCommit) handlers.onCommit(); };
  if (lockBody) fillReadonlyBody(noteEl, note);
  const ta = noteEl.querySelector('.note-input');
  if (ta) wireText(noteEl, ta, note, handlers, commit);
  markFind(noteEl, opts.find);
  wirePin(noteEl, note, handlers, commit);
  wireHideChip(noteEl, note, handlers);
  wireBlocked(noteEl, note, handlers, commit);
  wireTagRow(noteEl, note, handlers, commit);
  twoClick(noteEl.querySelector('.note-trash'), () => { if (handlers.onDelete) handlers.onDelete(); });
  twoClick(noteEl.querySelector('.complete-check'), () => { if (handlers.onComplete) handlers.onComplete(); });
  armStar(noteEl.querySelector('.points-star'), handlers);

  // A collapsed card expands on a click anywhere but a control.
  if (opts.collapsed && opts.expandable !== false) {
    noteEl.addEventListener('click', (e) => {
      if (e.target.closest(CONTROLS)) return;
      noteEl.classList.remove('sticky-note-collapsed');
      if (handlers.onExpand) handlers.onExpand();
    });
  }
  return noteEl;
}
