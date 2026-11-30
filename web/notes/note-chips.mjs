// The note's chips and small pickers: dimension dropdowns (type, priority,
// impact), the colour circle and palette, the colour dot, the hide eye, and
// the note square.
import { COLORS, listTaskTypes } from './note-model.mjs';

// A dropdown chip: looks like a tag chip, opens a small option menu.
// loadOptions() → [{ value, label }]; onPick(value).
export function buildDimChip({ cls, value, loadOptions, onPick }) {
  const chip = document.createElement('div');
  chip.className = 'tag-chip dim-chip ' + cls;
  const label = document.createElement('span');
  label.className = 'dim-label';
  label.textContent = value || 'n/a'; // '' = the untyped state
  chip.appendChild(label);
  const caret = document.createElement('span');
  caret.className = 'dim-caret';
  caret.textContent = '▾';
  chip.appendChild(caret);
  chip.addEventListener('click', async (e) => {
    e.stopPropagation();
    document.querySelectorAll('.note-linkpop').forEach((el) => el.remove());
    const pop = document.createElement('div');
    pop.className = 'note-linkpop dim-pop';
    const list = document.createElement('div');
    list.className = 'note-linkpop-list';
    list.innerHTML = '<span class="note-linkpop-empty">Loading…</span>';
    pop.appendChild(list);
    document.body.appendChild(pop);
    // VIEWPORT coordinates (position: fixed), kept on screen: the phone
    // suggest-edit view pins the body at -scrollY, where document
    // coordinates put this menu a screenful above its chip (2026-11-25).
    // Below the chip when it fits, else above.
    const r = chip.getBoundingClientRect();
    const W = 220; // .note-linkpop width (book.css)
    const place = () => {
      const h = pop.offsetHeight || 60;
      const below = r.bottom + 4;
      const top = below + h <= window.innerHeight - 8 ? below : Math.max(8, r.top - 4 - h);
      pop.style.position = 'fixed';
      pop.style.top = top + 'px';
      pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - W - 8)) + 'px';
    };
    place();
    const close = () => { document.removeEventListener('mousedown', outside, true); pop.remove(); };
    const outside = (ev) => { if (!pop.contains(ev.target)) close(); };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);
    let options;
    try { options = await loadOptions(); } catch (err) { options = []; }
    if (!pop.isConnected) return;
    list.innerHTML = options.length ? '' : '<span class="note-linkpop-empty">No options</span>';
    options.forEach((o) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.v = o.value;
      b.textContent = o.label;
      if (o.value === value) b.className = 'dim-current';
      list.appendChild(b);
    });
    place(); // the list has its real height now
    list.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-v]');
      if (!b) return;
      close();
      onPick(b.dataset.v);
    });
  });
  return chip;
}

// THE type chip — one builder for a real note's dims row and the uncreated
// card (2026-10-18). '' = untyped, shown as 'n/a'. Deleted types are never
// offered (a note KEEPING one still shows it). Order: n/a, then NON-task
// types, then task types — each band in the user's settings order.
export function buildTypeChip({ value, onPick }) {
  return buildDimChip({
    cls: 'dim-type',
    value: value || '',
    loadOptions: async () => {
      const live = (await listTaskTypes()).filter((t) => !t.deleted);
      const opt = (t) => ({ value: t.name, label: t.name });
      return [{ value: '', label: 'n/a' }]
        .concat(live.filter((t) => !t.is_task).map(opt))
        .concat(live.filter((t) => t.is_task).map(opt));
    },
    onPick,
  });
}

// The colour circle on a note's corner; hovering reveals the palette (the
// other colours). The 200 ms hide delay lets the cursor travel from the
// circle to the palette. handlers.onColor(color).
export function buildColorCircle(note, handlers) {
  const circle = document.createElement('div');
  circle.className = 'sticky-note-color-circle ' + (note.color ? `color-${note.color}` : 'rainbow');
  const palette = document.createElement('div');
  palette.className = 'sticky-note-palette';
  COLORS.filter((c) => c !== note.color).forEach((color) => {
    const wrapper = document.createElement('div');
    const dot = document.createElement('div');
    dot.className = 'color-circle';
    dot.dataset.color = color;
    dot.style.backgroundColor = `var(--highlight-${color})`;
    dot.addEventListener('click', (e) => {
      e.stopPropagation();
      if (handlers.onColor) handlers.onColor(color);
    });
    wrapper.appendChild(dot);
    palette.appendChild(wrapper);
  });
  circle.appendChild(palette);
  let hideTimer;
  const show = () => { clearTimeout(hideTimer); palette.classList.add('visible'); };
  const hideSoon = () => { hideTimer = setTimeout(() => palette.classList.remove('visible'), 200); };
  circle.addEventListener('mouseenter', show);
  circle.addEventListener('mouseleave', hideSoon);
  palette.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  palette.addEventListener('mouseleave', hideSoon);
  return circle;
}

