// The UNCREATED note (2026-11-29): the grey new-note card, one component for
// every place a note can be born — the manuscript margin and its phone stack
// (notes.js), the landing and a board (home.mjs). It LOOKS like the note it
// will become: `defaults` (what the host asks of a new note — a board's
// prescription, Criteria.Prescribe on the server) paint it ahead of time:
// the colour tints the card, the tags sit as chips, a fixed type / priority
// / impact show as static chips. Typing, picking a colour or picking a type
// CREATES it: onCreate(text, dims, textarea) → the host makes the note (and
// may read the textarea again for characters typed during the round trip).
//
//   buildUncreatedNote({
//     variant: 'first' | 'subsequent',   // the full grey UI, or the fading + card
//     defaults: { color, tags, task_type, priority, impact, blocked },
//     placeholder,
//     onCreate(text, dims, textarea),     // dims: {color?, task_type?, priority?, impact?}
//     onTagsList(list, noteEl),           // host extras after "+ tag" (the ↗ attach chip)
//   })
import { typeColor, typeIsTask } from './note-model.mjs';
import { buildTypeChip, buildColorCircle } from './note-chips.mjs';
import { autoResize, markSaveFailed } from './note-controls.mjs';

export function buildUncreatedNote(opts) {
  opts = opts || {};
  const d = opts.defaults || {};
  const subsequent = opts.variant === 'subsequent';
  const noteEl = document.createElement('div');
  noteEl.className = `sticky-note uncreated-note ${subsequent ? 'subsequent' : 'first'}-uncreated`;
  if (d.color) noteEl.classList.add(`color-${d.color}`, 'has-defaults');
  noteEl.innerHTML = (subsequent ? '<div class="uncreated-plus">+</div>' : '') + `
    <div class="note-container">
      <textarea class="note-input" placeholder="Write a note..." rows="3"></textarea>
    </div>
    <div class="sticky-bottom-controls">
      <div class="tags-container">
        <div class="tags-list"></div>
      </div>
    </div>`;
  const textarea = noteEl.querySelector('.note-input');
  if (opts.placeholder) textarea.placeholder = opts.placeholder;
  const list = noteEl.querySelector('.tags-list');

  // onCreate resolves with the created note; a rejection or no note means it
  // was not created — the card says so, and the next keystroke, colour or
  // type tries again.
  let created = false;
  const create = async (dims) => {
    if (created || !opts.onCreate) return;
    created = true;
    let made = null;
    try { made = await opts.onCreate(textarea.value, dims || {}, textarea); }
    catch (e) { console.warn('note not created:', e && e.message ? e.message : e); }
    created = !!made;
    markSaveFailed(noteEl, !made);
  };

  // The dimension chips: a fixed default is a static chip (the host
  // decided); otherwise the live type chip — picking a type creates the note
  // in that type's colour, as typing does.
  const staticChip = (cls, text) => {
    const c = document.createElement('div');
    c.className = `tag-chip dim-chip ${cls}`;
    c.textContent = text;
    return c;
  };
  if (d.task_type) {
    list.appendChild(staticChip('dim-type', d.task_type));
  } else {
    list.appendChild(buildTypeChip({
      value: '',
      onPick: (v) => {
        if (!v) return;
        create({ task_type: v, color: typeColor(v) || d.color || null, priority: typeIsTask(v) ? 'can' : 'none', impact: 'n/a' });
      },
    }));
  }
  if (d.priority && d.priority !== 'none') list.appendChild(staticChip('dim-priority', d.priority));
  if (d.impact && d.impact !== 'n/a') list.appendChild(staticChip('dim-impact', d.impact));
  if (d.blocked) list.appendChild(staticChip('dim-blocked-ro', 'blocked'));
  (d.tags || []).forEach((name) => {
    const chip = document.createElement('div');
    chip.className = 'tag-chip default-tag';
    chip.dataset.tagName = name;
    const span = document.createElement('span');
    span.textContent = name;
    chip.appendChild(span);
    list.appendChild(chip);
  });
  const add = document.createElement('div');
  add.className = 'tag-chip new-tag';
  add.textContent = '+ tag';
  list.appendChild(add);
  if (opts.onTagsList) opts.onTagsList(list, noteEl);

  // The colour circle — the note's own (a default colour wears it, else the
  // rainbow): a colour picks the note's colour AND creates it.
  const circle = buildColorCircle({ color: d.color }, { onColor: (color) => create({ color }) });
  noteEl.appendChild(circle);

  // Reveal: the first card is always full; the + card shows its UI on hover
  // or focus and hides again when neither holds and nothing was made.
  const show = () => { circle.style.opacity = '1'; circle.style.transform = 'scale(1)'; if (subsequent) noteEl.classList.add('hovered'); };
  const hide = () => { if (created) return; circle.style.opacity = '0'; circle.style.transform = 'scale(0.8)'; if (subsequent) noteEl.classList.remove('hovered'); };
  textarea.addEventListener('focus', show);
  if (subsequent) {
    textarea.addEventListener('blur', hide);
    noteEl.addEventListener('mouseenter', show);
    noteEl.addEventListener('mouseleave', () => { if (document.activeElement !== textarea) hide(); });
  }
  // Typing creates — once, on the first non-blank character.
  textarea.addEventListener('input', () => {
    if (textarea.value.trim().length > 0) create({});
    autoResize(textarea);
  });
  return noteEl;
}
