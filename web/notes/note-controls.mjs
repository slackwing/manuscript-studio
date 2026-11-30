// The note's small behaviours: the controls on its bottom row (two-click
// confirm, the ★ scorer), the not-saved mark, recency, and keeping the row
// in step with the note's dimensions.
import { isTask, canScore, pinnable } from './note-model.mjs';

export function autoResize(ta) {
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
}

// Two-click confirm on an icon (trash, complete): the first click arms it
// for 2 s, the second acts.
export function twoClick(el, action) {
  if (!el) return;
  let count = 0, timer;
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (count === 0) {
      el.classList.add('confirming');
      count = 1;
      timer = setTimeout(() => { el.classList.remove('confirming'); count = 0; }, 2000);
    } else {
      // Back to unarmed: if the action fails and the element stays, the
      // next try asks for confirmation again.
      clearTimeout(timer);
      el.classList.remove('confirming');
      count = 0;
      action();
    }
  });
}

// Scoring points (the yellow star). The first click arms it. While armed:
//   digit  — a point value shown IN PLACE of the star (small, so two digits
//            fit). A second digit lands within 1 s of the first; after that
//            the next digit starts a NEW number. Typing holds it armed.
//   click / Enter — submits the points as one point_event (a task can be
//            scored again and again; completion is independent).
//   Escape — disarms. Armed with nothing typed, it cancels after 2 s.
export function armStar(el, handlers) {
  if (!el) return;
  const starSvg = el.innerHTML;
  let armed = false, points = null, digitOpen = false, digitTimer, disarmTimer;
  const show = () => {
    el.innerHTML = points == null ? starSvg : `<span class="points-entry">${points}</span>`;
  };
  const disarm = () => {
    armed = false; points = null; digitOpen = false;
    clearTimeout(digitTimer); clearTimeout(disarmTimer);
    el.classList.remove('scoring');
    document.removeEventListener('keydown', onKey, true);
    show();
  };
  const finish = () => {
    const p = points;
    disarm();
    if (p != null && handlers.onScorePoints) handlers.onScorePoints(p);
  };
  const onKey = (e) => {
    if (!armed) return;
    if (e.target && /^(input|textarea)$/i.test(e.target.tagName)) return; // never hijack real typing
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault(); e.stopPropagation();
      clearTimeout(disarmTimer);
      const d = parseInt(e.key, 10);
      points = (digitOpen && points != null && points < 10) ? points * 10 + d : d;
      digitOpen = true;
      clearTimeout(digitTimer);
      digitTimer = setTimeout(() => { digitOpen = false; }, 1000);
      show();
    } else if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      finish();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      disarm();
    }
  };
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (armed) { finish(); return; }
    armed = true;
    el.classList.add('scoring');
    document.addEventListener('keydown', onKey, true);
    disarmTimer = setTimeout(() => { if (points == null) disarm(); }, 2000);
  });
}

// A note whose last change did not reach the server says so: a red ring and
// a tooltip, cleared by the next successful save. The state rides the note
// (unsavedBody: text not saved; saveFailed: a refused change), so a
// re-render keeps the mark.
export function markSaveFailed(noteEl, failed) {
  if (!noteEl) return;
  noteEl.classList.toggle('save-failed', !!failed);
  if (failed) noteEl.setAttribute('title', 'Not saved — will retry');
  else if (noteEl.getAttribute('title') === 'Not saved — will retry') noteEl.removeAttribute('title');
}

// The viewer's LAST 3 (2026-11-25): any click into a saved note, or focus in
// its text, tells the server — at most once per note per 20 s. The ↗ picker
// lists those notes first. (Create and update touch server-side.)
const touchedAt = new Map();
export function touchRecent(note) {
  const id = note && (note.note_id || note.noteId);
  const api = window.WriteSysNoteAPI;
  if (!id || !api || !api.touch) return;
  const now = Date.now();
  if ((touchedAt.get(id) || 0) > now - 20000) return;
  touchedAt.set(id, now);
  api.touch(id);
}

// The bottom row follows the note's dimensions: blocked and ✓ exist for
// tasks, ★ for anything that scores, the pin where it can pin.
export function updateDims(noteEl, note) {
  const task = isTask(note);
  const blocked = noteEl.querySelector('.blocked-chip');
  if (blocked) {
    blocked.style.display = task ? '' : 'none';
    blocked.classList.toggle('active', !!note.blocked);
  }
  const pin = noteEl.querySelector('.pin-chip');
  if (pin) {
    pin.style.display = pinnable(note) ? '' : 'none';
    pin.classList.toggle('active', !!note.pinned_at);
    pin.title = note.pinned_at ? 'Pinned to daily tasks' : 'Pin to daily tasks';
  }
  const check = noteEl.querySelector('.complete-check');
  if (check) check.style.display = task ? '' : 'none';
  const star = noteEl.querySelector('.points-star');
  if (star) star.style.display = canScore(note) ? '' : 'none';
}

// A read-only note's text: its own, else its DEFAULT (052 — what a blank
// note shows: its {fill-ins}, else its first words), styled as one.
export function fillReadonlyBody(noteEl, note) {
  const ro = noteEl.querySelector('.note-readonly-body');
  if (!ro) return;
  const own = note.body && String(note.body).trim();
  ro.textContent = own ? note.body : (note.default_body || '(empty note)');
  ro.classList.toggle('note-default-text', !own && !!note.default_body);
}
