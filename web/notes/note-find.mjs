// A note SHOWING A FOUND PHRASE — buildNoteElement's `find` option (the
// search page). The note's text scrolls inside a fixed height, so a long
// note stays near its square, and the phrase is marked: behind the
// transparent textarea a mirror holds the same text in the same face, with
// the range wrapped in a <mark>; a read-only body wraps the range itself.
// The first keystroke retires the mark (the text under it is moving) —
// find.cleared() tells the host. revealFind scrolls the mark to the middle
// once the note is in the document.
//   find — { start, end } UTF-16 offsets into the text the note shows,
//          cleared() optional

const MARK = 'note-find-mark';

function parts(text, find) {
  const start = Math.max(0, Math.min(find.start | 0, text.length));
  const end = Math.max(start, Math.min(find.end | 0, text.length));
  if (end === start) return null;
  return [text.slice(0, start), text.slice(start, end), text.slice(end)];
}

function fill(el, p) {
  el.replaceChildren();
  el.appendChild(document.createTextNode(p[0]));
  const mark = document.createElement('mark');
  mark.className = MARK;
  mark.textContent = p[1];
  el.appendChild(mark);
  // A trailing newline needs a character after it to take its line.
  el.appendChild(document.createTextNode(p[2] + '​'));
}

export function markFind(noteEl, find) {
  if (!find) return;
  const box = noteEl.querySelector('.note-container');
  if (!box) return;
  noteEl.classList.add('sticky-note-find');
  const ta = box.querySelector('.note-input');
  if (ta) {
    const p = parts(ta.value, find);
    if (!p) return;
    const mirror = document.createElement('div');
    mirror.className = 'note-find-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    fill(mirror, p);
    box.insertBefore(mirror, box.firstChild);
    ta.addEventListener('input', () => {
      mirror.remove();
      if (typeof find.cleared === 'function') find.cleared();
    }, { once: true });
    return;
  }
  const ro = box.querySelector('.note-readonly-body');
  const p = ro && parts(ro.textContent, find);
  if (p) fill(ro, p);
}

export function revealFind(noteEl) {
  const box = noteEl && noteEl.querySelector('.sticky-note-find .note-container');
  const mark = box && box.querySelector('.' + MARK);
  if (!mark || !mark.isConnected) return;
  const b = box.getBoundingClientRect();
  const m = mark.getBoundingClientRect();
  const top = m.top - b.top + box.scrollTop;
  box.scrollTop = Math.max(0, top - (box.clientHeight - m.height) / 2);
}