// A colour dot with a hover palette (settings' task-type colours, the
// criteria row). Its own small horizontal popover — NOT the note palette,
// whose absolute layout only works hanging off a note corner. A failed
// onPick (rejected promise) reverts the dot.
export function buildColorDot({ colors, current, onPick }) {
  const wrap = document.createElement('span');
  wrap.className = 'color-dot-solo';
  const dot = document.createElement('span');
  dot.className = 'color-dot-current';
  const fill = (c) => (c === 'any' ? 'transparent' : c === 'gray' ? '#c9c4b8' : `var(--highlight-${c})`);
  let cur = current;
  const paint = (c) => {
    dot.style.background = fill(c);
    dot.classList.toggle('dot-anyval', c === 'any'); // dashed "any" ring
  };
  paint(cur);
  wrap.appendChild(dot);
  const palette = document.createElement('div');
  palette.className = 'dot-palette';
  (colors || COLORS).forEach((color) => {
    const d = document.createElement('span');
    d.className = 'dot-option';
    d.dataset.color = color;
    d.style.background = fill(color);
    if (color === 'any') d.classList.add('dot-anyval');
    d.addEventListener('click', async (e) => {
      e.stopPropagation();
      const prev = cur;
      cur = color;
      paint(color);
      palette.classList.remove('visible');
      try {
        if (onPick) await onPick(color);
      } catch (err) {
        cur = prev;
        paint(prev);
      }
    });
    palette.appendChild(d);
  });
  wrap.appendChild(palette);
  let hideTimer;
  const show = () => { clearTimeout(hideTimer); palette.classList.add('visible'); };
  const hideSoon = () => { hideTimer = setTimeout(() => palette.classList.remove('visible'), 200); };
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', hideSoon);
  wrap.addEventListener('click', show);
  return wrap;
}

// The eye: hide this note from YOUR view. Two clicks, like the trash — the
// first arms it, the second within 2 s hides; the host drops the note
// (handlers.onHidden). Settings → Note actions is the way back. A note shown
// already hidden flips back with one click (the slashed eye).
function syncHideChip(noteEl, note) {
  const chip = noteEl.querySelector('.hide-chip');
  if (!chip) return;
  chip.innerHTML = note.hidden ? window.WriteSysIcons.eyeOff(14) : window.WriteSysIcons.eye(14);
  chip.classList.toggle('active', !!note.hidden);
  chip.title = note.hidden ? 'Hidden from your view — show it' : 'Hide from your view';
}

export function wireHideChip(noteEl, note, handlers) {
  const chip = noteEl.querySelector('.hide-chip');
  if (!chip) return;
  syncHideChip(noteEl, note);
  let timer = null;
  chip.addEventListener('click', async (e) => {
    e.stopPropagation();
    const was = !!note.hidden;
    if (!was && !chip.classList.contains('confirming')) {
      chip.classList.add('confirming');
      chip.title = 'Click again to hide';
      timer = setTimeout(() => { chip.classList.remove('confirming'); syncHideChip(noteEl, note); }, 2000);
      return;
    }
    clearTimeout(timer);
    chip.classList.remove('confirming');
    try {
      await window.WriteSysNoteAPI.setHidden(note.note_id || note.noteId, !was);
      note.hidden = !was;
      syncHideChip(noteEl, note);
      if (handlers && handlers.onHidden) handlers.onHidden(note.hidden);
    } catch (err) {
      syncHideChip(noteEl, note);
    }
  });
}

// The coloured note square (the one left of highlighted text in a pad), on
// its own — text optional; without it, JUST the square (a sketch widget's
// corner note). completed: the green-check state instead of the colour.
export function buildNoteSquare({ color, completed, text, title, onClick }) {
  const el = document.createElement('span');
  el.className = 'sn-note-ref sn-note-solo color-' + (color || 'yellow') + (completed ? ' sn-note-done' : '');
  if (title) el.title = title;
  el.innerHTML = completed
    ? '<span class="sn-note-ref-sq sn-note-done-sq"><svg width="9" height="9" viewBox="0 0 20 20"><path d="M4 10l4 4 8-8" stroke="currentColor" fill="none" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg></span>'
    : '<span class="sn-note-ref-sq"></span>';
  if (text) {
    const t = document.createElement('span');
    t.className = 'sn-note-ref-text';
    t.textContent = text;
    el.appendChild(t);
  }
  if (onClick) {
    el.style.cursor = 'pointer';
    el.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); onClick(el); });
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  }
  return el;
}
