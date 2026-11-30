/**
 * note-widget.js — THE note component. Every place a note shows (book margin,
 * pad float and block, modal, landing / board / daily tiles, mantras veil)
 * mounts buildNoteElement; a context supplies data and handlers, never looks.
 *
 *   note      — { note_id, color, body, default_body, priority, task_type,
 *                 impact, blocked, tags:[{tag_id,tag_name}], manuscript_id,
 *                 manuscript_name, pinned_at }
 *   handlers  — { onSaveText(text) → Promise (rejects when the text was not
 *                 saved: the note shows it and retries), onColor(color),
 *                 onDims(patch: {task_type}|{priority}|{impact}|{blocked}),
 *                 onDelete(), onComplete(), onScorePoints(points),
 *                 onAddTag(name), onRemoveTag(tagId), onLinkManuscript(id),
 *                 onUnlinkManuscript(), onFocus(), onBlur(), onInput(value),
 *                 onCommit() }  (all optional)
 *   opts      — { showDelete, showComplete, lockBody }
 *
 * createNoteController is the one behaviour behind it, on every surface —
 * the margin, the pads, the modal, the tiles, the veil: hosts add hooks,
 * never their own handlers. mountLiveNote binds it for the hosts outside
 * the margin and the pads.
 *
 * Text always goes in via `.value` / `.textContent` — never innerHTML — as the
 * manuscript widget does (stored-XSS defense; see test-xss-annotation.js).
 */
