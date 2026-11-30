// Criteria: one row of note-dimension selectors — task type / priority /
// impact / blocked / colour / tags, each wildcardable ("any") — for the
// settings daily-task rules, a board's rules and the All-notes filter; and
// the matcher, which mirrors the server's rule semantics.
import { COLORS, PRIORITIES, IMPACTS, listTaskTypes } from './note-model.mjs';
import { buildDimChip, buildColorDot } from './note-chips.mjs';
import { attachTagAutocomplete } from './note-tags.mjs';

const BLOCKED_SVG = '<svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M5.5 5.5l9 9"/></svg>';

// Renders into host (cleared) and mutates crit in place; every change calls
// onChange, and the caller re-renders by calling this again.
// crit = { task_type, priority, impact, blocked, color, tags: [] } (null = any).
export function buildCriteriaRow(host, crit, onChange) {
  host.innerHTML = '';
  const any = (values) => async () => ['any'].concat(values).map((v) => ({ value: v, label: v }));
  const dim = (cls, field, loadOptions) => buildDimChip({
    cls, value: crit[field] || 'any', loadOptions,
    onPick: (v) => { crit[field] = v === 'any' ? null : v; onChange(); },
  });
  host.appendChild(dim('dim-type', 'task_type', async () => any(
    (await listTaskTypes()).filter((t) => !t.deleted && t.is_task).map((t) => t.name))()));
  host.appendChild(dim('dim-priority', 'priority', any(PRIORITIES)));
  host.appendChild(dim('dim-impact', 'impact', any(IMPACTS)));

  const blocked = document.createElement('div');
  blocked.className = 'blocked-chip dr-blocked' + (crit.blocked ? ' active' : '');
  blocked.title = crit.blocked ? 'Matching BLOCKED tasks — click for any' : 'Click: match only BLOCKED tasks';
  blocked.innerHTML = BLOCKED_SVG;
  blocked.addEventListener('click', () => { crit.blocked = crit.blocked ? null : true; onChange(); });
  host.appendChild(blocked);

  host.appendChild(buildColorDot({
    colors: ['any'].concat(COLORS),
    current: crit.color || 'any',
    onPick: (c) => { crit.color = c === 'any' ? null : c; onChange(); },
  }));

  crit.tags.forEach((t, i) => {
    const c = document.createElement('span');
    c.className = 'tag-chip';
    c.textContent = t;
    const x = document.createElement('span');
    x.className = 'dr-tag-x';
    x.textContent = ' ×';
    x.addEventListener('click', () => { crit.tags.splice(i, 1); onChange(); });
    c.appendChild(x);
    host.appendChild(c);
  });
  const tagIn = document.createElement('input');
  tagIn.type = 'text';
  tagIn.className = 'dr-tag-input';
  tagIn.placeholder = '+tag';
  tagIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && tagIn.value.trim()) {
      crit.tags.push(tagIn.value.trim());
      onChange();
    }
  });
  host.appendChild(tagIn);
  attachTagAutocomplete(tagIn, (name) => { crit.tags.push(name); onChange(); });
}

// The server's daily-rule semantics: AND across dimensions; null = any; the
// tags must ALL be on the note.
export function criteriaMatches(crit, note) {
  if (crit.task_type && (note.task_type || '') !== crit.task_type) return false;
  if (crit.priority && (note.priority || '') !== crit.priority) return false;
  if (crit.impact && (note.impact || '') !== crit.impact) return false;
  if (crit.blocked && !note.blocked) return false;
  if (crit.color && note.color !== crit.color) return false;
  if (crit.tags.length) {
    const names = new Set((note.tags || []).map((t) => (t.tag_name || '').toLowerCase()));
    if (!crit.tags.every((t) => names.has(t.toLowerCase()))) return false;
  }
  return true;
}
