// What happened to a note, for every surface in this document that shows it
// (notes review F11: surfaces learned of a note's changes only by reloading
// the whole page). The controller publishes each change the server TOOK —
// never an optimistic one — and any surface subscribes:
//   { type: 'changed', id, fields, origin }  fields the server now holds
//   { type: 'scored',  id, points, origin }  a point_event was recorded
//   { type: 'gone',    id, how, origin }     'completed' | 'deleted'
// origin is the note object the change was made through: a surface holding
// that same object already shows it, one holding another copy applies
// `fields` to it. One document only (tab frames are separate realms).
const subs = new Set();

export function subscribe(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function publish(ev) {
  for (const fn of [...subs]) {
    try { fn(ev); } catch (e) { console.warn(`note ${ev && ev.id}: a ${ev && ev.type} subscriber failed:`, e); }
  }
}