(function () {
  const COLORS = ['yellow', 'green', 'blue', 'purple', 'red', 'orange'];
  const esc = (s) => String(s == null ? '' : s);

  // Link glyph shown on the manuscript-link chip (matches the sketch linker).
  const LINK_SVG = '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6.2 9.8l3.6-3.6"/><path d="M7.3 4.3l1.4-1.4a2.75 2.75 0 013.9 3.9l-1.4 1.4"/><path d="M8.7 11.7l-1.4 1.4a2.75 2.75 0 01-3.9-3.9l1.4-1.4"/></svg>';

  // The user's manuscripts, fetched once per page from /api/home (the same list
  // the sketch linker and global search use). Cached; a failure resets so a
  // later open retries. [{id, name}]
  let manuscriptsPromise = null;
  // Manuscript list + picker are owned by the shared chip component
  // (js/manuscript-chip.js) — these names stay exported for back-compat.
  const listManuscripts = () => window.WriteSysManuscriptChip.listManuscripts();
  const openManuscriptPicker = (anchorEl, onPick) => window.WriteSysManuscriptChip.openPicker(anchorEl, onPick);

  // Task types from the settings page (built-ins + customs, each with a
  // color: gray = inert, a real color recolors the note when picked).
  let taskTypesPromise = null;
  let taskTypesAt = 0;
  // Sync mirror of the last fetch — isTask() runs during synchronous
  // renders and can't await. Refreshed on every listTaskTypes resolve.
  let taskTypesByName = null;
  function listTaskTypes() {
    // 30s TTL: colors edited on the settings page must reach already-open
    // pages — a page-lifetime cache recolored notes with stale colors.
    if (!taskTypesPromise || Date.now() - taskTypesAt > 30000) {
      taskTypesAt = Date.now();
      taskTypesPromise = WriteSysHttp.get('api/task-types')
        .then((d) => d.task_types || []);
      taskTypesPromise
        .then((types) => {
          taskTypesByName = {};
          types.forEach((t) => { taskTypesByName[t.name] = t; });
        })
        .catch(() => { taskTypesPromise = null; });
    }
    return taskTypesPromise;
  }
  // Prefetch so the sync mirror is warm before the first note renders.
  if (typeof window !== 'undefined') setTimeout(() => { listTaskTypes().catch(() => {}); }, 0);

  // THE type chip — one builder for a real note's dims row and the grey
  // create card (2026-10-18). '' = untyped, shown as 'n/a'. Deleted types
  // are never offered (a note KEEPING one still shows it on the chip, but
  // once changed there's no way back). Order: n/a first, then NON-task
  // types, then task types — each band in the user's settings order.
  function buildTypeChip({ value, onPick }) {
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
  // A type's own color, or null when it is 'gray' (= inert: leave the
  // note's color alone) or unknown.
  function typeColor(name) {
    const t = name && taskTypesByName && taskTypesByName[name];
    return t && t.color && t.color !== 'gray' ? t.color : null;
  }
  function typeIsTask(name) {
    const t = name && taskTypesByName && taskTypesByName[name];
    return !!(t && t.is_task);
  }

  const PRIORITIES = ['can', 'would', 'should', 'must'];
  const IMPACTS = ['n/a', 'sentence', 'chapter', 'novel', 'recurring'];

  // A dropdown chip: looks like a tag chip, opens a small option menu.
  function buildDimChip({ cls, value, loadOptions, onPick }) {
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
      pop.innerHTML = '<div class="note-linkpop-list"><span class="note-linkpop-empty">Loading…</span></div>';
      document.body.appendChild(pop);
      // VIEWPORT coordinates (position: fixed), kept on screen: the phone
      // suggest-edit view pins the body at -scrollY, where document
      // coordinates put this menu a screenful above its chip — the type
      // could not be set from a phone (2026-11-25). Below the chip when it
      // fits, else above.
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
      const list = pop.querySelector('.note-linkpop-list');
      list.innerHTML = options.length ? options.map((o) =>
        `<button type="button" data-v="${esc(o.value)}"${o.value === value ? ' class="dim-current"' : ''}></button>`).join('')
        : '<span class="note-linkpop-empty">No options</span>';
      const btns = list.querySelectorAll('button[data-v]');
      options.forEach((o, i) => { btns[i].textContent = o.label; });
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

  function buildPalette(note, handlers) {
    const palette = document.createElement('div');
    palette.className = 'sticky-note-palette';
    const show = note.color ? COLORS.filter((c) => c !== note.color) : COLORS;
    show.forEach((color) => {
      const wrapper = document.createElement('div');
      const dot = document.createElement('div');
      dot.className = 'color-circle';
      dot.dataset.color = color;
      dot.style.backgroundColor = `var(--highlight-${color})`;
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        handlers.onColor && handlers.onColor(color);
      });
      wrapper.appendChild(dot);
      palette.appendChild(wrapper);
    });
    return palette;
  }

  function buildColorCircle(note, handlers) {
    const circle = document.createElement('div');
    circle.className = 'sticky-note-color-circle';
    if (!note.color) circle.classList.add('rainbow');
    else circle.classList.add(`color-${note.color}`);
    const palette = buildPalette(note, handlers);
    circle.appendChild(palette);
    // Hover reveals the palette (via the .visible class the CSS keys on). The
    // 200ms hide delay lets the cursor travel from the circle to the palette.
    // (This logic used to live only in the manuscript's js/notes.js — porting it
    // here is what makes the color picker work in EVERY context.)
    let hideTimer;
    const show = () => { clearTimeout(hideTimer); palette.classList.add('visible'); };
    const hideSoon = () => { hideTimer = setTimeout(() => palette.classList.remove('visible'), 200); };
    circle.addEventListener('mouseenter', show);
    circle.addEventListener('mouseleave', hideSoon);
    palette.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    palette.addEventListener('mouseleave', hideSoon);
    return circle;
  }

  // Renders the tag chips + the "+ tag" add chip + the manuscript-link chip
  // (always last). Takes the whole `note` so the link chip can read
  // manuscript_id / manuscript_name. handlers may carry onLinkManuscript /
  // onUnlinkManuscript; without them the link chip is omitted.
  function renderTags(noteEl, note, handlers, opts) {
    const readOnly = !!(opts && opts.readOnly);
    const list = noteEl.querySelector('.tags-list');
    if (!list) return;
    list.innerHTML = '';
    // Derived "sketch" chip (026): present iff the note belongs to a
    // sketch — unremovable BY CONSTRUCTION (no tag row, no ×), first in
    // the row. Wears the plain tag skin.
    // --- Dimension chips: task TYPE first; priority + impact appear right
    //     after it once the type is non-reminder. Dropdowns when editable,
    //     static chips on read-only cards (defaults hidden there). ---
    const task = isTask(note);
    if (readOnly) {
      if (task) {
        const t = document.createElement('div');
        t.className = 'tag-chip dim-chip dim-type';
        t.textContent = note.task_type;
        list.appendChild(t);
        if (note.priority && note.priority !== 'none') {
          const pr = document.createElement('div');
          pr.className = 'tag-chip dim-chip dim-priority';
          pr.textContent = note.priority;
          list.appendChild(pr);
        }
        if (note.impact && note.impact !== 'n/a') {
          const im = document.createElement('div');
          im.className = 'tag-chip dim-chip dim-impact';
          im.textContent = note.impact;
          list.appendChild(im);
        }
        if (note.blocked) {
          const bl = document.createElement('div');
          bl.className = 'tag-chip dim-chip dim-blocked-ro';
          bl.textContent = '⊘ blocked';
          list.appendChild(bl);
        }
      }
    } else if (handlers.onDims) {
      list.appendChild(buildTypeChip({
        value: note.task_type || '',
        onPick: async (v) => {
          note.task_type = v;
          const picked = v ? (taskTypesByName && taskTypesByName[v]) : null;
          const taskNow = !!(picked && picked.is_task);
          if (taskNow && (!note.priority || note.priority === 'none')) note.priority = 'can';
          if (!note.impact) note.impact = 'n/a';
          await handlers.onDims({ task_type: v, priority: note.priority, impact: note.impact });
          // Type color: gray = inert; a real color recolors the note.
          if (picked && picked.color && picked.color !== 'gray' && handlers.onColor) handlers.onColor(picked.color);
          renderTags(noteEl, note, handlers, opts);
          updateDims(noteEl, note);
        },
      }));
      if (task) {
        list.appendChild(buildDimChip({
          cls: 'dim-priority',
          value: note.priority && note.priority !== 'none' ? note.priority : 'can',
          loadOptions: async () => PRIORITIES.map((v) => ({ value: v, label: v })),
          onPick: async (v) => {
            note.priority = v;
            await handlers.onDims({ priority: v });
            renderTags(noteEl, note, handlers, opts);
          },
        }));
        list.appendChild(buildDimChip({
          cls: 'dim-impact',
          value: note.impact || 'n/a',
          loadOptions: async () => IMPACTS.map((v) => ({ value: v, label: v })),
          onPick: async (v) => {
            note.impact = v;
            await handlers.onDims({ impact: v });
            renderTags(noteEl, note, handlers, opts);
          },
        }));
      }
    }
    if (note.sketch_id) {
      const sc = document.createElement('div');
      sc.className = 'tag-chip sketch-chip';
      sc.title = 'This is a sketch\u2019s note — it lives with the sketch';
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
      const add = document.createElement('div');
      add.className = 'tag-chip new-tag';
      add.textContent = '+ tag';
      list.appendChild(add);
    }
    // The manuscript chip lives in the BOTTOM row's 4-slot span now (not
    // among the tags); read-only cards carry context in their footer line.
    if (!readOnly) appendManuscriptChip(noteEl, note, handlers);
  }

  // The manuscript-link chip — always the LAST chip, marked with the link glyph.
  //   linked   → [🔗 The Argument ×]   (× unlinks)
  //   unlinked → [🔗]                  (click opens the manuscript picker)
  // Present in every view (it's built here), so linking a note to a manuscript
  // works identically everywhere. Omitted only if the location doesn't wire the
  // link handlers.
  // The manuscript chip is a CONTEXT display first, a link control second:
  //   - If the note has a manuscript_id, the chip ALWAYS shows (its manuscript
  //     is part of what the note is), regardless of location. This is the
  //     "every manuscript note shows its manuscript" invariant.
  //   - Whether it can be UNLINKED depends on onUnlinkManuscript being wired.
  //     A sentence note is inherently in its manuscript, so the margin shows the
  //     chip read-only (no ×). A scratchpad/free note's link is optional, so the
  //     float wires unlink and shows the ×.
  //   - The unlinked-but-linkable state (bare glyph → picker) shows only where
  //     onLinkManuscript is wired.
  function appendManuscriptChip(noteEl, note, handlers) {
    const slot = noteEl.querySelector('.note-ms-slot');
    if (!slot) return;
    slot.innerHTML = '';
    // Location flag: the manuscript margin sets showManuscriptChip:false — a
    // sentence note is trivially in its manuscript, so the chip is noise
    // there. REMOVE the slot (not just leave it empty): an empty slot would
    // hold position 1 and push blocked/star/check to 2/3/4.
    if (handlers.showManuscriptChip === false) { slot.remove(); return; }
    const chip = window.WriteSysManuscriptChip.build({
      linkedId: note.manuscript_id,
      linkedName: note.manuscript_name,
      removable: !!handlers.onUnlinkManuscript,
      onUnlink: handlers.onUnlinkManuscript && (async () => {
        await handlers.onUnlinkManuscript();
        renderTags(noteEl, note, handlers);
      }),
      onPick: handlers.onLinkManuscript && (async (manuscriptId) => {
        await handlers.onLinkManuscript(manuscriptId);
        renderTags(noteEl, note, handlers);
      }),
      // Context hooks only (tests + card-compact CSS) — skin comes from .ms-chip.
      extraClass: 'tag-chip manuscript-chip',
      circle: true, // bottom-row slot 1: a 26px circle like its neighbors
    });
    if (chip) slot.appendChild(chip);
  }

  // A note is a TASK iff its task TYPE is in the task category (033:
  // task_type.is_task). Untyped ('' / NULL, shown as n/a) and non-task
  // types are plain notes. No type NAME is special anywhere. Task-ness
  // unlocks priority/impact (dropdown chips in the tag row), the blocked
  // flag, points, and completion. Soft-deleted types keep their category —
  // a note holding one is unchanged. Before the type list arrives, a typed
  // note renders as a task (the common case; corrected on the next render).
  // The eye: hide this note from YOUR view. Two clicks, like the trash —
  // the first arms it (purple), the second within 2s hides; the host then
  // drops the note from view entirely (handlers.onHidden). Settings → Note
  // actions is the way back. A note shown already hidden flips back with
  // one click (the slashed eye).
  function syncHideChip(noteEl, note) {
    const chip = noteEl.querySelector('.hide-chip');
    if (!chip) return;
    chip.innerHTML = note.hidden ? window.WriteSysIcons.eyeOff(14) : window.WriteSysIcons.eye(14);
    chip.classList.toggle('active', !!note.hidden);
    chip.title = note.hidden ? 'Hidden from your view — show it' : 'Hide from your view';
  }

  function wireHideChip(noteEl, note, handlers) {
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

  // The pushpin: a flat head, a tapered body, the needle.
  const PIN_SVG = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5h6M8.2 2.5l-.6 5.2-2.6 2.6v1.4h10v-1.4l-2.6-2.6-.6-5.2"/><path d="M10 11.7v5.8"/></svg>`;

  function isTask(note) {
    if (!note.task_type) return false;
    const t = taskTypesByName && taskTypesByName[note.task_type];
    return t ? !!t.is_task : true;
  }

  // Points (★) go to every task, and to notes whose NON-task type is
  // flagged scores_points (051 — e.g. material: no priority, completion or
  // blocked, but it earns points). The server gates the same way.
  function canScore(note) {
    if (isTask(note)) return true;
    const t = note.task_type && taskTypesByName && taskTypesByName[note.task_type];
    return !!(t && t.scores_points);
  }

  // A pin (048) puts the note on its manuscript's daily-tasks board — so it
  // is offered to a TASK with a manuscript; an already-pinned note always
  // shows it lit (so it can be unpinned whatever its type now is).
  function pinnable(note) {
    return !!note.pinned_at || (isTask(note) && !!note.manuscript_id);
  }

  function updateDims(noteEl, note) {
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
  // Back-compat alias (older call sites).
  const updatePriorityFlagUI = updateDims;

  // A read-only note's text: its own, else its DEFAULT (052 — what a blank
  // note shows: its {fill-ins}, else its first words), styled as one.
  function fillReadonlyBody(noteEl, note) {
    const ro = noteEl.querySelector('.note-readonly-body');
    if (!ro) return;
    const own = note.body && String(note.body).trim();
    ro.textContent = own ? note.body : (note.default_body || '(empty note)');
    ro.classList.toggle('note-default-text', !own && !!note.default_body);
  }

  function autoResize(ta) {
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 'px';
  }

  // Scoring points on a TASK (the yellow star). First click arms it. While
  // armed:
  //   digit  — types a point value shown IN PLACE of the star (small, so
  //            two digits fit). A second digit lands within 1s of the
  //            first; after that window closes, the next digit starts a
  //            NEW number. Typing holds the armed state open.
  //   click / Enter — submits the typed points as one point_event (a task
  //            can be scored again and again; completion is independent).
  //   Escape — disarms. Arming with nothing typed auto-cancels after 2s.
  function armStar(el, handlers) {
    if (!el) return;
    const checkSvg = el.innerHTML;
    let armed = false, points = null, digitOpen = false, digitTimer, disarmTimer;
    const show = () => {
      el.innerHTML = points == null ? checkSvg : `<span class="points-entry">${points}</span>`;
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
      // Never hijack real typing (note body, tag input, etc.).
      if (e.target && /^(input|textarea)$/i.test(e.target.tagName)) return;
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
      if (!armed) {
        armed = true;
        el.classList.add('scoring');
        document.addEventListener('keydown', onKey, true);
        disarmTimer = setTimeout(() => { if (points == null) disarm(); }, 2000);
      } else {
        finish();
      }
    });
  }

  // Two-click confirm on an icon (trash), matching the manuscript flow.
  function twoClick(el, action) {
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

  // The viewer's LAST 3 (2026-11-25): any click into a saved note, or focus
  // in its text, tells the server — at most once per note per 20 s. The ↗
  // picker lists those notes first. (Create and update touch server-side.)
  const touchedAt = new Map();
  function touchRecent(note) {
    const id = note && (note.note_id || note.noteId);
    const api = window.WriteSysNoteAPI;
    if (!id || !api || !api.touch) return;
    const now = Date.now();
    if ((touchedAt.get(id) || 0) > now - 20000) return;
    touchedAt.set(id, now);
    api.touch(id);
  }

  // A note whose last change did not reach the server says so: a red ring and
  // a tooltip. Cleared by the next successful save. The state rides the note
  // (unsavedBody: text not saved; saveFailed: a refused change), so a
  // re-render keeps the mark.
  function markSaveFailed(noteEl, failed) {
    if (!noteEl) return;
    noteEl.classList.toggle('save-failed', !!failed);
    if (failed) noteEl.setAttribute('title', 'Not saved — will retry');
    else if (noteEl.getAttribute('title') === 'Not saved — will retry') noteEl.removeAttribute('title');
  }

  function buildNoteElement(note, handlers, opts) {
    handlers = handlers || {};
    opts = opts || {};
    const showComplete = opts.showComplete !== false;
    // readOnly — not editable (no ×, no +tag, no textarea, no toggles). A
    // note in a grid (the landing, a board) is this element itself, read-
    // only; the one look everywhere (N15). (The compact "card" variant is
    // gone, 2026-11-29.)
    const readOnly = !!opts.readOnly;
    // lockBody (v3 multi-user): the TEXT is read-only (someone else's words)
    // but chips/complete/tags stay interactive — the manage-others-notes
    // presentation. Orthogonal to readOnly (which kills everything).
    const lockBody = !!opts.lockBody && !readOnly;

    const noteEl = document.createElement('div');
    noteEl.className = 'sticky-note';
    if (opts.collapsed) noteEl.classList.add('sticky-note-collapsed');
    if (readOnly) noteEl.classList.add('sticky-note-readonly');
    noteEl.dataset.noteId = esc(note.note_id);
    if (note.unsavedBody != null || note.saveFailed) markSaveFailed(noteEl, true);
    noteEl.addEventListener('pointerdown', () => touchRecent(note));
    if (note.color) noteEl.classList.add(`color-${note.color}`);

    // The body: an editable textarea live, a clamped preview when read-only.
    const bodyHtml = (readOnly || lockBody)
      ? `<div class="note-readonly-body"></div>`
      : `<textarea class="note-input" placeholder="Write a note..." rows="3"></textarea>`;
    // The action icons (trash/complete) and color circle are edit-only.
    const showDelete = opts.showDelete !== false;
    // Bottom row = EIGHT fixed slots: the linked-manuscript chip spans
    // slots 1-4 (or empty space), then ⊘blocked(5) ★(6) ✓(7), and the
    // trash ALWAYS holds slot 8 (right-pinned). Blocked/check only exist
    // for TASKS, the star for anything that scores (canScore) — updateDims
    // toggles them.
    // The points star is the POINTER surface (award-points) — callers gate
    // it via opts.showPoints; complete/trash have their own switches.
    const showPoints = opts.showPoints !== false;
    // The eye (2026-10-18): hide this note from YOUR view (note_hide — per
    // viewer). Right of the check, before the trash; offered where a host
    // supports hiding (opts.allowHide — the book's notes), read-only notes
    // included (someone else's note you can't edit can still be hidden).
    const hideHtml = opts.allowHide ? '<div class="hide-chip"></div>' : '';
    const actionsHtml = readOnly ? hideHtml : `
          ${showComplete && showPoints ? `<div class="points-star" title="Score points — click, type 1-2 digits, Enter or click again">${window.WriteSysIcons.star(14)}</div>` : ''}
          ${showComplete ? `<div class="complete-check" title="Mark complete">
            <svg width="14" height="14" viewBox="0 0 20 20">
              <path d="M4 10l4 4 8-8" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>` : ''}
          ${hideHtml}
          ${showDelete ? `<div class="note-trash" title="Delete note">
            <svg width="14" height="14" viewBox="0 0 20 20">
              <path d="M6 2h8M3 5h14M5 5l1 12h8l1-12M8 8v6M12 8v6" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round"/>
            </svg>
          </div>` : ''}`;

    noteEl.innerHTML = `
      <div class="note-container">
        ${bodyHtml}
      </div>
      <div class="sticky-bottom-controls">
        <div class="tags-container"><div class="tags-list"></div></div>
      </div>
      <div class="priority-flag-container" style="display: ${note.color ? 'flex' : 'none'}">
        <div class="priority-flag-chips">
          <span class="note-ms-slot"></span>
          <div class="blocked-chip" title="Blocked — no further action possible right now (independent of priority/impact)">
            <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M5.5 5.5l9 9"/></svg>
          </div>
          <div class="pin-chip" title="Pin to daily tasks">${PIN_SVG(13)}</div>${actionsHtml}
        </div>
      </div>`;

    if (!readOnly && !opts.hideColorCircle) noteEl.appendChild(buildColorCircle(note, handlers));
    renderTags(noteEl, note, handlers, opts);
    updatePriorityFlagUI(noteEl, note);

    if (readOnly) {
      // Preview body: same Caveat font (via CSS), clamped to a few lines. No
      // events. Read-only notes carry only priority/flag/tags/context — nothing
      // interactive — so we return right after populating the preview.
      fillReadonlyBody(noteEl, note);
      // Cards carry the dimensions as static chips in the tag row (rendered
      // above); the interactive bottom row is edit-only — except the eye,
      // when the host offers hiding (the row then holds the eye alone).
      const cont = noteEl.querySelector('.priority-flag-container');
      if (cont) {
        if (opts.allowHide) cont.classList.add('row-hide-only');
        else cont.style.display = 'none';
      }
      wireHideChip(noteEl, note, handlers);
      return noteEl;
    }

    if (lockBody) {
      fillReadonlyBody(noteEl, note);
    }
    const ta = noteEl.querySelector('.note-input');
    if (ta) {
      // unsavedBody: text whose save failed — it survives a re-render (the
      // host rebuilds from the same note object) until a save succeeds.
      const shownBody = note.unsavedBody != null ? note.unsavedBody : (note.body || '');
      ta.value = shownBody;
      ta.textContent = shownBody; // the default value too: the note's text is readable as text (hasText, innerText), not only as a value
      // 052: a blank note shows its DEFAULT (fill-ins / first words) as the
      // placeholder — typing replaces it, clearing brings it back.
      ta.placeholder = note.default_body || 'Write a note...';
      autoResize(ta);
    }

    // --- events wired to injected handlers ---
    // onCommit fires on any REAL interaction (blur, priority, flag, tag) — the
    // manuscript margin uses it to "commit" a just-auto-created note out of its
    // never-mind window. onInput fires on every keystroke (margin's never-mind
    // consults it to delete an emptied, uncommitted note). Both are optional so
    // the scratchpad float simply doesn't pass them.
    const commit = () => handlers.onCommit && handlers.onCommit();
    let saveTimer;
    if (ta) {
      // The note owns whether its text is saved. savedBody is what the
      // server last CONFIRMED; a host's onSaveText returns a promise that
      // rejects on failure. A failed save leaves savedBody alone — the note
      // shows it is not saved, and the next debounce, blur or re-login sends
      // the text again. Only the latest save's outcome counts.
      let savedBody = note.body || null;
      let saveSeq = 0;
      const saveText = () => {
        const normalized = ta.value.trim() || null;
        if (normalized === savedBody || !handlers.onSaveText) return;
        const seq = ++saveSeq;
        const result = handlers.onSaveText(ta.value);
        if (!result || typeof result.then !== 'function') { savedBody = normalized; return; }
        const sent = ta.value;
        result.then(() => {
          if (seq !== saveSeq) return;
          savedBody = normalized;
          delete note.unsavedBody;
          delete note.saveFailed;
          markSaveFailed(noteEl, false);
        }, (err) => {
          if (seq !== saveSeq) return;
          console.warn('note text not saved:', err && err.message ? err.message : err);
          note.unsavedBody = sent;
          markSaveFailed(noteEl, true);
          document.addEventListener('ms:session-restored', saveText, { once: true });
        });
      };
      ta.addEventListener('focus', () => { touchRecent(note); handlers.onFocus && handlers.onFocus(); });
      ta.addEventListener('blur', () => handlers.onBlur && handlers.onBlur());
      ta.addEventListener('input', () => {
        autoResize(ta);
        // Let the owner intercept (never-mind may delete an emptied note); if it
        // returns true it handled this input and we skip the debounced save.
        if (handlers.onInput && handlers.onInput(ta.value) === true) { clearTimeout(saveTimer); return; }
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveText, 1000);
      });
      ta.addEventListener('blur', () => {
        commit();
        clearTimeout(saveTimer);
        saveText();
      });
      // A host that put text into the note itself (the margin moving what
      // was typed during a create round trip) asks for it to be saved now.
      ta.addEventListener('ms:save-now', () => { clearTimeout(saveTimer); saveText(); });
    }

    // Pin (048): its own endpoint (not a note edit) — optimistic, reverted
    // if the server says no.
    const pinChip = noteEl.querySelector('.pin-chip');
    if (pinChip) pinChip.addEventListener('click', async () => {
      commit();
      const was = note.pinned_at || null;
      note.pinned_at = was ? null : new Date().toISOString();
      updateDims(noteEl, note);
      try {
        await window.WriteSysNoteAPI.setPinned(note.note_id || note.noteId, !was);
        if (handlers.onPinned) handlers.onPinned(note.pinned_at);
      } catch (e) {
        note.pinned_at = was;
        updateDims(noteEl, note);
      }
    });

    wireHideChip(noteEl, note, handlers);

    const blockedChip = noteEl.querySelector('.blocked-chip');
    if (blockedChip) blockedChip.addEventListener('click', async () => {
      commit();
      note.blocked = !note.blocked;
      blockedChip.classList.toggle('active', note.blocked);
      if (handlers.onDims) handlers.onDims({ blocked: note.blocked });
    });

    const tagsList = noteEl.querySelector('.tags-list');
    if (tagsList) {
      tagsList.addEventListener('click', async (e) => {
        commit();
        if (e.target.classList.contains('tag-chip-remove')) {
          const chip = e.target.closest('.tag-chip');
          if (handlers.onRemoveTag) {
            await handlers.onRemoveTag(parseInt(chip.dataset.tagId, 10), chip.dataset.tagName);
            tagCounts.bust();
            // The component owns the re-render: every call site's handler just
            // mutates note.tags, and the chips redraw here — no site has to
            // remember to re-render (that drift is how the float lost its live
            // chip update). note is captured in closure.
            renderTags(noteEl, note, handlers);
          }
        } else if (e.target.classList.contains('new-tag') || e.target.closest('.new-tag')) {
          startTagInput(noteEl, note, handlers);
        }
      });
    }

    twoClick(noteEl.querySelector('.note-trash'), () => handlers.onDelete && handlers.onDelete());
    twoClick(noteEl.querySelector('.complete-check'), () => handlers.onComplete && handlers.onComplete());
    armStar(noteEl.querySelector('.points-star'), handlers);

    // Collapsed cards expand on click (anywhere not on an interactive control).
    if (opts.collapsed && opts.expandable !== false) {
      noteEl.addEventListener('click', (e) => {
        if (e.target.closest('.note-trash, .complete-check, .points-star, .blocked-chip, .pin-chip, .hide-chip, .dim-chip, .color-circle, .tag-chip, .note-input')) return;
        noteEl.classList.remove('sticky-note-collapsed');
        if (handlers.onExpand) handlers.onExpand();
      });
    }

    return noteEl;
  }

  // ---- Tag autocomplete ---------------------------------------------------
  // Suggestion source: the user's tags ranked by live-note usage, served from
  // localStorage instantly (then refreshed in the background) and BUSTED on
  // any tag add/remove. Computed by one SQL GROUP BY on demand — a cron would
  // lag behind edits, and the per-user tag set is tiny.
  const tagCounts = {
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
          try { localStorage.setItem(this.KEY, JSON.stringify({ at: Date.now(), tags: this.data })); } catch (e) {}
          return this.data;
        })
        .catch(() => (this.data = this.data || []))
        .finally(() => { this.inflight = null; });
      return this.inflight;
    },
    bust() {
      this.data = null;
      try { localStorage.removeItem(this.KEY); } catch (e) {}
    },
  };

  // attachTagAutocomplete(input, commit): dropdown of existing tags matching
  // the typed prefix, most-common first, each with its live count. ArrowDown/
  // ArrowUp cycle (wrapping), Enter confirms the highlighted tag (plain Enter
  // still commits the typed text), Escape closes the dropdown first. Rows use
  // mousedown so picking works before the input's blur-commit fires.
  function attachTagAutocomplete(input, commit) {
    const dd = document.createElement('div');
    dd.className = 'tag-suggest';
    dd.style.display = 'none';
    input.parentNode.style.position = 'relative';
    input.parentNode.appendChild(dd);
    let items = [];
    let sel = -1;
    const hide = () => { dd.style.display = 'none'; items = []; sel = -1; };
    const paint = () => {
      dd.querySelectorAll('.tag-suggest-row').forEach((r, i) =>
        r.classList.toggle('active', i === sel));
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
    // Capture phase: run BEFORE the host input's own Enter/Escape handlers.
    input.addEventListener('keydown', (e) => {
      if (dd.style.display === 'none') return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const n = items.length;
        sel = e.key === 'ArrowDown' ? (sel + 1) % n : (sel - 1 + n) % n;
        paint();
      } else if (e.key === 'Enter' && sel >= 0) {
        // Feed the highlighted name into the input and let the host's own
        // Enter handler commit it — one commit path per host.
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

  // Inline tag input — the manuscript flow, but committing via handlers.onAddTag.
  // After the handler mutates note.tags, the component re-renders its own chips
  // (one place, so no call site drifts out of sync).
  function startTagInput(noteEl, note, handlers) {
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
      if (done) return; done = true;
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

  // The colored note square (the same one that sits left of highlighted
  // text in a pad) as a standalone component — text is optional; without
  // it you get JUST the square (e.g. a sketch widget's corner note).
  // completed=true renders the green-check state instead of the color.
  function buildNoteSquare({ color, completed, text, title, onClick }) {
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

  // Generic color dot + hover palette (settings page task-type colors).
  // The palette is its own small horizontal popover — NOT the sticky-note
  // palette, whose absolute layout only works hanging off a note corner.
  // A failed onPick (rejected promise) reverts the dot to its prior color.
  function buildColorDot({ colors, current, onPick }) {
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

  // ---- Shared criteria chip-row ------------------------------------------
  // ONE row of note-dimension selectors — task type / priority / impact /
  // blocked / color / +tags, each wildcardable ("any") — used by BOTH the
  // settings Daily-task-rules builder and the All-notes search filters.
  // Renders into `host` (cleared), mutates `crit` in place; every change
  // calls onChange, and the caller re-renders by calling this again.
  // crit = { task_type, priority, impact, blocked, color, tags: [] } (null = any).
  function buildCriteriaRow(host, crit, onChange) {
    host.innerHTML = '';
    const change = () => onChange();

    host.appendChild(buildDimChip({
      cls: 'dim-type',
      value: crit.task_type || 'any',
      loadOptions: async () => [{ value: 'any', label: 'any' }]
        .concat((await listTaskTypes()).filter((t) => !t.deleted && t.is_task)
          .map((t) => ({ value: t.name, label: t.name }))),
      onPick: (v) => { crit.task_type = v === 'any' ? null : v; change(); },
    }));
    host.appendChild(buildDimChip({
      cls: 'dim-priority',
      value: crit.priority || 'any',
      loadOptions: async () => ['any', 'can', 'would', 'should', 'must'].map((v) => ({ value: v, label: v })),
      onPick: (v) => { crit.priority = v === 'any' ? null : v; change(); },
    }));
    host.appendChild(buildDimChip({
      cls: 'dim-impact',
      value: crit.impact || 'any',
      loadOptions: async () => ['any', 'n/a', 'sentence', 'chapter', 'novel', 'recurring'].map((v) => ({ value: v, label: v })),
      onPick: (v) => { crit.impact = v === 'any' ? null : v; change(); },
    }));

    const blocked = document.createElement('div');
    blocked.className = 'blocked-chip dr-blocked' + (crit.blocked ? ' active' : '');
    blocked.title = crit.blocked ? 'Matching BLOCKED tasks — click for any' : 'Click: match only BLOCKED tasks';
    blocked.innerHTML = '<svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M5.5 5.5l9 9"/></svg>';
    blocked.addEventListener('click', () => { crit.blocked = crit.blocked ? null : true; change(); });
    host.appendChild(blocked);

    host.appendChild(buildColorDot({
      colors: ['any', 'yellow', 'green', 'blue', 'purple', 'red', 'orange'],
      current: crit.color || 'any',
      onPick: (c) => { crit.color = c === 'any' ? null : c; change(); },
    }));

    crit.tags.forEach((t, i) => {
      const c = document.createElement('span');
      c.className = 'tag-chip';
      c.textContent = t;
      const x = document.createElement('span');
      x.className = 'dr-tag-x';
      x.textContent = ' ×';
      x.addEventListener('click', () => { crit.tags.splice(i, 1); change(); });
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
        change();
      }
    });
    host.appendChild(tagIn);
    attachTagAutocomplete(tagIn, (name) => { crit.tags.push(name); change(); });
  }

  // criteriaMatches mirrors the server's daily-rule semantics (AND across
  // dimensions; null = any; tags must ALL be present on the note).
  function criteriaMatches(crit, note) {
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

  // ---- The UNCREATED note (2026-11-29): the grey new-note card, one
  // component for every place a note can be born — the manuscript margin
  // and its mobile stack (notes.js), a board (home.js). It LOOKS like the
  // note it will become: `defaults` (what the host asks of a new note —
  // a board's prescription, Criteria.Prescribe on the server) paint it
  // ahead of time: the colour tints the card, the tags sit as chips, a
  // fixed type / priority / impact show as static chips, all before the
  // note exists. Typing, picking a colour or picking a type CREATES it:
  // onCreate(text, dims, textarea) → the host makes the note (and may read
  // the textarea again to recover characters typed during the round trip).
  //
  //   buildUncreatedNote({
  //     variant: 'first' | 'subsequent',   // full grey UI, or the fading + card
  //     defaults: { color, tags, task_type, priority, impact, blocked },
  //     placeholder,                        // textarea placeholder
  //     onCreate(text, dims, textarea),     // dims: {color?, task_type?, priority?, impact?}
  //     onTagsList(list, noteEl),           // host extras after "+ tag" (the ↗ attach chip)
  //   })
  function buildUncreatedNote(opts) {
    opts = opts || {};
    const d = opts.defaults || {};
    const variant = opts.variant === 'subsequent' ? 'subsequent' : 'first';
    const noteEl = document.createElement('div');
    noteEl.className = `sticky-note uncreated-note ${variant}-uncreated`;
    if (d.color) noteEl.classList.add(`color-${d.color}`, 'has-defaults');
    noteEl.innerHTML = (variant === 'subsequent' ? '<div class="uncreated-plus">+</div>' : '') + `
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

    // onCreate resolves with the created note; a rejection or no note means
    // it was not created — the card says so and the next keystroke, colour
    // or type tries again.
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
    // decided); otherwise the live type chip — picking a type creates the
    // note in that type's colour, as typing does.
    const staticChip = (cls, text) => { const c = document.createElement('div'); c.className = `tag-chip dim-chip ${cls}`; c.textContent = text; return c; };
    if (d.task_type) {
      list.appendChild(staticChip('dim-type', d.task_type));
    } else {
      list.appendChild(buildTypeChip({
        value: '',
        onPick: (v) => { if (!v) return; create({ task_type: v, color: typeColor(v) || d.color || null, priority: typeIsTask(v) ? 'can' : 'none', impact: 'n/a' }); },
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

    // The colour circle + palette: a colour picks the note's colour AND
    // creates it. With a default colour the circle wears it; else rainbow.
    const circle = document.createElement('div');
    circle.className = 'sticky-note-color-circle ' + (d.color ? `color-${d.color}` : 'rainbow');
    const palette = document.createElement('div');
    palette.className = 'sticky-note-palette';
    COLORS.filter((c) => c !== d.color).forEach((color) => {
      const wrap = document.createElement('div');
      const dot = document.createElement('div');
      dot.className = 'color-circle';
      dot.dataset.color = color;
      dot.style.backgroundColor = `var(--highlight-${color})`;
      dot.addEventListener('click', (e) => { e.stopPropagation(); create({ color }); });
      wrap.appendChild(dot);
      palette.appendChild(wrap);
    });
    circle.appendChild(palette);
    let hideTimer;
    circle.addEventListener('mouseenter', () => palette.classList.add('visible'));
    circle.addEventListener('mouseleave', () => { hideTimer = setTimeout(() => palette.classList.remove('visible'), 200); });
    palette.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    palette.addEventListener('mouseleave', () => { hideTimer = setTimeout(() => palette.classList.remove('visible'), 200); });
    noteEl.appendChild(circle);

    // Reveal: the first card is always full; the + card shows its UI on
    // hover / focus and hides again when neither holds and nothing was made.
    const subsequent = variant === 'subsequent';
    const show = () => { circle.style.opacity = '1'; circle.style.transform = 'scale(1)'; if (subsequent) noteEl.classList.add('hovered'); };
    const hide = () => { if (created) return; circle.style.opacity = '0'; circle.style.transform = 'scale(0.8)'; if (subsequent) noteEl.classList.remove('hovered'); };
    textarea.addEventListener('focus', show);
    if (subsequent) {
      textarea.addEventListener('blur', hide);
      noteEl.addEventListener('mouseenter', show);
      noteEl.addEventListener('mouseleave', () => { if (document.activeElement !== textarea) hide(); });
    }
    // Typing creates — once, on the first non-blank character.
    textarea.addEventListener('input', (e) => {
      if (e.target.value.trim().length > 0) create({});
      textarea.style.height = 'auto';
      textarea.style.height = textarea.scrollHeight + 'px';
    });
    return noteEl;
  }

  // ---- One behaviour for a note, on every surface (notes review F7) ----
  // createNoteController(note, hooks) → the handler set buildNoteElement
  // takes, for the margin, the pad, the modal, the tiles and the veil alike.
  // Every change is a field patch through WriteSysNoteAPI. What the writer
  // sees changes at once (colour, dims) and goes back if the server refuses;
  // a refused write marks the note "not saved" (markSaveFailed) — never an
  // alert, never a silent catch. The note leaves a surface (completed,
  // deleted) only once the server agrees. Hooks are only what a surface
  // genuinely adds:
  //   el()           the note's current element (the mark, in-place dims)
  //   rerender()     re-mount after a colour change (the chrome follows it)
  //   changed(f)     a change the server took: f is the fields — the host
  //                  mirrors it into its caches and views
  //   gone(how)      the note left this surface: 'completed' | 'deleted'
  //   remove()       the trash when it is not a plain delete (a margin note
  //                  on several sentences, a pad's doc-driven delete); may
  //                  return a promise — a rejection marks the note. null:
  //                  no trash.
  //   local()        what the note shows changed (optimistic, or put back)
  //                  — a host whose re-renders read a copy syncs it here
  //   track(p)       wrap each write (the pad counts writes in flight)
  // Anything else (onFocus, onBlur, onInput, onCommit, onHidden, onPinned,
  // showManuscriptChip, …) passes through to buildNoteElement.
  // Every note write in flight in this document. settled() resolves once
  // they have all answered — a page that reloads its notes waits for it, or
  // its GET can overtake the last save (the modal closed inside the save
  // debounce: the tile came back with the old text).
  const inflight = new Set();
  const settled = () => Promise.allSettled([...inflight]);
  function inFlight(p) {
    const tracked = Promise.resolve(p);
    inflight.add(tracked);
    const done = () => inflight.delete(tracked);
    tracked.then(done, done);
    return tracked;
  }

  function createNoteController(note, hooks) {
    const { el: elOf, rerender, changed, gone, remove, track, local, ...pass } = hooks || {};
    const A = window.WriteSysNoteAPI;
    const write = (p) => inFlight(track ? track(p) : p);
    const el = () => (elOf ? elOf() : null);
    const saved = (fields) => {
      if (note.saveFailed && note.unsavedBody == null) { delete note.saveFailed; markSaveFailed(el(), false); }
      if (changed) changed(fields);
    };
    const failed = (what) => (err) => {
      console.warn(`note ${note.note_id}: ${what} failed:`, err && err.message ? err.message : err);
      note.saveFailed = true;
      markSaveFailed(el(), true);
    };
    const left = (how) => () => { if (gone) gone(how); };
    const shown = () => { if (local) local(); };
    const handlers = Object.assign({}, pass, {
      // Resolves once the server has the text; rejects otherwise (the note
      // shows it and retries — buildNoteElement's saveText). '' — not
      // null: the server reads a null body as "unchanged".
      onSaveText: async (text) => {
        await write(A.update(note.note_id, { body: text.trim() }));
        note.body = text.trim() || null;
        saved({ body: note.body });
      },
      onColor: (color) => {
        const was = note.color;
        if (color === was) return;
        note.color = color;
        shown();
        if (rerender) rerender();
        write(A.update(note.note_id, { color })).then(() => saved({ color }), (err) => {
          note.color = was;
          failed('recolour')(err);
          shown();
          if (rerender) rerender(); // the fresh element carries the mark
        });
      },
      onDims: (patch) => {
        const was = {};
        Object.keys(patch).forEach((k) => { was[k] = note[k]; });
        Object.assign(note, patch);
        shown();
        if (el()) updateDims(el(), note);
        write(A.update(note.note_id, patch)).then(() => saved(patch), (err) => {
          Object.assign(note, was);
          failed('change')(err);
          shown();
          if (el()) updateDims(el(), note);
        });
      },
      onDelete: remove === null ? null
        : (remove
          ? () => { Promise.resolve().then(remove).catch(failed('delete')); }
          : () => { write(A.remove(note.note_id)).then(left('deleted'), failed('delete')); }),
      onComplete: () => { write(A.complete(note.note_id)).then(left('completed'), failed('complete')); },
      onScorePoints: (points) => { write(A.scorePoints(note.note_id, points)).catch(failed('points')); },
      // Tags and the manuscript link change note.* only once saved; the
      // chips re-render from note.
      onAddTag: async (name) => {
        try {
          const r = await write(A.addTag(note.note_id, name));
          note.tags = (r && r.tags) || note.tags;
          saved({ tags: note.tags });
        } catch (e) { failed('add tag')(e); }
      },
      onRemoveTag: async (tagId) => {
        try {
          await write(A.removeTag(note.note_id, tagId));
          note.tags = (note.tags || []).filter((x) => x.tag_id !== tagId);
          saved({ tags: note.tags });
        } catch (e) { failed('remove tag')(e); }
      },
      onLinkManuscript: async (mid) => {
        try {
          const r = await write(A.linkManuscript(note.note_id, mid));
          note.manuscript_id = r.manuscript_id || null;
          note.manuscript_name = r.manuscript_name || '';
          saved({ manuscript_id: note.manuscript_id, manuscript_name: note.manuscript_name });
        } catch (e) { failed('link manuscript')(e); }
      },
      onUnlinkManuscript: async () => {
        try {
          await write(A.linkManuscript(note.note_id, 0));
          note.manuscript_id = null;
          note.manuscript_name = '';
          saved({ manuscript_id: null, manuscript_name: '' });
        } catch (e) { failed('unlink manuscript')(e); }
      },
    });
    return handlers;
  }

  // mountLiveNote(host, note, { onGone, onPinned, lockBody, focus }): puts
  // THE note — the full component, every chip and control, bound to the
  // API — into host (replacing a previous mount). lockBody for someone
  // else's note (the text is theirs; chips stay live). Returns the element.
  function mountLiveNote(host, note, opts) {
    opts = Object.assign({}, opts || {}, { host });
    const had = host.querySelector(':scope > .sticky-note');
    const focused = !!(had && document.activeElement && had.contains(document.activeElement));
    // A note outside the margin and the pad: the modal, the grid tiles, the
    // mantras veil. Completing or deleting it hands it back (onGone).
    const el = buildNoteElement(note, createNoteController(note, {
      el: () => host.querySelector(':scope > .sticky-note'),
      rerender: () => mountLiveNote(host, note, opts),
      gone: () => { if (opts.onGone) opts.onGone(note); },
      onPinned: () => { if (opts.onPinned) opts.onPinned(note); },
    }), { showDelete: true, showComplete: true, lockBody: !!opts.lockBody });
    if (had) had.replaceWith(el); else host.appendChild(el);
    const ta = el.querySelector('.note-input');
    if (ta) {
      ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
      if (focused || opts.focus) { ta.focus(); try { const n = ta.value.length; ta.setSelectionRange(n, n); } catch (e) { /* not a text control */ } }
    }
    return el;
  }

  // squareCols: the forming-square tiling's column count for n items —
  // ⌈√n⌉: 1 → 1, 2 → 1×2, 3 → 2+1, 4 → 2×2, 5 → 3+2, 6 → 3×2, 7 → 3×2+1 …
  // Shared by the note modal's placement tiles and the mantras veil.
  const squareCols = (n) => Math.max(1, Math.ceil(Math.sqrt(n)));
  const WriteSysNoteWidget = { squareCols, buildUncreatedNote, createNoteController, settled, mountLiveNote, PIN_SVG, pinnable, buildTypeChip, typeColor, typeIsTask, buildNoteElement, buildNoteSquare, buildColorDot, buildDimChip, buildCriteriaRow, criteriaMatches, attachTagAutocomplete, tagCounts, renderTags, updatePriorityFlagUI, updateDims, isTask, canScore, listTaskTypes, COLORS, LINK_SVG, openManuscriptPicker, listManuscripts };
  if (typeof window !== 'undefined') window.WriteSysNoteWidget = WriteSysNoteWidget;
})();
