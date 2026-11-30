/**
 * WriteSysManuscriptChip — THE linked-manuscript chip, one component for every
 * surface: sketch widgets, the scratchpad title bar, and note cards. One
 * look (the old-library bookbinding leather with a gilt edge — canon = "in
 * the book", the chip names which book), one behavior:
 *
 *   linked + removable   →  [🔗 Name ×]   (× unlinks)
 *   linked + !removable  →  [🔗 Name]     (read-only, e.g. canon-pinned)
 *   unlinked             →  [🔗]          (click opens the manuscript picker)
 *
 * The picker and the manuscript list cache are also owned here — one picker,
 * one fetch, identical UX everywhere. Its styles: css/manuscript-chip.css,
 * linked on every page that loads this script.
 */
(function () {
  'use strict';

  const LINK_SVG = window.WriteSysIcons.link(11); // house icon, js/icons.js

  // Cached manuscript list (id + display name), shared by every picker.
  let manuscriptsPromise = null;
  function listManuscripts() {
    if (!manuscriptsPromise) {
      manuscriptsPromise = WriteSysHttp.get('api/home')
        .then((d) => (d.manuscripts || []).map((m) => ({ id: m.manuscript_id, name: m.display_name || m.name })));
      manuscriptsPromise.catch(() => { manuscriptsPromise = null; });
    }
    return manuscriptsPromise;
  }

  // THE manuscript picker: a search-and-pick popover anchored to `anchorEl`.
  // Calls onPick(manuscript_id). (Keeps the .note-linkpop classes — their
  // styles and z-index live in book.css; tests/test-note-save-failures.js
  // checks the menu is clickable over the note modal.)
  function openPicker(anchorEl, onPick, opts) {
    opts = opts || {};
    document.querySelectorAll('.note-linkpop').forEach((el) => el.remove());
    const pop = document.createElement('div');
    pop.className = 'note-linkpop';
    pop.innerHTML =
      '<input type="text" class="note-linkpop-q" placeholder="Search manuscripts…" autocomplete="off">' +
      '<div class="note-linkpop-list"><span class="note-linkpop-empty">Loading…</span></div>';
    document.body.appendChild(pop);
    const r = anchorEl.getBoundingClientRect();
    pop.style.position = 'absolute';
    pop.style.top = (window.scrollY + r.bottom + 4) + 'px';
    pop.style.left = (window.scrollX + Math.min(r.left, window.innerWidth - 240)) + 'px';

    const close = () => { document.removeEventListener('mousedown', outside, true); pop.remove(); };
    const outside = (e) => { if (!pop.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener('mousedown', outside, true), 0);

    const q = pop.querySelector('.note-linkpop-q');
    const list = pop.querySelector('.note-linkpop-list');
    q.focus();
    listManuscripts().then((all) => {
      if (!pop.isConnected) return;
      const render = () => {
        const needle = q.value.trim().toLowerCase();
        const hits = all.filter((m) => m.name.toLowerCase().includes(needle));
        const unlinkRow = opts.onUnlink ? '<button type="button" class="note-linkpop-unlink" data-mid="0">— unlink —</button>' : '';
        list.innerHTML = hits.length || unlinkRow
          ? unlinkRow + hits.map((m) => `<button type="button" data-mid="${m.id}"></button>`).join('')
          : '<span class="note-linkpop-empty">No matches</span>';
        // textContent (not innerHTML) for names — XSS-safe.
        const btns = list.querySelectorAll('button[data-mid]');
        hits.forEach((m, i) => { btns[i].textContent = m.name; });
      };
      render();
      q.addEventListener('input', render);
      q.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') close();
        if (e.key === 'Enter') { const b = list.querySelector('button[data-mid]'); if (b) b.click(); }
      });
      list.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-mid]');
        if (!b) return;
        close();
        const mid = parseInt(b.dataset.mid, 10);
        if (mid === 0 && opts.onUnlink) opts.onUnlink();
        else onPick(mid);
      });
    }).catch(() => { list.innerHTML = '<span class="note-linkpop-empty">Could not load manuscripts</span>'; });
  }

  /**
   * build(opts) → chip element (or null when there's nothing to show).
   *   linkedId, linkedName   — current link (falsy id = unlinked)
   *   removable              — show × (default true when onUnlink given)
   *   onPick(id)             — enables the unlinked → picker flow
   *   onUnlink()             — the × action
   *   hintLinked / hintUnlinked / hintReadonly — title texts (defaults fine)
   *   extraClass             — legacy/context hook classes (test selectors,
   *                            card-compact CSS); NEVER used for skin.
   */
  function build(opts) {
    const linked = !!opts.linkedId;
    if (!linked && !opts.onPick) return null;

    // Circle mode (bottom-row slot 1): a 26px round icon button like its
    // slot neighbors. Linked wears the leather+gilt; the name lives in the
    // tooltip; clicking opens the picker (with an unlink row when allowed).
    if (opts.circle) {
      const c = document.createElement('span');
      c.className = 'ms-circle' + (linked ? ' linked' : '');
      c.innerHTML = LINK_SVG;
      c.title = linked ? (opts.linkedName || 'Manuscript') : 'Link to manuscript';
      const removable = opts.removable !== false && !!opts.onUnlink;
      if (opts.onPick || (linked && removable)) {
        c.style.cursor = 'pointer';
        c.addEventListener('click', (e) => {
          e.stopPropagation();
          openPicker(c, (mid) => opts.onPick && opts.onPick(mid),
            { onUnlink: linked && removable ? opts.onUnlink : null });
        });
      }
      if (opts.extraClass) {
        // Hook classes only (test selectors / context) — 'tag-chip' is the
        // bar-chip SKIN and must not restyle the circle.
        c.classList.add(...opts.extraClass.split(/\s+/).filter((t) => t && t !== 'tag-chip'));
        c.classList.add('manuscript-chip', linked ? 'linked' : 'unlinked');
      }
      return c;
    }

    const chip = document.createElement('span');
    chip.className = 'ms-chip ' + (opts.extraClass || '');
    const icon = document.createElement('span');
    icon.className = 'ms-chip-icon';
    icon.style.display = 'inline-flex';
    icon.innerHTML = LINK_SVG;
    chip.appendChild(icon);

    if (linked) {
      chip.classList.add('linked');
      const name = document.createElement('span');
      name.className = 'ms-chip-name';
      name.textContent = opts.linkedName || 'Manuscript';
      chip.appendChild(name);
      const removable = opts.removable !== false && !!opts.onUnlink;
      if (removable) {
        chip.title = opts.hintLinked || ('Linked to ' + (opts.linkedName || 'a manuscript') + '. Click × to unlink.');
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'ms-chip-x';
        rm.textContent = '×';
        rm.title = 'Unlink';
        rm.addEventListener('click', (e) => { e.stopPropagation(); opts.onUnlink(); });
        chip.appendChild(rm);
      } else {
        chip.classList.add('readonly');
        chip.title = opts.hintReadonly || ('In ' + (opts.linkedName || 'this manuscript'));
      }
    } else {
      chip.classList.add('unlinked');
      chip.title = opts.hintUnlinked || 'Link to a manuscript';
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        openPicker(chip, (id) => opts.onPick(id));
      });
    }
    return chip;
  }

  window.WriteSysManuscriptChip = { build, openPicker, listManuscripts, LINK_SVG };
})();
