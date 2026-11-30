// What a note IS, without any DOM: its colours and dimensions, the task-type
// registry, and the predicates every surface asks (is it a task, can it
// score, can it be pinned).

export const COLORS = ['yellow', 'green', 'blue', 'purple', 'red', 'orange'];
export const PRIORITIES = ['can', 'would', 'should', 'must'];
export const IMPACTS = ['n/a', 'sentence', 'chapter', 'novel', 'recurring'];

// The pushpin: a flat head, a tapered body, the needle.
export const PIN_SVG = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5h6M8.2 2.5l-.6 5.2-2.6 2.6v1.4h10v-1.4l-2.6-2.6-.6-5.2"/><path d="M10 11.7v5.8"/></svg>`;

// ---- Task types (settings page): built-ins + customs, each with a colour —
// gray = inert, a real colour recolours the note when picked. ----
let typesPromise = null;
let typesAt = 0;
// The last fetch, kept synchronously: isTask() runs during synchronous
// renders and cannot await. Refreshed on every listTaskTypes resolve.
let typesByName = null;

export function listTaskTypes() {
  // 30 s TTL: colours edited on the settings page must reach already-open
  // pages — a page-lifetime cache recoloured notes with stale colours.
  if (!typesPromise || Date.now() - typesAt > 30000) {
    typesAt = Date.now();
    typesPromise = WriteSysHttp.get('api/task-types').then((d) => d.task_types || []);
    typesPromise
      .then((types) => {
        typesByName = {};
        types.forEach((t) => { typesByName[t.name] = t; });
      })
      .catch(() => { typesPromise = null; });
  }
  return typesPromise;
}
// Prefetch, so the synchronous copy is warm before the first note renders.
setTimeout(() => { listTaskTypes().catch(() => {}); }, 0);

// The type named, as last fetched (null before the list arrives).
export const taskType = (name) => (name && typesByName && typesByName[name]) || null;

// A type's own colour, or null when it is 'gray' (= inert: leave the note's
// colour alone) or unknown.
export function typeColor(name) {
  const t = taskType(name);
  return t && t.color && t.color !== 'gray' ? t.color : null;
}
export const typeIsTask = (name) => !!(taskType(name) || {}).is_task;

// A note is a TASK iff its task TYPE is in the task category (033:
// task_type.is_task). Untyped ('' / NULL, shown as n/a) and non-task types
// are plain notes; no type NAME is special anywhere. Task-ness unlocks
// priority/impact, the blocked flag, points and completion. Soft-deleted
// types keep their category. Before the type list arrives, a typed note
// renders as a task (the common case; corrected on the next render).
export function isTask(note) {
  if (!note.task_type) return false;
  const t = taskType(note.task_type);
  return t ? !!t.is_task : true;
}

// Points (★) go to every task, and to notes whose NON-task type is flagged
// scores_points (051 — e.g. material). The server gates the same way.
export function canScore(note) {
  if (isTask(note)) return true;
  const t = taskType(note.task_type);
  return !!(t && t.scores_points);
}

// A pin (048) puts the note on its manuscript's daily-tasks board, so it is
// offered to a TASK with a manuscript; a pinned note always shows it lit
// (it can be unpinned whatever its type now is).
export const pinnable = (note) => !!note.pinned_at || (isTask(note) && !!note.manuscript_id);

// The forming-square tiling's column count for n items — ⌈√n⌉: 1 → 1,
// 2 → 1×2, 3 → 2+1, 4 → 2×2, 5 → 3+2 … (the note modal's placement tiles,
// the mantras veil).
export const squareCols = (n) => Math.max(1, Math.ceil(Math.sqrt(n)));
