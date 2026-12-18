// The tab layout every browser tab shares, in localStorage: the pins (one
// per open manuscript / pad / board / settings / cheatsheet, in strip
// order) and the split (which pins sit in the right pane, where the divider
// is). A change notifies the one listener the shell registers.

const PINS_KEY = 'ms_pinned_tabs';
const SPLIT_KEY = 'ms_split'; // { right: [keys], dividerPct }
export const STORAGE_KEYS = [PINS_KEY, SPLIT_KEY];

// 'm42' / 's7877' / 'g1' / 'c1' / 'b3' / 'q1734…' — settings takes 'g'
// (gear), the syntax cheatsheet 'c', a search 'q' (query); 's' is
// scratchpads'.
const LETTER = { settings: 'g', search: 'q' };
export const keyOf = (p) => (LETTER[p.type] || p.type[0]) + p.id;

export function readPins() {
  try { return JSON.parse(localStorage.getItem(PINS_KEY)) || []; } catch (e) { return []; }
}
// The order as the strip shows it, without notifying (a drag commits the
// order and the split together, then re-seats itself).
export const savePins = (pins) => localStorage.setItem(PINS_KEY, JSON.stringify(pins));

let changed = () => {};
export const onPinsChanged = (fn) => { changed = fn; };
function writePins(pins) {
  savePins(pins);
  changed();
}

export const findByKey = (key) => readPins().find((p) => keyOf(p) === key);
export const isPinned = (type, id) => readPins().some((p) => p.type === type && p.id === id);

export function pin(type, id, name) {
  if (!id || isPinned(type, id)) return;
  writePins([...readPins(), { type, id, name: name || (type === 'manuscript' ? 'Manuscript' : 'Untitled') }]);
}
export const unpin = (type, id) => writePins(readPins().filter((p) => !(p.type === type && p.id === id)));
export function rename(type, id, name) {
  const pins = readPins();
  const t = pins.find((p) => p.type === type && p.id === id);
  if (t && name && t.name !== name) { t.name = name; writePins(pins); }
}

export function readSplit() {
  try {
    const s = JSON.parse(localStorage.getItem(SPLIT_KEY)) || {};
    return {
      right: Array.isArray(s.right) ? s.right : [],
      dividerPct: Number.isFinite(+s.dividerPct) ? +s.dividerPct : 50,
    };
  } catch (e) { return { right: [], dividerPct: 50 }; }
}
export const writeSplit = (s) => localStorage.setItem(SPLIT_KEY, JSON.stringify(s));
export const isSplit = () => readSplit().right.length > 0;
export const paneOf = (key) => (readSplit().right.includes(key) ? 'right' : 'left');
