/**
 * The suggested-edit modals, both on the pane-widget shell (pane-widget.js):
 * LEFT the suggested text, RIGHT the committed text; each pane opens
 * FORMATTED and drops into its mono source on a click (formattedMono).
 *
 *   open(store, sentenceId, opts) — the editor: your edit (autosaved via the
 *     shared edit pane), everyone else's and stale ones on the left rail,
 *     committed history 0..3 on the right, ✓/✗ review, revert/redo, a
 *     ‹ i/n › tour across the book's suggested edits.
 *   openHistory(ev) — read-only: one review event from settings' audit
 *     table, from its snapshots.
 *
 * The store (WriteSysSuggestions, suggestions.js) owns the rows and the
 * write path; this file owns the DOM. Diff + command rendering:
 * suggestion-diff.js (renderDiffHTML, renderCommandsHTML).
 */
(function () {
  // Desktop↔mobile breakpoint — must match book.css's
  // `@media (max-width: 1239px)`. DERIVED, not arbitrary (CLAUDE.md N13):
  // 2×(band 300 + gap 32) + page 576 = 1240 is the narrowest viewport where
  // the page and both gutter bands fit side by side.
  const MOBILE_MEDIA = '(max-width: 1239px)';

  const GREEN = '#2e7d32';
  const RED = '#b03030';
  const BLUE = 'var(--accent)'; // css/book/01-tokens.css
  const AMBER = '#c77d00';
  const svg = (body) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${body}</svg>`;
  const ICON = {
    check: svg('<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M3 8.5l3.5 3.5L13 4.5"/>'),
    x: svg('<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M4 4l8 8M12 4l-8 8"/>'),
    revert: svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M3.2 6.2a5.2 5.2 0 1 1-.4 3.3"/><path fill="currentColor" d="M2.2 2.2v4.8h4.8z"/>'),
    redo: svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M12.8 6.2a5.2 5.2 0 1 0 .4 3.3"/><path fill="currentColor" d="M13.8 2.2v4.8H9z"/>'),
  };

  // The open editor's flush-then-close (resolves false when a save fails
  // and the editor stays). One editor at a time.
  let activeClose = null;

  // ================= shared pane plumbing =================

  // Formatted views paint into a shadow tree (scratch-render.js) so the
  // book's typography applies without the page's rules leaking in.
  function paint(host, html) {
    if (window.WriteSysScratchRender) window.WriteSysScratchRender.renderHTML(host, html);
    else host.innerHTML = html;
  }

  // The mono overlay's →/↵ markers over the raw whitespace of escaped HTML,
  // so a formatted view keeps the edit's structure visible.
  function glyphizeWS(html) {
    return html
      .replace(/\t/g, '<span class="sd-tab"><span class="sd-g">→</span>\t</span>')
      .replace(/\n/g, '<span class="sd-nl"><span class="sd-g">↵</span></span>\n');
  }

  // Text as it READS: inline commands wear their live renders (a committed
  // &marker its symbol) over the structure glyphs; the literal command is
  // the mono view a click away.
  function paintRaw(host, text) {
    paint(host, glyphizeWS(renderCommandsHTML(escapeHTML(text))));
  }

  function monoEditor(value, { readOnly, onInput } = {}) {
    const p = window.WriteSysEditPane.createMonoEditor({
      value, overlayHTML: window.WriteSysEditPane.tabMarkupHTML, onInput,
    });
    if (readOnly) {
      p.textarea.readOnly = true;
      p.textarea.spellcheck = false;
    }
    return p;
  }

  function fmtView(className, title) {
    const el = document.createElement('div');
    el.className = 'sgm-fmt ' + className;
    el.title = title;
    return el;
  }

  // formattedMono over a read-only mono pane: click → source, blur → back.
  function readOnlyToggle(fmtEl, pane, render) {
    const ctl = window.WriteSysPaneWidget.formattedMono({
      fmtEl,
      render,
      showMono: () => { pane.wrap.hidden = false; pane.autoGrow(); },
      hideMono: () => { pane.wrap.hidden = true; },
      rawText: () => pane.textarea.value,
      focusMono: (at) => {
        pane.textarea.focus();
        if (at != null) pane.textarea.setSelectionRange(at, at);
      },
    });
    pane.textarea.addEventListener('blur', () => ctl.exitMono());
    return ctl;
  }

  function shell() {
    const overlay = document.createElement('div');
    overlay.id = 'suggestion-modal-overlay';
    const modal = document.createElement('div');
    modal.id = 'suggestion-modal';
    return { overlay, modal };
  }

  // ================= the editor's data =================

  const reviewColor = (row) => row && row.review_status === 'accepted' ? GREEN
    : row && row.review_status === 'rejected' ? RED : null;
  const basisOf = (row) => (row.base_text != null ? row.base_text : null);
  const initial = (name) => (name[0] || '?').toUpperCase();

  // RIGHT-pane versions: 0 = committed (this migration); k = the text k
  // commits back, from the history-bars data already loaded for the left
  // margin (previous_sentence_id chains, 3 back).
  function historyVersions(sentenceId, original) {
    const H = window.WriteSysHistory;
    const entry = H && H.bySentenceId ? H.bySentenceId[sentenceId] : null;
    const hist = (entry && entry.history) || [];
    const versions = [{ k: 0, text: original }];
    for (let k = 1; k <= 3; k++) versions.push({ k, text: hist[k - 1] ? hist[k - 1].text : null });
    return versions;
  }

  // The right rail. Only the CURRENT commit carries a content fingerprint —
  // the shell's NEW badge fires when the shown edit was written against
  // DIFFERENT text than this. A version equal to the one after it is greyed:
  // nothing changed there.
  function historyRail(versions, original) {
    return versions.map((v) => {
      if (v.k === 0) {
        return { key: 0, label: '0', title: 'Committed text (current) — click again to collapse', data: { ver: '0' }, content: original };
      }
      const plural = v.k > 1 ? 's' : '';
      const dis = v.text == null || v.text === versions[v.k - 1].text;
      return {
        key: v.k, label: String(v.k), disabled: dis, data: { ver: String(v.k) },
        title: v.text == null ? `No record ${v.k} commits back`
          : dis ? `Unchanged ${v.k} commit${plural} ago` : `${v.k} commit${plural} ago`,
      };
    });
  }

  // The left rail: you first ("0" until your text differs, then your
  // letter), then everyone else's fresh edit, then stale ones. `others` and
  // `stale` are the lists as the modal opened (a stale edit accepted on a
  // tour keeps its place); `me` is live.
  function railEntries({ viewer, me, others, stale, original, ownChanged }) {
    const mine = ownChanged || !!me;
    const list = [{
      key: 'me', kind: 'me',
      label: mine ? initial(viewer) : '0',
      title: mine ? 'Your suggestion' : 'Committed text — type to suggest',
      color: reviewColor(me),
      // Your basis: the stored one, or — while typing something new — the
      // current text itself (you are writing against it right now).
      basis: me ? basisOf(me) : original,
    }];
    others.forEach((r) => list.push({
      key: 'u:' + r.user_id, kind: 'other', row: r,
      label: initial(r.user_id), title: `${r.user_id}'s suggestion`,
      color: reviewColor(r), basis: basisOf(r),
    }));
    stale.forEach((r, i) => list.push({
      key: 'st:' + i, kind: 'stale', row: r,
      label: initial(r.user_id),
      title: `${r.user_id}'s STALE suggestion (from an earlier commit — review or reject)`,
      className: 'stale', color: reviewColor(r), basis: basisOf(r),
    }));
    return list;
  }

  // Opened from a footnote body: the caret goes just inside the k-th
  // "&footnote{" — the note IS this sentence; only the caret knows which
  // note was clicked (FOOTNOTES_PLAN.md §5). → index, or -1.
  function caretAfterToken(text, caret) {
    const tok = caret.token || '&footnote{';
    let at = -1;
    for (let k = 0, from = 0; k <= (caret.ordinal || 0); k++) {
      at = text.indexOf(tok, from);
      if (at < 0) return -1;
      from = at + tok.length;
    }
    return at + tok.length;
  }

  // ================= the page under a phone modal =================

  // The BOOK must not move while the phone modal is up (2026-11-23): a flick
  // in the overlay chained through to the page, and iOS scrolls the document
  // to reveal a focused textarea — then the close re-rendered around a
  // drifted offset. The body is pinned (fixed at -scrollY, the iOS-proof
  // lock), and `top` — the sentence's viewport offset as it was pinned — is
  // the one number the close restores ABSOLUTELY (2026-11-25): iOS puts back
  // the scroll it remembered when the keyboard opened (0, under the pin) on
  // blur, before or after the render lands.
  function createPagePin(sentenceId) {
    let pin = null; // { x, y, top }
    return {
      lock() {
        if (pin) return;
        const frag = document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`);
        pin = { x: window.scrollX, y: window.scrollY, top: frag ? frag.getBoundingClientRect().top : null };
        document.body.style.top = `${-pin.y}px`;
        document.body.style.left = `${-pin.x}px`;
        document.body.classList.add('sgm-page-locked');
      },
      unlock() {
        if (!pin) return;
        const { x, y } = pin;
        pin = null;
        document.body.classList.remove('sgm-page-locked');
        document.body.style.top = '';
        document.body.style.left = '';
        window.scrollTo(x, y);
      },
      pinnedTop: () => (pin && typeof pin.top === 'number' ? pin.top : null),
    };
  }

  // PHONE: the note margin is hidden, so the sentence's notes stack BELOW the
  // modal, all inside the overlay as flowing content (a scrollable column —
  // book.css mobile block); no fixed-position math, which pinch zoom,
  // keyboards and collapsing URL bars make lie. DESKTOP: the fixed, centred
  // modal, a sibling of the overlay. The layout follows the breakpoint while
  // open (2026-10-18). → { stack(), destroy() }
  function mountLayout({ overlay, modal, sentenceId, original, pin }) {
    const root = window.WriteSysShell.paneRoot(); // its pane, never the screen (N16)
    const mql = window.matchMedia(MOBILE_MEDIA);
    const N = window.WriteSysNotes;
    let stack = null;
    const place = (mobile) => {
      if (mobile) {
        pin.lock();
        overlay.appendChild(modal);
        if (!stack && N && N.buildMobileNoteStack) {
          stack = N.buildMobileNoteStack(sentenceId, original);
          if (stack) {
            overlay.appendChild(stack);
            // Detached elements measure 0: autosize again now it is in the DOM.
            N.refreshMobileNoteStack();
          }
        }
      } else {
        pin.unlock();
        if (stack) { stack.remove(); stack = null; }
        root.appendChild(modal);
      }
    };
    const onChange = (e) => {
      place(e.matches);
      // Notes edited in the stack: the margin re-renders from the same data.
      if (!e.matches && N && N.currentSentenceId === sentenceId) N.renderStickyNotes();
    };
    place(mql.matches);
    mql.addEventListener('change', onChange);
    return {
      stack: () => stack,
      destroy() {
        mql.removeEventListener('change', onChange);
        if (stack) { stack.remove(); stack = null; }
      },
    };
  }

  // ================= after the editor closes =================

  // Show the edited sentence: stamp ?scroll_to= (a hard reload comes back
  // here; replaceState keeps history clean), patch it into the current pages
  // at once, then the full re-paginate (seconds on a long book) swaps in the
  // authoritative layout anchored on it — at the pinned offset on a phone.
  // A re-login while the editor was open deferred the renderer's refresh
  // (refreshAfterRelogin): run it now, our text being flushed, so whatever
  // landed meanwhile shows too.
  async function showEdited(store, sentenceId, { changed, pinnedTop }) {
    const R = window.WriteSysRenderer;
    const holdPinned = () => { if (pinnedTop !== null && R && R.holdSentenceAt) R.holdSentenceAt(sentenceId, pinnedTop); };
    const deferredRefresh = !!(R && R._refreshWhenEditorCloses);
    if (deferredRefresh) R._refreshWhenEditorCloses = false;
    if (!changed && !deferredRefresh) { holdPinned(); return; }

    const url = new URL(window.location.href);
    url.searchParams.set('scroll_to', sentenceId);
    window.history.replaceState(null, '', url.toString());

    if (R && R.patchSentenceInPlace && R.patchSentenceInPlace(sentenceId)) {
      document.querySelectorAll(`.sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`)
        .forEach((el) => el.classList.add('selected'));
    }
    if (deferredRefresh) {
      await R.refreshAfterRelogin();
      holdPinned();
    } else if (R && R.renderManuscript) {
      await R.renderManuscript({
        anchorSentenceId: sentenceId,
        selectSentenceId: sentenceId,
        anchorViewportTop: pinnedTop === null ? undefined : pinnedTop,
      });
    }
    if (window.WriteSysPush) window.WriteSysPush.refresh();
  }

  // ================= the editor =================

  function open(store, sentenceId, opts) {
    if (document.getElementById('suggestion-modal')) return;
    if (store.loadFailed) {
      alert('Suggested edits did not load — reload the page to edit.');
      return;
    }
    opts = opts || {};
    const R = window.WriteSysRenderer;
    const original = (R && R.sentenceMap && R.sentenceMap[sentenceId]) || '';
    const openCurrent = store.bySentenceId[sentenceId] !== undefined ? store.bySentenceId[sentenceId] : original;
    const versions = historyVersions(sentenceId, original);
    const mineRow = () => (store.rowsBySentence[sentenceId] || []).find((r) => r.user_id === store.viewer);
    const others = (store.rowsBySentence[sentenceId] || []).filter((r) => r.user_id !== store.viewer);
    const stale = store.staleBySentence[sentenceId] || [];
    const { overlay, modal } = shell();

    // ---- state ----
    let leftSel = 'me';    // the left rail's choice (the widget calls onSelect before `w` exists)
    let redoText = null;   // what a revert discarded — SHORT-LIVED by design: gone at the next keystroke or reopen
    let staleAlerted = false;
    let pane = null, saver = null, leftCtl = null, rightCtl = null; // mounted below

    const ownChanged = () => !!pane && pane.textarea.value !== original;
    const entries = () => railEntries({ viewer: store.viewer, me: mineRow(), others, stale, original, ownChanged: ownChanged() });
    const leftEntry = () => entries().find((e) => e.key === leftSel) || entries()[0];
    const isMine = (entry) => !entry || entry.kind === 'me';
    const rowOf = (entry) => (isMine(entry) ? mineRow() : entry.row);

    // ---- the shell ----
    const w = window.WriteSysPaneWidget.create({
      className: 'sgm-widget',
      newBadgeTitle: 'The committed text changed after this edit was written',
      headerHTML: '<span class="sn-status" title="Your edit auto-saves as you type. Closing flushes first — nothing is lost.">Suggest edit</span>',
      left: {
        rail: entries,
        onSelect: (key) => { leftSel = key; showLeft(); },
        actions: () => leftActions(),
        title: () => {
          const entry = leftEntry();
          if (isMine(entry)) return 'suggested edit';
          return entry.kind === 'stale' ? `${entry.row.user_id} · stale` : entry.row.user_id;
        },
      },
      right: {
        rail: () => historyRail(versions, original),
        onChange: (k) => showVersion(k),
        openByDefault: true,
        defaultKey: 0,
        title: (k) => (k === 0 ? 'currently committed' : `${k} commit${k > 1 ? 's' : ''} ago`),
      },
      nav: { // ‹ i/n › across the manuscript's suggested edits, in book order
        info: () => {
          const list = store.suggestedOrder();
          const i = list.indexOf(sentenceId);
          return { i: i >= 0 ? i + 1 : null, n: list.length };
        },
        prev: () => nav(store, sentenceId, -1),
        next: () => nav(store, sentenceId, +1),
      },
    });
    modal.appendChild(w.el);
    const titleEl = modal.querySelector('.sn-status');
    w.leftContent.innerHTML = '<div class="sgm-left"></div>';
    const leftHost = w.leftContent.querySelector('.sgm-left');

    // The left pane wears the shown edit's verdict as a pale wash.
    const syncShade = () => {
      const row = rowOf(leftEntry());
      leftHost.classList.toggle('rv-accepted', !!row && row.review_status === 'accepted');
      leftHost.classList.toggle('rv-rejected', !!row && row.review_status === 'rejected');
    };
    // Everything derived from the text and the review state, in one place.
    const refresh = () => {
      titleEl.textContent = ownChanged() ? 'Suggested edit' : 'Suggest edit';
      syncShade();
      w.refresh();
    };
    // A verdict or a revert ends the look-closer: back to the formatted view,
    // focus released, so ←/→ flips straight to the next suggested edit.
    const endLookCloser = () => {
      pane.textarea.blur();
      leftCtl.exitMono();
    };

    // ---- the left pane: your editor, or someone else's text read-only ----
    const otherView = document.createElement('div');
    otherView.className = 'sgm-other-view';
    otherView.hidden = true;
    otherView.tabIndex = -1; // focusable, so blur can return it to formatted
    leftHost.appendChild(otherView);

    // Draft safety net: a fresh unsaved draft (a failed save, a crash) comes back.
    const draftKey = `ms-draft-suggest-${sentenceId}`;
    const draft = window.WriteSysEditPane.readDraft(draftKey);
    const restored = !!(draft && draft.t !== openCurrent);
    pane = monoEditor(restored ? draft.t : openCurrent, { onInput: () => saver.poke() });
    pane.textarea.classList.add('suggestion-modal-textarea');
    leftHost.insertBefore(pane.wrap, otherView);
    // The shared edit component: autosave as you type, retry ladder, dirty
    // tracking, flush-or-refuse close (edit-pane.js).
    saver = window.WriteSysEditPane.createAutosaver({
      initialValue: openCurrent, // server truth — a restored draft counts as dirty
      draftKey,
      getValue: () => pane.textarea.value,
      save: async (text) => {
        await store.putSuggestion(sentenceId, text);
        store.recordOwnSuggestion(sentenceId, text, original);
        refresh();
      },
      statusEl: w.saveEl,
      onFatal: (e) => {
        if (e.status !== 409) return null;
        // 409 = stale migration (renderer.js's stale banner): reloading is the
        // only way forward, but the text must be copyable first.
        if (!staleAlerted) {
          staleAlerted = true;
          alert('The manuscript was updated underneath this edit. Copy your text somewhere safe, then reload the page.');
        }
        return 'manuscript updated — copy your text, then reload';
      },
    });

    // ---- the right pane: committed history, read-only ----
    const versionPane = monoEditor('', { readOnly: true });
    versionPane.textarea.classList.add('suggestion-modal-original', 'sgm-version-text');
    w.rightContent.appendChild(versionPane.wrap);
    const rightText = () => {
      const k = w.rightKey == null ? 0 : w.rightKey;
      return (versions[k] && versions[k].text) || '';
    };

    // ---- formatted views (2026-08-23): the left is the red/green word diff
    // against WHATEVER version the right pane shows ----
    const leftFmt = fmtView('sgm-fmt-left', 'Click to edit');
    leftHost.appendChild(leftFmt);
    const rightFmt = fmtView('sgm-fmt-right', 'Click for the raw source');
    w.rightContent.appendChild(rightFmt);
    const dmp = window.WriteSysRenderHTML ? window.WriteSysRenderHTML._dmp() : null;
    leftCtl = window.WriteSysPaneWidget.formattedMono({
      fmtEl: leftFmt,
      render: () => {
        const entry = leftEntry();
        const txt = isMine(entry) ? pane.textarea.value : entry.row.text;
        const src = rightText();
        if (txt === src) { paintRaw(leftFmt, txt); return; }
        // The diff renders structure through its own ¶/§ markers (the
        // on-page idiom). One exception (2026-11-28): a LEADING marker both
        // sides share emits nothing — on the page the <p> shows the break,
        // but a pane has no <p>, so paint it like the raw view (↵ →) or the
        // paragraph indent vanishes the moment the text differs.
        const H = window.WriteSysRenderHTML;
        const leadTxt = H ? H.leadingMarker(txt) : '';
        const lead = leadTxt && leadTxt === (H ? H.leadingMarker(src) : '') ? glyphizeWS(escapeHTML(leadTxt)) : '';
        paint(leftFmt, lead + renderCommandsHTML(renderDiffHTML(src, txt, dmp)));
      },
      showMono: () => {
        const own = isMine(leftEntry());
        pane.wrap.hidden = !own;
        otherView.hidden = own;
        if (own) pane.autoGrow(); // sizes measured while hidden are garbage
      },
      hideMono: () => { pane.wrap.hidden = true; otherView.hidden = true; },
      rawText: () => (isMine(leftEntry()) ? pane.textarea.value : ''), // the caret lands where you clicked
      focusMono: (at) => {
        if (!isMine(leftEntry())) { otherView.focus(); return; }
        pane.textarea.focus();
        if (at != null) pane.textarea.setSelectionRange(at, at);
      },
    });
    rightCtl = readOnlyToggle(rightFmt, versionPane, () => paintRaw(rightFmt, rightText()));
    pane.textarea.addEventListener('blur', () => leftCtl.exitMono());
    otherView.addEventListener('blur', () => leftCtl.exitMono());

    function showLeft() {
      const entry = leftEntry();
      if (!isMine(entry)) {
        otherView.textContent = entry.row.text;
        otherView.classList.toggle('stale', entry.kind === 'stale');
      }
      leftFmt.classList.toggle('sgm-fmt-ro', !isMine(entry)); // yours reads white, others' keep the tan
      leftCtl.exitMono(); // a switch lands back in the formatted view
      syncShade(); // (the widget refreshes itself after onSelect)
    }
    function showVersion(k) {
      if (k == null) return; // collapsed — nothing to render
      versionPane.textarea.value = versions[k].text || '';
      versionPane.autoGrow(); // re-mirrors the →/↵ overlay
      rightCtl.sync(); // the right pane paints the version…
      leftCtl.sync(); // …and the left diffs against it
    }

    // ---- review, revert, redo ----
    async function review(entry, target) {
      try {
        // Your own edit may still be mid-autosave: the row must exist first.
        if (isMine(entry) && !(await saver.flush())) return;
        const row = rowOf(entry);
        if (!row) return;
        const next = row.review_status === target ? null : target; // re-click clears
        if (!(await store.review(sentenceId, row, next, original))) {
          alert('Another suggestion on this sentence is already accepted.');
          return;
        }
        refresh();
        // Accepting the sentence you OPENED is the last step (2026-11-09); on
        // a tour (‹ ›, ←/→, push's first edit) the modal stays for the next.
        if (next === 'accepted' && !opts.viaNav) { await close(); return; }
        endLookCloser();
      } catch (e) {
        alert('Review failed: ' + (e.message || e));
      }
    }
    function revert() {
      redoText = pane.textarea.value !== original ? pane.textarea.value : null;
      setText(original);
      endLookCloser();
      refresh();
    }
    function redo() {
      const text = redoText;
      redoText = null;
      setText(text);
      leftCtl.sync();
      refresh();
    }
    function setText(text) {
      pane.textarea.value = text;
      pane.autoGrow();
      saver.poke();
    }
    function leftActions() {
      const btns = [];
      const entry = leftEntry();
      if (store.canReview && entry) {
        const row = rowOf(entry);
        if (row || (isMine(entry) && ownChanged())) {
          const status = row ? row.review_status : null;
          btns.push(
            { icon: ICON.check, title: 'Accept', className: 'sgm-accept', color: GREEN, tint: true,
              active: () => status === 'accepted', onClick: () => review(entry, 'accepted') },
            { icon: ICON.x, title: 'Reject', className: 'sgm-reject', color: RED, tint: true,
              active: () => status === 'rejected', onClick: () => review(entry, 'rejected') },
          );
        }
      }
      // Revert / redo: YOUR edit only (ownership, not review power).
      if (isMine(entry)) {
        if (ownChanged()) {
          btns.push({ icon: ICON.revert, className: 'sgm-revert', title: 'Revert — restore the committed text',
            color: BLUE, tint: true, onClick: revert });
        }
        if (redoText != null) {
          btns.push({ icon: ICON.redo, className: 'sgm-redo', title: 'Redo the reverted edit',
            color: BLUE, tint: true, onClick: redo });
        }
      }
      return btns;
    }
    pane.textarea.addEventListener('input', () => { redoText = null; refresh(); });
    // Tab inserts a literal \t (a "\n\t" paragraph break is typeable, as in
    // the variation editor); Shift-Tab still leaves the field.
    pane.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        pane.insertAtCaret('\t');
      }
    });

    // ---- mount ----
    showVersion(0);
    window.WriteSysShell.paneRoot().appendChild(overlay);
    const pin = createPagePin(sentenceId);
    const layout = mountLayout({ overlay, modal, sentenceId, original, pin });
    refresh();
    // With nothing of yours here, open on the thing to look at: another
    // user's edit, else a stale one — an empty pane made underlined sentences
    // read as phantoms.
    if (!mineRow() && !ownChanged()) {
      const others = entries().filter((e) => e.kind !== 'me');
      if (others.length) w.selectLeft(others[0].key);
    }
    if (opts.caret) {
      const at = caretAfterToken(pane.textarea.value, opts.caret);
      if (at >= 0) {
        setTimeout(() => {
          try {
            if (!(leftCtl.isMono && leftCtl.isMono())) leftFmt.click(); // mono is entered by a click
            pane.textarea.focus();
            pane.textarea.setSelectionRange(at, at);
          } catch (e) { /* someone else's edit is shown — no caret */ }
        }, 0);
      }
    }
    w.refresh();

    // ---- close: ALWAYS flush first; a failing save keeps the modal open
    // with its status showing, so a stray click or Escape loses nothing ----
    async function close() {
      if (!(await saver.flush())) return false;
      activeClose = null;
      document.removeEventListener('keydown', onKey);
      saver.destroy();
      layout.destroy();
      overlay.remove();
      modal.remove();
      const pinnedTop = pin.pinnedTop();
      pin.unlock(); // before anything measures: the re-render anchors on the pre-edit spot
      const finalText = store.bySentenceId[sentenceId] !== undefined ? store.bySentenceId[sentenceId] : original;
      await showEdited(store, sentenceId, { changed: finalText !== openCurrent, pinnedTop });
      return true;
    }
    activeClose = close;
    // The backdrop closes — and so does the phone note stack's empty space
    // (the stack is the overlay's child, so a tap there missed the backdrop;
    // 2026-11-25).
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay || (layout.stack() && e.target === layout.stack())) close();
    });
    // Keys from ANYWHERE while open — the formatted default means focus
    // often never enters the modal. Escape closes; ←/→ flip through the
    // suggested edits unless a field has the focus (it keeps its arrows).
    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const t = document.activeElement;
        if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return;
        e.preventDefault();
        nav(store, sentenceId, e.key === 'ArrowLeft' ? -1 : 1);
      }
    }
    document.addEventListener('keydown', onKey);

    // No autofocus: the pane opens FORMATTED, and on phones focus pops the keyboard.
    pane.autoGrow();
    if (restored) {
      modal.querySelector('.sn-save').textContent = 'restored unsaved draft';
      saver.poke();
    }
  }

  // The tour: flip to the previous/next suggested edit (wrapping). The open
  // editor closes first (flushing; a failing save keeps it), the page
  // scrolls to the next edit, and it opens there. From a sentence with no
  // edit, the nearest one in that direction by document position.
  async function nav(store, currentId, step) {
    const list = store.suggestedOrder();
    if (!list.length) return;
    let i = list.indexOf(currentId);
    if (i >= 0) {
      i = (i + step + list.length) % list.length;
    } else {
      const order = window.WriteSysRenderer.currentSentences.map((s) => s.id);
      const pos = order.indexOf(currentId);
      const at = (id) => order.indexOf(id);
      i = step > 0 ? list.findIndex((id) => at(id) > pos) : list.reduce((k, id, j) => (at(id) < pos ? j : k), -1);
      if (i < 0) i = step > 0 ? 0 : list.length - 1; // nothing that way — wrap
    }
    const target = list[i];
    if (activeClose && !(await activeClose())) return;
    scrollForTour(target);
    open(store, target, { viaNav: true });
  }

  // The tour's scroll: on a phone the next modal PINS the page wherever it
  // finds it, so the scroll must have landed — instant there, smooth on
  // desktop where nothing pins.
  function scrollForTour(target) {
    const R = window.WriteSysRenderer;
    if (!R || !R.scrollToSentence) return;
    R.scrollToSentence(target, window.matchMedia(MOBILE_MEDIA).matches ? 'auto' : 'smooth');
  }

  // ================= the history dialog =================

  function openHistory(ev) {
    if (document.getElementById('suggestion-modal')) return;
    const { overlay, modal } = shell();
    const color = ev.status === 'accepted' ? GREEN : ev.status === 'rejected' ? RED : AMBER; // amber: 'unaccepted' by a migration
    const committed = ev.committed_text || '';
    const suggested = ev.suggested_text || '';
    let leftCtl = null, rightCtl = null;

    const w = window.WriteSysPaneWidget.create({
      className: 'sgm-widget',
      headerHTML: '<span class="sn-status">Suggested edit</span>',
      left: {
        rail: () => [{ key: 'sug', label: initial(ev.owner_id), title: `${ev.owner_id}'s suggestion`, color }],
        title: () => `${ev.owner_id} · ${ev.status} by ${ev.reviewer_id}`,
      },
      right: {
        rail: () => [{ key: 0, label: '0', title: 'Committed text at review time — click again to collapse' }],
        onChange: () => { if (leftCtl) leftCtl.sync(); if (rightCtl) rightCtl.sync(); },
        openByDefault: true,
        defaultKey: 0,
        title: () => 'committed at review time',
      },
    });
    modal.appendChild(w.el);
    w.leftContent.innerHTML = '<div class="sgm-left"></div>';
    const leftHost = w.leftContent.querySelector('.sgm-left');
    if (ev.status === 'accepted' || ev.status === 'rejected') leftHost.classList.add('rv-' + ev.status);

    const leftPane = monoEditor(suggested, { readOnly: true });
    leftPane.textarea.classList.add('suggestion-modal-textarea');
    leftHost.appendChild(leftPane.wrap);
    const rightPane = monoEditor(committed, { readOnly: true });
    rightPane.textarea.classList.add('suggestion-modal-original', 'sgm-version-text');
    w.rightContent.appendChild(rightPane.wrap);

    const leftFmt = fmtView('sgm-fmt-left sgm-fmt-ro', 'Click for the raw source');
    leftHost.appendChild(leftFmt);
    const rightFmt = fmtView('sgm-fmt-right', 'Click for the raw source');
    w.rightContent.appendChild(rightFmt);
    const dmp = typeof diff_match_patch !== 'undefined' ? new diff_match_patch() : null;
    leftCtl = readOnlyToggle(leftFmt, leftPane, () => paint(leftFmt, renderCommandsHTML(suggested === committed
      ? escapeHTML(suggested) : renderDiffHTML(committed, suggested, dmp))));
    rightCtl = readOnlyToggle(rightFmt, rightPane, () => paint(rightFmt, renderCommandsHTML(escapeHTML(committed))));

    const root = window.WriteSysShell.paneRoot(); // its pane, never the screen (N16)
    root.appendChild(overlay);
    root.appendChild(modal);
    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      modal.remove();
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    w.refresh();
  }

  window.WriteSysSuggestionModal = { open, nav, openHistory };
})();
