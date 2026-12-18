/**
 * Reveal a search hit in the open pad — where a search page card lands
 * (#scratchpad=N&find=<match>&near=<block>.<offset>, or with
 * &sketch=&variation= and near=<offset> for a sketch widget): scroll it to
 * the middle and flash it.
 *
 * Prose: the hit is (textblock, offset) as the server read the doc
 * (internal/scratchpad TextBlocks — text runs, a noteRef's text, a hard
 * break as "\n"); textOf mirrors that walk. A widget: an offset into the
 * variation's raw text, found again in the rendered preview (markdown and
 * commands render away, so the position is proportional). Either way the
 * match is looked for with the search's own phrase rule
 * (search-phrase.js) nearest where it was — the pad may have changed since
 * the search.
 *
 * The flash is a CSS highlight (::highlight(ms-find-flash): scratchpad.css,
 * and scratch-render.js inside a preview's shadow root) — nothing in the
 * document changes.
 */
import { getActiveView } from './pad-notes.mjs';
import { suspendScrollHolds } from './scroll.mjs';

const FLASH_MS = 2200;

// A textblock's text the server's way, and the doc position of each char.
function textOf(block, start) {
  let text = '';
  const pos = [];
  block.forEach((child, off) => {
    const at = start + 1 + off; // +1: inside the block
    let s = '';
    if (child.isText) s = child.text;
    else if (child.type.name === 'noteRef') s = child.attrs.text || '';
    else if (child.type.name === 'hard_break') s = '\n';
    for (let i = 0; i < s.length; i++) pos.push(child.isText ? at + i : at);
    text += s;
  });
  pos.push(start + 1 + block.content.size); // the end
  return { text, pos };
}

function locate(match, text, hint) {
  const P = window.WriteSysSearchPhrase;
  return P ? P.nearest(match, text, hint) : null;
}

function flash(range) {
  if (!range || typeof Highlight === 'undefined' || !window.CSS || !CSS.highlights) return;
  CSS.highlights.set('ms-find-flash', new Highlight(range));
  setTimeout(() => {
    const h = CSS.highlights.get('ms-find-flash');
    if (h && h.has(range)) CSS.highlights.delete('ms-find-flash');
  }, FLASH_MS);
}

// Scroll the range's first line to the middle of the pad, again as widgets
// above it finish mounting (each one shifts it), then flash.
function settle(host, range) {
  let n = 0;
  const step = () => {
    const r = range.getClientRects()[0] || range.getBoundingClientRect();
    if (!r || (!r.height && !r.width)) return;
    suspendScrollHolds(1500); // deliberate — scroll holds follow, not fight
    const h = host.getBoundingClientRect();
    host.scrollTop += (r.top - h.top) - (host.clientHeight - r.height) / 2;
    if (n === 0) flash(range);
    if (++n < 6) setTimeout(step, 250);
  };
  step();
}

const scrollHost = (el) => (el && el.closest('.spm-editor')) || null;

// Prose: block index b, UTF-16 offset in its text.
export function revealProse(match, block, offset) {
  const view = getActiveView();
  if (!view || !match) return false;
  const blocks = [];
  view.state.doc.descendants((node, pos) => {
    if (node.isTextblock) { blocks.push({ node, pos }); return false; }
    return true;
  });
  const pick = (i, hint) => {
    const b = blocks[i];
    if (!b) return null;
    const t = textOf(b.node, b.pos);
    const r = locate(match, t.text, hint);
    return r ? { from: t.pos[r[0]], to: t.pos[r[1]] } : null;
  };
  let hit = pick(block, offset);
  for (let i = 0; !hit && i < blocks.length; i++) hit = pick(i, 0); // the pad moved on
  if (!hit) return false;
  const a = view.domAtPos(hit.from);
  const z = view.domAtPos(hit.to);
  const range = document.createRange();
  try {
    range.setStart(a.node, a.offset);
    range.setEnd(z.node, z.offset);
  } catch (e) {
    return false; // positions the DOM can't express (an atom's inside)
  }
  const host = scrollHost(view.dom);
  if (host) settle(host, range);
  return true;
}

// Text-node position in an element's text (a shadow preview's).
function pointAt(root, offset) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let node;
  let last = null;
  while ((node = walker.nextNode())) {
    const len = node.textContent.length;
    if (acc + len >= offset) return { node, offset: offset - acc };
    acc += len;
    last = node;
  }
  return last ? { node: last, offset: last.textContent.length } : null;
}

// A sketch widget (found by the caller): offset into the variation's raw
// text; rawLength scales it onto the preview.
export function revealInWidget(widget, match, offset, rawLength) {
  const render = widget && widget.querySelector('.sn-render');
  const book = render && render.shadowRoot && render.shadowRoot.querySelector('.scratch-book');
  if (!book || !match) return false;
  const text = book.textContent || '';
  const hint = rawLength > 0 ? Math.round((offset / rawLength) * text.length) : 0;
  const r = locate(match, text, hint);
  if (!r) return false;
  const a = pointAt(book, r[0]);
  const z = pointAt(book, r[1]);
  if (!a || !z) return false;
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(z.node, z.offset);
  const host = scrollHost(widget);
  if (host) settle(host, range);
  return true;
}
