// The note's tag row — dimension chips, the sketch chip, its tags, "+ tag" —
// the manuscript chip in the bottom row, and the tag autocomplete.
import { PRIORITIES, IMPACTS, isTask, taskType } from './note-model.mjs';
import { buildDimChip, buildTypeChip } from './note-chips.mjs';
import { updateDims } from './note-controls.mjs';

const chipEl = (className, text) => {
  const c = document.createElement('div');
  c.className = className;
  c.textContent = text;
  return c;
};

// Renders the row from `note`. Editable: type / priority / impact dropdowns
// (handlers.onDims), removable tags, "+ tag". Read-only (opts.readOnly):
// static chips, defaults hidden. The component owns the re-render — every
// handler just mutates note, and the chips redraw here, so no call site has
// to remember to (that drift is how the float lost its live chip update).
export function renderTags(noteEl, note, handlers, opts) {
  const readOnly = !!(opts && opts.readOnly);
  const list = noteEl.querySelector('.tags-list');
  if (!list) return;
  list.innerHTML = '';
  const rerender = () => renderTags(noteEl, note, handlers, opts);
  // Dimension chips: task TYPE first; priority + impact follow once the
  // type is a task.
  const task = isTask(note);
  if (readOnly) {
    if (task) {
      list.appendChild(chipEl('tag-chip dim-chip dim-type', note.task_type));
      if (note.priority && note.priority !== 'none') list.appendChild(chipEl('tag-chip dim-chip dim-priority', note.priority));
      if (note.impact && note.impact !== 'n/a') list.appendChild(chipEl('tag-chip dim-chip dim-impact', note.impact));
      if (note.blocked) list.appendChild(chipEl('tag-chip dim-chip dim-blocked-ro', '⊘ blocked'));
    }
  } else if (handlers.onDims) {
    list.appendChild(buildTypeChip({
      value: note.task_type || '',
      onPick: async (v) => {
        note.task_type = v;
        const picked = v ? taskType(v) : null;
        if (picked && picked.is_task && (!note.priority || note.priority === 'none')) note.priority = 'can';
        if (!note.impact) note.impact = 'n/a';
        await handlers.onDims({ task_type: v, priority: note.priority, impact: note.impact });
        // Type colour: gray = inert; a real colour recolours the note.
        if (picked && picked.color && picked.color !== 'gray' && handlers.onColor) handlers.onColor(picked.color);
        rerender();
        updateDims(noteEl, note);
      },
    }));
    if (task) {
      const dim = (cls, value, values, field) => buildDimChip({
        cls, value,
        loadOptions: async () => values.map((v) => ({ value: v, label: v })),
        onPick: async (v) => {
          note[field] = v;
          await handlers.onDims({ [field]: v });
          rerender();
        },
      });
      list.appendChild(dim('dim-priority', note.priority && note.priority !== 'none' ? note.priority : 'can', PRIORITIES, 'priority'));
      list.appendChild(dim('dim-impact', note.impact || 'n/a', IMPACTS, 'impact'));
    }
  }
  // The sketch chip (026): present iff the note belongs to a sketch —
  // unremovable BY CONSTRUCTION (no tag row, no ×). The plain tag skin.
  if (note.sketch_id) {
    const sc = document.createElement('div');
    sc.className = 'tag-chip sketch-chip';
    sc.title = 'This is a sketch’s note — it lives with the sketch';
    const nm = document.createElement('span');
    nm.textContent = 'sketch';
    sc.appendChild(nm);
    list.appendChild(sc);
  }
  (note.tags || []).forEach((tag) => {
    const chip = document.createElement('div');
    chip.className = 'tag-chip';
    chip.dataset.tagId = tag.tag_id;
    chip.dataset.tagName = tag.tag_name;
    const name = document.createElement('span');
    name.textContent = tag.tag_name;
    chip.appendChild(name);
    if (!readOnly) {
      const rm = document.createElement('span');
      rm.className = 'tag-chip-remove';
      rm.textContent = '×';
      chip.appendChild(rm);
    }
    list.appendChild(chip);
  });
  if (!readOnly) {
    list.appendChild(chipEl('tag-chip new-tag', '+ tag'));
    // The manuscript chip lives in the BOTTOM row; read-only cards carry
    // their context in the footer line.
    appendManuscriptChip(noteEl, note, handlers);
  }
}

// The manuscript chip is a CONTEXT display first, a link control second:
//   - a note with a manuscript_id ALWAYS shows it, wherever it is ("every
//     manuscript note shows its manuscript");
//   - it can be UNLINKED (×) only where onUnlinkManuscript is wired — a
//     sentence note is inherently in its manuscript, a pad / free note's
//     link is optional;
//   - unlinked, the bare glyph opens the picker where onLinkManuscript is
//     wired.
function appendManuscriptChip(noteEl, note, handlers) {
  const slot = noteEl.querySelector('.note-ms-slot');
  if (!slot) return;
  slot.innerHTML = '';
  // The margin sets showManuscriptChip:false — a sentence note is trivially
  // in its manuscript. REMOVE the slot (an empty one would hold position 1
  // and push blocked / ★ / ✓ along).
  if (handlers.showManuscriptChip === false) { slot.remove(); return; }
  const rerender = () => renderTags(noteEl, note, handlers);
  const chip = window.WriteSysManuscriptChip.build({
    linkedId: note.manuscript_id,
    linkedName: note.manuscript_name,
    removable: !!handlers.onUnlinkManuscript,
    onUnlink: handlers.onUnlinkManuscript && (async () => { await handlers.onUnlinkManuscript(); rerender(); }),
    onPick: handlers.onLinkManuscript && (async (manuscriptId) => { await handlers.onLinkManuscript(manuscriptId); rerender(); }),
    extraClass: 'tag-chip manuscript-chip', // context hooks only; the skin is .ms-chip
    circle: true, // bottom-row slot 1: a 26 px circle like its neighbours
  });
  if (chip) slot.appendChild(chip);
}

// The user's tags ranked by live-note usage, for the autocomplete: from
// localStorage at once (revalidated in the background), BUSTED on any tag
// add/remove. One SQL GROUP BY on demand — a cron would lag behind edits,
// and the per-user tag set is tiny.
export const tagCounts = {
  KEY: 'ms_tag_counts',
  data: null,
  inflight: null,
  load() {
    if (this.data) return Promise.resolve(this.data);
    try {
      const ls = JSON.parse(localStorage.getItem(this.KEY) || 'null');
      if (ls && Array.isArray(ls.tags)) {
        this.data = ls.tags;
        this.refresh(); // background revalidate
        return Promise.resolve(this.data);
      }
    } catch (e) { /* fall through to fetch */ }
    return this.refresh();
  },
  refresh() {
    if (this.inflight) return this.inflight;
    this.inflight = WriteSysHttp.get('api/tag-counts')
      .catch(() => ({ tags: [] }))
      .then((d) => {
        this.data = d.tags || [];
        try { localStorage.setItem(this.KEY, JSON.stringify({ at: Date.now(), tags: this.data })); } catch (e) { /* storage full or blocked */ }
        return this.data;
      })
      .catch(() => (this.data = this.data || []))
      .finally(() => { this.inflight = null; });
    return this.inflight;
  },
  bust() {
    this.data = null;
    try { localStorage.removeItem(this.KEY); } catch (e) { /* storage blocked */ }
  },
};

// attachTagAutocomplete(input, commit): a dropdown of existing tags matching
// the typed prefix, most-common first, each with its count. ArrowDown /
// ArrowUp cycle (wrapping), Enter takes the highlighted tag (plain Enter
// still commits the typed text), Escape closes the dropdown first. Rows use
// mousedown so picking beats the input's blur-commit.
export function attachTagAutocomplete(input, commit) {
  const dd = document.createElement('div');
  dd.className = 'tag-suggest';
  dd.style.display = 'none';
  input.parentNode.style.position = 'relative';
  input.parentNode.appendChild(dd);
  let items = [];
  let sel = -1;
  const hide = () => { dd.style.display = 'none'; items = []; sel = -1; };
  const paint = () => {
    dd.querySelectorAll('.tag-suggest-row').forEach((r, i) => r.classList.toggle('active', i === sel));
  };
  const show = async () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { hide(); return; }
    const all = await tagCounts.load();
    items = all.filter((t) => t.tag_name.startsWith(q) && t.tag_name !== q).slice(0, 8);
    if (!items.length) { hide(); return; }
    sel = -1;
    dd.innerHTML = items.map((t) =>
      `<div class="tag-suggest-row"><span class="tag-suggest-name"></span><span class="tag-suggest-n">×${t.count}</span></div>`).join('');
    dd.querySelectorAll('.tag-suggest-name').forEach((el, i) => { el.textContent = items[i].tag_name; });
    dd.querySelectorAll('.tag-suggest-row').forEach((row, i) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault(); // beat the input's blur-commit
        const name = items[i].tag_name;
        hide();
        commit(name);
      });
    });
    dd.style.left = input.offsetLeft + 'px';
    dd.style.top = (input.offsetTop + input.offsetHeight + 2) + 'px';
    dd.style.display = 'block';
  };
  input.addEventListener('input', show);
  // Capture phase: before the host input's own Enter / Escape handlers.
  input.addEventListener('keydown', (e) => {
    if (dd.style.display === 'none') return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      const n = items.length;
      sel = e.key === 'ArrowDown' ? (sel + 1) % n : (sel - 1 + n) % n;
      paint();
    } else if (e.key === 'Enter' && sel >= 0) {
      // The highlighted name goes into the input and the host's own Enter
      // handler commits it — one commit path per host.
      input.value = items[sel].tag_name;
      hide();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hide();
    }
  }, true);
  input.addEventListener('blur', hide);
}

// The inline "+ tag" input, committing through handlers.onAddTag; the row
// re-renders itself afterwards.
export function startTagInput(noteEl, note, handlers) {
  const list = noteEl.querySelector('.tags-list');
  const addChip = list.querySelector('.new-tag');
  if (!addChip || list.querySelector('.editable-tag')) return;
  const editable = document.createElement('div');
  editable.className = 'tag-chip editable-tag';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tag-input';
  input.maxLength = 32;
  editable.appendChild(input);
  list.insertBefore(editable, addChip);
  input.focus();
  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const name = input.value.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    editable.remove();
    if (name && handlers.onAddTag) {
      await handlers.onAddTag(name);
      tagCounts.bust();
      renderTags(noteEl, note, handlers);
    }
  };
  const cancel = () => { if (done) return; done = true; editable.remove(); };
  attachTagAutocomplete(input, (name) => { input.value = name; commit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === 'Tab' || e.key === ' ') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  });
  input.addEventListener('blur', commit);
}
