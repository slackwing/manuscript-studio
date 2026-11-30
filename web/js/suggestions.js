/**
 * Suggested-edits feature.
 *
 * Suggestions are keyed by original sentence_id so they never drift even if
 * an edit adds or removes sentence boundaries. Rendering is the FRAGMENT
 * MODEL (SUGGESTION_RENDER_PLAN.md): renderer.js renderSentencesToHTML
 * builds each sentence from its EFFECTIVE text (the suggestion if one
 * exists, else committed), segmented into command/prose fragments; a
 * lone-prose edit is word-diffed against the committed prose via
 * renderDiffHTML (defined in this file, called from the renderer). The diff
 * runs on RAW straight-quote text; smartquotes runs on the assembled HTML
 * afterwards (CLAUDE.md N9 — don't reorder).
 *
 * Loaded in parallel with the manuscript; endpoint failure is non-fatal.
 */

// Desktop↔mobile breakpoint — must match book.css:3056
// `@media (max-width: 1239px)`. DERIVED, not arbitrary (CLAUDE.md N13):
// 2×(band 300 + gap 32) + page 576 = 1240 is the narrowest viewport where
// the page and both gutter bands fit side by side.
const SUGGESTIONS_MOBILE_MEDIA = '(max-width: 1239px)';

const WriteSysSuggestions = {
  apiBaseUrl: 'api',

  // OWN fresh suggestions: sentence_id → text. The write-side view — modal
  // seeding, canonize/import composition, draft keys. Multi-user rendering
  // reads renderBySentenceId instead.
  bySentenceId: {},

  // v3 multi-user state (PERMISSIONS_PLAN §4).
  rows: [],               // every row the server let us see
  rowsBySentence: {},     // sid → fresh rows
  staleBySentence: {},    // sid → stale rows (dotted-underline affordance)
  renderBySentenceId: {}, // sid → TEXT of the winning suggestion (rendered diff)
  renderRowBySentence: {},// sid → the winning ROW (attribution, ✓/✗)
  viewer: '',
  canReview: false, // manage-suggestions (v3.1: covers OWN suggestions too)
  peopleRank: null,       // username → rank; null until People order loads

  // A failed REFRESH keeps the rows already loaded: an empty store would
  // hide every diff, and the edit modal would seed from the committed text,
  // so the first keystroke overwrote the viewer's suggestion on the server.
  // A failed FIRST load leaves loadFailed set and the modal refuses to open.
  async loadForMigration(migrationID) {
    if (!migrationID) return;
    try {
      const resp = await WriteSysHttp.get(`${this.apiBaseUrl}/migrations/${migrationID}/suggestions`);
      this.rows = resp.suggestions || [];
      this.viewer = resp.viewer || (window.currentSession && window.currentSession.username) || '';
      this.canReview = !!resp.can_review;
      this.loadedMigrationID = migrationID;
      this.loadFailed = false;
      await this.ensurePeopleRank();
      this.rebuildMaps();
    } catch (err) {
      if (this.loadedMigrationID === migrationID) {
        console.error('suggestions refresh failed — keeping the loaded ones:', err.message || err);
      } else {
        console.error('suggestions failed to load:', err.message || err);
        this.rows = [];
        this.loadFailed = true;
        this.rebuildMaps();
      }
    }
  // Counts on the chrome buttons derive from these rows — refresh them
    // whenever the rows change hands.
    if (window.WriteSysPush) window.WriteSysPush.refresh();
  },

  // People order → rank map (the display-priority tiebreak). Loaded once
  // per page; a saved drag order or role-seniority default, from the same
  // endpoint the People tab uses. Failure degrades to viewer-first.
  async ensurePeopleRank() {
    if (this.peopleRank) return;
    const r = window.WriteSysRenderer;
    if (!r || !r.manuscriptId) return;
    if (!this.rows.some(s => s.user_id !== this.viewer)) return; // own-only view — no order needed
    try {
      const data = await WriteSysHttp.get(`${this.apiBaseUrl}/manuscripts/${r.manuscriptId}/people`);
      // v3.2: the viewer's saved order is a localStorage display preference
      // overlaid on the server's role-seniority default.
      let order = data.order || [];
      try {
        const saved = JSON.parse(localStorage.getItem(`ms-people-order-${r.manuscriptId}`) || 'null');
        if (saved && saved.length) {
          const valid = new Set(order);
          const merged = saved.filter(u => valid.has(u));
          order.forEach(u => { if (!merged.includes(u)) merged.push(u); });
          order = merged;
        }
      } catch (e) { /* corrupt saved order — default wins */ }
      const rank = {};
      order.forEach((u, i) => { rank[u] = i; });
      this.peopleRank = rank;
    } catch (e) {
      this.peopleRank = null;
    }
  },

  rebuildMaps() {
    // The history bars' EDIT lane reads renderBySentenceId — refresh them
    // once this rebuild (and the sentence re-render that follows) settles.
    // Post-pagination loadHistory remains the authoritative layout pass.
    if (window.WriteSysHistory) {
      clearTimeout(this._historyRefresh);
      this._historyRefresh = setTimeout(() => window.WriteSysHistory.render(), 50);
    }
    this.bySentenceId = {};
    this.rowsBySentence = {};
    this.staleBySentence = {};
    this.renderBySentenceId = {};
    this.renderRowBySentence = {};
    const rankOf = (u) => {
      if (this.peopleRank && u in this.peopleRank) return this.peopleRank[u];
      return u === this.viewer ? 0 : 1 << 20; // fallback: my own edits first
    };
    for (const s of this.rows) {
      if (s.stale) {
        (this.staleBySentence[s.sentence_id] = this.staleBySentence[s.sentence_id] || []).push(s);
        continue;
      }
      (this.rowsBySentence[s.sentence_id] = this.rowsBySentence[s.sentence_id] || []).push(s);
      if (s.user_id === this.viewer) this.bySentenceId[s.sentence_id] = s.text;
    }
    // Winner per sentence: an ACCEPTED suggestion always wins (accepting is
    // exclusive per sentence); otherwise the first non-rejected by People
    // rank. Rejected suggestions never render in the manuscript — they stay
    // reachable through the modal's left rail.
    Object.keys(this.rowsBySentence).forEach(sid => {
      const cands = this.rowsBySentence[sid]
        .filter(s => s.review_status !== 'rejected')
        .sort((a, b) => {
          const aa = a.review_status === 'accepted' ? 0 : 1;
          const ab = b.review_status === 'accepted' ? 0 : 1;
          if (aa !== ab) return aa - ab;
          return rankOf(a.user_id) - rankOf(b.user_id);
        });
      if (cands.length) {
        this.renderBySentenceId[sid] = cands[0].text;
        this.renderRowBySentence[sid] = cands[0];
      }
    });
  },

  // Sentences with any UNREVIEWED suggestion row (stale included) — those
  // sentences are still pending: they neither push nor count as reviewed.
  _pendingSentences() {
    const pending = new Set();
    this.rows.forEach(s => { if (!s.review_status) pending.add(s.sentence_id); });
    return pending;
  },

  // PUSHABLE accepted rows ('all' | 'own') — fresh, accepted, and on a
  // fully-reviewed sentence (SUGGESTION_REVIEW_RULES.md). The push
  // button's live count; mirrors the server's push gate exactly.
  acceptedCount(scope) {
    const pending = this._pendingSentences();
    return this.rows.filter(s => !s.stale && s.review_status === 'accepted'
      && !pending.has(s.sentence_id)
      && (scope !== 'own' || s.user_id === this.viewer)).length;
  },

  // reviewedSentences: {reviewed, total} over sentences carrying ANY
  // suggestion row — a sentence counts reviewed only when EVERY row on it
  // (stale included) has a verdict. The ✓✗ button's progress readout.
  reviewedSentences() {
    const all = new Set();
    this.rows.forEach(s => all.add(s.sentence_id));
    const pending = this._pendingSentences();
    return { reviewed: all.size - pending.size, total: all.size };
  },

  // suggestionTotal: ALL fresh (non-stale) suggestions in scope — the
  // denominator of the accept button's (accepted/total) readout.
  suggestionTotal(scope) {
    return this.rows.filter(s => !s.stale
      && (scope !== 'own' || s.user_id === this.viewer)).length;
  },

  ownPendingCount() {
    return this.rows.filter(s => !s.stale && s.user_id === this.viewer && !s.review_status).length;
  },

  // acceptMany: accept the suggestion each sentence SHOWS — the rendered
  // winner, deletion proposals included — or, given a username, THAT
  // user's suggestion (range Delete auto-accepts the viewer's own deletions,
  // 2026-11-09), through the same review endpoint as the modal's ✓.
  // Already-accepted rows are left alone; a sentence whose other suggestion
  // is accepted (409) is counted, not forced. Returns { accepted, conflicts,
  // failed }.
  async acceptMany(sentenceIds, username) {
    const out = { accepted: 0, conflicts: 0, failed: 0 };
    for (const sid of sentenceIds) {
      const row = username
        ? (this.rowsBySentence[sid] || []).find(r => r.user_id === username)
        : this.renderRowBySentence[sid];
      if (!row || row.review_status === 'accepted') continue;
      try {
        await WriteSysHttp.post(`${this.apiBaseUrl}/sentences/${encodeURIComponent(sid)}/suggestion/review`,
          { username: row.user_id, status: 'accepted' });
        row.review_status = 'accepted';
        row.stale = false;
        out.accepted++;
      } catch (e) {
        if (e.status === 409) out.conflicts++;
        else out.failed++;
      }
    }
    if (out.accepted && window.WriteSysStats) window.WriteSysStats.refreshSoon(); // NEW ACCEPTED
    this.rebuildMaps();
    return out;
  },

  // uncontestedPendingCount: unreviewed fresh suggestions that are the ONLY
  // live suggestion on their sentence — what a batch accept would take.
  // scope 'own' counts the viewer's; 'all' counts everyone's.
  uncontestedPendingCount(scope) {
    let n = 0;
    Object.values(this.rowsBySentence).forEach(rows => {
      const live = rows.filter(r => r.review_status !== 'rejected');
      if (live.length !== 1) return; // contested (or nothing live)
      const r = live[0];
      if (r.review_status) return;   // already accepted
      if (scope === 'own' && r.user_id !== this.viewer) return;
      n++;
    });
    return n;
  },

  // Dotted-underline pass for stale suggestions — runs with the other
  // post-pagination affordance passes.
  markStaleSentences() {
    document.querySelectorAll('.sentence.has-stale-sugg').forEach(el => el.classList.remove('has-stale-sugg'));
    Object.keys(this.staleBySentence).forEach(sid => {
      document.querySelectorAll(`.sentence[data-sentence-id="${CSS.escape(sid)}"]`)
        .forEach(el => el.classList.add('has-stale-sugg'));
    });
  },

  // suggestedOrder: sentence ids carrying ANY suggestion row (fresh OR
  // stale, verdicted or not), in book order — the ‹ i/n › nav space. This
  // is EXACTLY the set the ✓✗ counter counts (reviewedSentences), so the
  // readout and the tour always agree; rejected/stale edits don't render
  // in the manuscript, but the tour still stops there and the modal opens
  // on the edit in question.
  suggestedOrder(filter) {
    const R = window.WriteSysRenderer;
    if (!R || !R.currentSentences) return [];
    return R.currentSentences.map(s => s.id).filter(id => {
      const fresh = this.rowsBySentence[id] || [];
      const stale = this.staleBySentence[id] || [];
      if (!fresh.length && !stale.length) return false;
      // 'pending': only sentences still awaiting a verdict (stale rows
      // included — they demand review too; the counter's complement).
      if (filter === 'pending') {
        return fresh.some(r => !r.review_status) || stale.some(r => !r.review_status);
      }
      return true;
    });
  },

  // _navModal: flip to the previous/next suggested edit. The open modal
  // flushes via its Escape path (close() flushes; a failing save keeps it
  // open), then the neighbor opens.
  async _navModal(currentId, step) {
    const list = this.suggestedOrder();
    if (!list.length) return;
    let i = list.indexOf(currentId);
    if (i < 0) {
      // Current sentence has no suggestion — land on the nearest one in
      // the step direction by document position.
      const R = window.WriteSysRenderer;
      const order = R.currentSentences.map(s => s.id);
      const pos = order.indexOf(currentId);
      i = step > 0
        ? list.findIndex(id => order.indexOf(id) > pos)
        : (() => { let k = -1; list.forEach((id, j) => { if (order.indexOf(id) < pos) k = j; }); return k; })();
      if (i < 0) i = step > 0 ? 0 : list.length - 1; // nothing in that direction — wrap
      const target = list[i];
      if (!this._activeClose || await this._activeClose()) {
        this._scrollForTour(target);
        this.openModal(target, { viaNav: true });
      }
      return;
    }
    const j = (i + step + list.length) % list.length; // the tour wraps
    const target = list[j];
    if (!this._activeClose || await this._activeClose()) {
      // The page follows the tour — the flipped-to edit scrolls into view
      // under the modal.
      this._scrollForTour(target);
      this.openModal(target, { viaNav: true });
    }
  },

  // The tour's scroll to the next edit. On a phone the modal that opens
  // next PINS the page at whatever scroll position it finds (openModal
  // lockPage), so the scroll must have landed already: instant there,
  // smooth on desktop where nothing pins.
  _scrollForTour(target) {
    const R = window.WriteSysRenderer;
    if (!R || !R.scrollToSentence) return;
    const mobile = window.matchMedia(SUGGESTIONS_MOBILE_MEDIA).matches;
    R.scrollToSentence(target, mobile ? 'auto' : 'smooth');
  },

  // putSuggestion PUTs a sentence's suggestion text — the ONE write path,
  // shared by the modal autosaver and range-delete.js. Rejects with an
  // ApiError (.status; 409 = stale migration). Callers own any local
  // bySentenceId mirroring and/or refetching.
  async putSuggestion(sentenceId, text) {
    await WriteSysHttp.put(`${this.apiBaseUrl}/sentences/${encodeURIComponent(sentenceId)}/suggestion`, { text });
  },

  openModal(sentenceId, opts) {
    if (document.getElementById('suggestion-modal')) return;
    if (this.loadFailed) {
      alert('Suggested edits did not load — reload the page to edit.');
      return;
    }
    opts = opts || {};
    const original = (window.WriteSysRenderer && window.WriteSysRenderer.sentenceMap)
      ? window.WriteSysRenderer.sentenceMap[sentenceId] || ''
      : '';
    const openCurrent = (this.bySentenceId[sentenceId] !== undefined)
      ? this.bySentenceId[sentenceId]
      : original;

    // RIGHT-pane versions: 0 = committed (this migration); k = the text k
    // commits back, straight from the history-bars data already loaded for the
    // left margin (previous_sentence_id chains, 3 back). A version whose text
    // matches the one after it is greyed out — nothing changed there.
    const histEntry = (window.WriteSysHistory && window.WriteSysHistory.bySentenceId)
      ? window.WriteSysHistory.bySentenceId[sentenceId] : null;
    const hist = (histEntry && histEntry.history) || [];
    const versions = [{ k: 0, text: original }];
    for (let k = 1; k <= 3; k++) {
      const h = hist[k - 1];
      versions.push({ k, text: h ? h.text : null });
    }

    const overlay = document.createElement('div');
    overlay.id = 'suggestion-modal-overlay';
    const modal = document.createElement('div');
    modal.id = 'suggestion-modal';
    // ---- The shared two-pane shell (pane-widget.js) --------------------
    // LEFT pane (always shows): your editable suggestion, or a read-only
    // view of another user's / a stale one — chosen on the left rail
    // (you at top: "0" until your text differs, then your letter).
    // RIGHT pane: committed history (0..3), open by default at 0; re-click
    // the selected version to collapse it. Accept ✓ / Reject ✗ are STATE
    // icon buttons on the left pane's action row, colored when active.
    const others = (this.rowsBySentence[sentenceId] || []).filter(r => r.user_id !== this.viewer);
    const stale = this.staleBySentence[sentenceId] || [];
    const mineRow = () => (this.rowsBySentence[sentenceId] || []).find(r => r.user_id === this.viewer);
    const ownLetter = (this.viewer[0] || '?').toUpperCase();
    let textarea = null; // assigned once the edit pane mounts below
    let leftCtl = null, rightCtl = null; // formatted↔mono controllers, mounted after the panes
    const ownChanged = () => !!textarea && textarea.value !== original;
    const GREEN = '#2e7d32';
    const RED = '#b03030';
    const reviewColor = (row) => row && row.review_status === 'accepted' ? GREEN
      : row && row.review_status === 'rejected' ? RED : null;

    const leftEntries = () => {
      const me = mineRow();
      const list = [{
        key: 'me', kind: 'me',
        label: ownChanged() || me ? ownLetter : '0',
        title: ownChanged() || me ? 'Your suggestion' : 'Committed text — type to suggest',
        color: reviewColor(me),
        // Your basis: the stored one, or — while typing something new —
        // the current text itself (you are writing against it right now).
        basis: me ? (me.base_text != null ? me.base_text : null) : original,
      }];
      others.forEach((r) => list.push({
        key: 'u:' + r.user_id, kind: 'other', row: r,
        label: (r.user_id[0] || '?').toUpperCase(),
        title: `${r.user_id}'s suggestion`,
        color: reviewColor(r),
        basis: r.base_text != null ? r.base_text : null,
      }));
      stale.forEach((r, i) => list.push({
        key: 'st:' + i, kind: 'stale', row: r,
        label: (r.user_id[0] || '?').toUpperCase(),
        title: `${r.user_id}'s STALE suggestion (from an earlier commit — review or reject)`,
        className: 'stale',
        color: reviewColor(r),
        basis: r.base_text != null ? r.base_text : null,
      }));
      return list;
    };
    let leftSel = 'me'; // tracked locally — the widget calls onSelect before `w` exists
    const leftEntry = () => leftEntries().find(e => e.key === leftSel) || leftEntries()[0];

    const ICON_CHECK = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="M3 8.5l3.5 3.5L13 4.5"/></svg>';
    const ICON_X = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M4 4l8 8M12 4l-8 8"/></svg>';
    const ICON_REVERT = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M3.2 6.2a5.2 5.2 0 1 1-.4 3.3"/><path fill="currentColor" d="M2.2 2.2v4.8h4.8z"/></svg>';
    const ICON_REDO = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M12.8 6.2a5.2 5.2 0 1 0 .4 3.3"/><path fill="currentColor" d="M13.8 2.2v4.8H9z"/></svg>';
    // Redo is deliberately SHORT-LIVED: it exists only between a revert and
    // the next keystroke (or a reopen) — an "in case" escape hatch, not a
    // history stack.
    let redoText = null;

    const review = async (entry, target) => {
      try {
        // Own suggestion may still be mid-autosave — flush so the row
        // exists server-side before reviewing it.
        if (entry.kind === 'me' && !(await saver.flush())) return;
        const row = entry.kind === 'me' ? mineRow() : entry.row;
        if (!row) return;
        const next = row.review_status === target ? null : target; // re-click clears
        try {
          await WriteSysHttp.post(`${this.apiBaseUrl}/sentences/${encodeURIComponent(sentenceId)}/suggestion/review`,
            { username: row.user_id, status: next });
        } catch (e) {
          if (e.status !== 409) throw e;
          alert('Another suggestion on this sentence is already accepted.');
          return;
        }
        row.review_status = next;
        if (window.WriteSysStats) window.WriteSysStats.refreshSoon(); // NEW ACCEPTED
        // Accepting FRESHENS a stale row (server does the same): it becomes
        // a live accepted edit of the sentence as it now reads — and its
        // badge basis rebases to the current text.
        if (next === 'accepted') {
          row.stale = false;
          row.base_text = original;
        }
        this.rebuildMaps();
        syncReviewShade();
        w.refresh();
        if (window.WriteSysPush) window.WriteSysPush.refresh();
        // Accepting the sentence you OPENED is the last step — close
        // (2026-11-09: it was always ✓ then click out). On a tour (‹ ›,
        // ←/→, push's first-edit) the modal stays for the next one.
        if (next === 'accepted' && !opts.viaNav) {
          await close();
          return;
        }
        // A verdict ends the look-closer: back to the formatted view, focus
        // released — so ←/→ flips straight to the next suggested edit.
        if (textarea) textarea.blur();
        if (leftCtl) leftCtl.exitMono();
      } catch (e) {
        alert('Review failed: ' + (e.message || e));
      }
    };

    const leftActions = () => {
      const btns = [];
      const entry = leftEntry();
      if (this.canReview && entry) {
        const row = entry.kind === 'me' ? mineRow() : entry.row;
        if (row || (entry.kind === 'me' && ownChanged())) {
          const status = row ? row.review_status : null;
          btns.push(
            { icon: ICON_CHECK, title: 'Accept', className: 'sgm-accept', color: GREEN, tint: true,
              active: () => status === 'accepted', onClick: () => review(entry, 'accepted') },
            { icon: ICON_X, title: 'Reject', className: 'sgm-reject', color: RED, tint: true,
              active: () => status === 'rejected', onClick: () => review(entry, 'rejected') },
          );
        }
      }
      // Revert / redo: YOUR suggestion only (ownership, not review power).
      // Revert puts the committed text back; redo restores what revert
      // discarded — until you type or reopen, then it's gone.
      if (!entry || entry.kind === 'me') {
        if (ownChanged()) {
          btns.push({ icon: ICON_REVERT, className: 'sgm-revert', title: 'Revert — restore the committed text',
            color: '#2a6fb0', tint: true, onClick: () => applyRevert() });
        }
        if (redoText != null) {
          btns.push({ icon: ICON_REDO, className: 'sgm-redo', title: 'Redo the reverted edit',
            color: '#2a6fb0', tint: true,
            onClick: () => {
              textarea.value = redoText;
              redoText = null;
              pane.autoGrow();
              saver.poke();
              updateTitle();
              if (leftCtl) leftCtl.sync();
              w.refresh();
            } });
        }
      }
      return btns;
    };

    const histEntries = () => versions.map((v) => {
      // Only the CURRENT commit carries a content fingerprint — the shell's
      // NEW badge fires when the shown edit was written against DIFFERENT
      // text than this (a no-op migration keeps them equal: no badge).
      if (v.k === 0) return { key: 0, label: '0', title: 'Committed text (current) — click again to collapse', data: { ver: '0' },
        content: original };
      const prev = versions[v.k - 1].text;
      const plural = v.k > 1 ? 's' : '';
      const dis = v.text == null || v.text === prev;
      return {
        key: v.k, label: String(v.k), disabled: dis, data: { ver: String(v.k) },
        title: v.text == null ? `No record ${v.k} commits back`
          : dis ? `Unchanged ${v.k} commit${plural} ago` : `${v.k} commit${plural} ago`,
      };
    });

    const w = window.WriteSysPaneWidget.create({
      className: 'sgm-widget',
      newBadgeTitle: 'The committed text changed after this edit was written',
      headerHTML: '<span class="sn-status" title="Your edit auto-saves as you type. Closing flushes first — nothing is lost.">Suggest edit</span>',
      left: {
        rail: leftEntries,
        onSelect: (key) => { leftSel = key; showLeft(key); },
        actions: leftActions,
        title: () => {
          const entry = leftEntry();
          if (!entry || entry.kind === 'me') return 'suggested edit';
          return entry.kind === 'stale' ? `${entry.row.user_id} · stale` : entry.row.user_id;
        },
      },
      right: {
        rail: histEntries,
        onChange: (k) => showVersion(k),
        openByDefault: true,
        defaultKey: 0,
        title: (k) => k === 0 ? 'currently committed' : `${k} commit${k > 1 ? 's' : ''} ago`,
      },
      // ‹ i/n › across the manuscript's suggested edits, in book order.
      nav: {
        info: () => {
          const list = this.suggestedOrder();
          const i = list.indexOf(sentenceId);
          return { i: i >= 0 ? i + 1 : null, n: list.length };
        },
        prev: () => this._navModal(sentenceId, -1),
        next: () => this._navModal(sentenceId, +1),
      },
    });
    modal.appendChild(w.el);

    // Left pane content (caller-owned): note line + editor host; a
    // read-only view swaps in for other/stale entries.
    w.leftContent.innerHTML = `<div class="sgm-left"></div>`;
    const otherView = document.createElement('div');
    otherView.className = 'sgm-other-view';
    otherView.hidden = true;
    w.leftContent.querySelector('.sgm-left').appendChild(otherView);

    // Right pane content: the read-only text through the SHARED mono
    // editor so tabs/newlines wear the same →/↵ glyph overlay as the left
    // editor (edit-pane.js).
    const versionPane = window.WriteSysEditPane.createMonoEditor({
      value: '',
      overlayHTML: window.WriteSysEditPane.tabMarkupHTML,
    });
    versionPane.textarea.readOnly = true;
    versionPane.textarea.spellcheck = false;
    versionPane.textarea.classList.add('suggestion-modal-original', 'sgm-version-text');
    w.rightContent.appendChild(versionPane.wrap);

    // The left content area wears its review verdict as a pale wash.
    const syncReviewShade = () => {
      const host = w.leftContent.querySelector('.sgm-left');
      const entry = leftEntry();
      const row = (!entry || entry.kind === 'me') ? mineRow() : entry.row;
      host.classList.toggle('rv-accepted', !!row && row.review_status === 'accepted');
      host.classList.toggle('rv-rejected', !!row && row.review_status === 'rejected');
    };
    const showLeft = (key) => {
      const entry = leftEntries().find(e => e.key === key);
      if (entry && entry.kind !== 'me') {
        otherView.textContent = entry.row.text;
        otherView.classList.toggle('stale', entry.kind === 'stale');
      }
      // Editable (yours) reads white; read-only views keep the tan.
      const fmtEl = w.leftContent.querySelector('.sgm-fmt-left');
      if (fmtEl) fmtEl.classList.toggle('sgm-fmt-ro', !!entry && entry.kind !== 'me');
      // Entry switches land back in the formatted view.
      if (leftCtl) leftCtl.exitMono();
      syncReviewShade();
    };

    const showVersion = (k) => {
      if (k == null) return; // collapsed — the pane is hidden, nothing to render
      versionPane.textarea.value = versions[k].text || '';
      versionPane.autoGrow(); // re-mirrors the →/↵ overlay for the new value
      // Both formatted views track the shown version: the right pane paints
      // it, the left pane diffs against it.
      if (rightCtl) rightCtl.sync();
      if (leftCtl) leftCtl.sync();
    };
    showVersion(0);

    document.body.appendChild(overlay);

    // MOBILE: the note margin is hidden, so the sentence's notes stack BELOW
    // the modal — and everything lives INSIDE the overlay as normal flowing
    // content (the overlay becomes a scrollable column, see the book.css
    // mobile block). No fixed-position math: real phones bring pinch zoom,
    // keyboards, and collapsing URL bars that make measured coordinates lie.
    // Desktop keeps the classic fixed-centered modal (modal stays a sibling).
    // The layout FOLLOWS the breakpoint while open: widening a phone-sized
    // window past it moves the modal out and drops the stack (the margin
    // shows the notes again); narrowing moves it back in (2026-10-18 — it
    // used to keep the phone layout, stack stranded top-left).
    const mobileMql = window.matchMedia(SUGGESTIONS_MOBILE_MEDIA);
    let notesStack = null;
    // The BOOK must not move while the phone modal is up (2026-11-23). The
    // overlay column rarely overflows, so a flick inside it chained straight
    // through to the page, and iOS scrolls the document to reveal a focused
    // textarea — then close() re-rendered around the edited sentence's NEW
    // (drifted) viewport offset, stranding the reader pages away from their
    // edit. Pin the body (the iOS-proof lock: fixed at -scrollY) while the
    // phone layout is up, and put the scroll back exactly where it was
    // BEFORE the re-render captures its anchor.
    let pageLock = null; // { x, y, top } while the body is pinned
    const lockPage = () => {
      if (pageLock) return;
      // `top`: the sentence's viewport offset as the page is pinned — the
      // one number the close restores ABSOLUTELY (2026-11-25). Relative
      // anchoring (measure, render, measure) trusted the scroll between
      // unlock and render, and a phone does not keep it: iOS puts back the
      // scroll it remembered when the keyboard opened — 0, under the pin —
      // on blur, before or after the render lands, and the book came back
      // at its top.
      const frag = document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`);
      pageLock = { x: window.scrollX, y: window.scrollY, top: frag ? frag.getBoundingClientRect().top : null };
      document.body.style.top = `${-pageLock.y}px`;
      document.body.style.left = `${-pageLock.x}px`;
      document.body.classList.add('sgm-page-locked');
    };
    const unlockPage = () => {
      if (!pageLock) return;
      const { x, y } = pageLock;
      pageLock = null;
      document.body.classList.remove('sgm-page-locked');
      document.body.style.top = '';
      document.body.style.left = '';
      window.scrollTo(x, y);
    };
    const placeForLayout = (mobile) => {
      if (mobile) {
        lockPage();
        overlay.appendChild(modal);
        if (!notesStack && window.WriteSysNotes && window.WriteSysNotes.buildMobileNoteStack) {
          notesStack = window.WriteSysNotes.buildMobileNoteStack(sentenceId, original);
          if (notesStack) {
            overlay.appendChild(notesStack);
            // scrollHeight is 0 on detached elements, so the build-time autosize
            // left long notes floored at min-height — re-run now that the stack
            // is in the DOM (same post-attach pass the desktop margin does).
            window.WriteSysNotes.refreshMobileNoteStack();
          }
        }
      } else {
        unlockPage();
        if (notesStack) { notesStack.remove(); notesStack = null; }
        document.body.appendChild(modal);
      }
    };
    placeForLayout(mobileMql.matches);
    const onLayoutChange = (e) => {
      placeForLayout(e.matches);
      // Notes edited in the stack: the margin re-renders from the same data.
      if (!e.matches && window.WriteSysNotes && window.WriteSysNotes.currentSentenceId === sentenceId) {
        window.WriteSysNotes.renderStickyNotes();
      }
    };
    mobileMql.addEventListener('change', onLayoutChange);

    // LEFT pane: the SHARED edit component (edit-pane.js) — the same
    // autosave-as-you-type, retry ladder, dirty tracking, tab overlay and
    // flush-or-refuse close that sketch widgets use.
    let staleAlerted = false;
    // Draft safety net: restore a fresh unsaved draft (failed saves / crash).
    const draftKey = `ms-draft-suggest-${sentenceId}`;
    const draft = window.WriteSysEditPane.readDraft(draftKey);
    const restored = !!(draft && draft.t !== openCurrent);
    const pane = window.WriteSysEditPane.createMonoEditor({
      value: restored ? draft.t : openCurrent,
      overlayHTML: window.WriteSysEditPane.tabMarkupHTML,
      onInput: () => saver.poke(),
    });
    pane.textarea.classList.add('suggestion-modal-textarea');
    const saver = window.WriteSysEditPane.createAutosaver({
      initialValue: openCurrent, // server truth — a restored draft counts as dirty
      draftKey,
      getValue: () => pane.textarea.value,
      save: async (newText) => {
        await this.putSuggestion(sentenceId, newText);
        // Server collapses "text == original" into a delete; mirror locally
        // (rows too — an edit resets review/stale server-side, v3).
        this.rows = this.rows.filter(r => !(r.sentence_id === sentenceId && r.user_id === this.viewer));
        if (newText !== original) {
          this.rows.push({ sentence_id: sentenceId, user_id: this.viewer, text: newText,
            review_status: null, stale: false, updated_at: new Date().toISOString(),
            base_text: original });
        }
        this.rebuildMaps();
        syncReviewShade();
        w.refresh();
      },
      statusEl: w.saveEl,
      onFatal: (e) => {
        if (e.status !== 409) return null;
        // 409 = stale migration (see the stale banner / poll in renderer.js):
        // reloading is the only way forward, but the user must get a chance to
        // copy their text out first.
        if (!staleAlerted) {
          staleAlerted = true;
          alert('The manuscript was updated underneath this edit. Copy your text somewhere safe, then reload the page.');
        }
        return 'manuscript updated — copy your text, then reload';
      },
    });
    w.leftContent.querySelector('.sgm-left').insertBefore(pane.wrap, otherView);
    textarea = pane.textarea;

    // ---- Formatted ↔ mono (2026-08-23): the panes open FORMATTED, like
    // the sketch widget's preview — click drops into monospace (left
    // editable, right read-only-but-selectable), blur returns. The left
    // pane's formatted view is the red/green word diff against WHATEVER
    // version the right pane currently shows (pane-widget.formattedMono —
    // the diff source is the other pane's text).
    const leftFmt = document.createElement('div');
    leftFmt.className = 'sgm-fmt sgm-fmt-left';
    leftFmt.title = 'Click to edit';
    w.leftContent.querySelector('.sgm-left').appendChild(leftFmt);
    const rightFmt = document.createElement('div');
    rightFmt.className = 'sgm-fmt sgm-fmt-right';
    rightFmt.title = 'Click for the raw source';
    w.rightContent.appendChild(rightFmt);

    const rightTextNow = () => {
      const k = w.rightKey == null ? 0 : w.rightKey;
      return (versions[k] && versions[k].text) || '';
    };
    const dmpInst = window.WriteSysRenderHTML ? window.WriteSysRenderHTML._dmp() : null;
    // glyphizeWS paints the mono overlay's →/↵ markers over the raw
    // whitespace of an (already-escaped) HTML string — the formatted views
    // keep the suggested edit's structure visible, matching the mono form.
    const glyphizeWS = (html) => html
      .replace(/\t/g, '<span class="sd-tab"><span class="sd-g">→</span>\t</span>')
      .replace(/\n/g, '<span class="sd-nl"><span class="sd-g">↵</span></span>\n');
    // fmtRaw paints text as it READS: inline commands wear their live
    // renders (renderCommandsHTML — a committed &marker its symbol) on top
    // of the →/↵ structure glyphs; the literal command is for the mono
    // view a click away.
    const fmtRaw = (host, text) => {
      const html = glyphizeWS(renderCommandsHTML(escapeHTML(text)));
      if (window.WriteSysScratchRender) window.WriteSysScratchRender.renderHTML(host, html);
      else host.textContent = text;
    };
    leftCtl = window.WriteSysPaneWidget.formattedMono({
      fmtEl: leftFmt,
      render: () => {
        const entry = leftEntry();
        const txt = (!entry || entry.kind === 'me') ? textarea.value : entry.row.text;
        const src = rightTextNow();
        if (txt === src) {
          fmtRaw(leftFmt, txt);
          return;
        }
        const html = renderCommandsHTML(renderDiffHTML(src, txt, dmpInst));
        // Same renderer as the plain view — one typography truth. (No
        // glyphize of the body: the diff pipeline renders structure via
        // its own ¶/§ markers — renderStructuralMarkers — the on-page diff
        // idiom.) One exception (2026-11-28): a LEADING marker both sides
        // share — the diff emits nothing for it because on the page the
        // surrounding <p> shows the break; a pane has no <p>, so paint it
        // the way the raw view and the right pane do (↵ →), or the left
        // pane loses its paragraph indent the moment the text differs
        // (e.g. an anchor added).
        const H = window.WriteSysRenderHTML;
        const leadTxt = H ? H.leadingMarker(txt) : '';
        const leadSrc = H ? H.leadingMarker(src) : '';
        const lead = (leadTxt && leadTxt === leadSrc) ? glyphizeWS(escapeHTML(leadTxt)) : '';
        if (window.WriteSysScratchRender) window.WriteSysScratchRender.renderHTML(leftFmt, lead + html);
        else leftFmt.innerHTML = lead + html;
      },
      showMono: () => {
        const entry = leftEntry();
        const own = !entry || entry.kind === 'me';
        pane.wrap.hidden = !own;
        otherView.hidden = own;
        // Sizes measured while hidden are garbage — re-grow now visible.
        if (own) pane.autoGrow();
      },
      hideMono: () => { pane.wrap.hidden = true; otherView.hidden = true; },
      // The caret lands where the formatted view was clicked.
      rawText: () => {
        const entry = leftEntry();
        return (!entry || entry.kind === 'me') ? textarea.value : '';
      },
      focusMono: (at) => {
        const entry = leftEntry();
        if (!entry || entry.kind === 'me') {
          textarea.focus();
          if (at != null) textarea.setSelectionRange(at, at);
        } else otherView.focus();
      },
    });
    rightCtl = window.WriteSysPaneWidget.formattedMono({
      fmtEl: rightFmt,
      render: () => fmtRaw(rightFmt, rightTextNow()),
      showMono: () => { versionPane.wrap.hidden = false; versionPane.autoGrow(); },
      hideMono: () => { versionPane.wrap.hidden = true; },
      rawText: () => versionPane.textarea.value,
      focusMono: (at) => {
        versionPane.textarea.focus();
        if (at != null) versionPane.textarea.setSelectionRange(at, at);
      },
    });
    syncReviewShade();
    otherView.tabIndex = -1; // focusable, so blur can return it to formatted
    textarea.addEventListener('blur', () => leftCtl.exitMono());
    otherView.addEventListener('blur', () => leftCtl.exitMono());
    versionPane.textarea.addEventListener('blur', () => rightCtl.exitMono());

    // Title + revert-button presence + rail 0↔letter re-derive on input.
    const titleEl = modal.querySelector('.sn-status');
    const updateTitle = () => {
      titleEl.textContent = ownChanged() ? 'Suggested edit' : 'Suggest edit';
    };
    const applyRevert = () => {
      redoText = textarea.value !== original ? textarea.value : null;
      textarea.value = original;
      pane.autoGrow();
      saver.poke();
      updateTitle();
      // Reverting ends the look-closer too: formatted view, focus released,
      // ←/→ live for the tour (same as a verdict).
      textarea.blur();
      if (leftCtl) leftCtl.exitMono();
      w.refresh();
    };
    textarea.addEventListener('input', () => { redoText = null; updateTitle(); w.refresh(); });
    updateTitle();
    // When YOU have nothing here, open on the thing to look at: another
    // user's edit if one exists, else the stale one — opening on your empty
    // pane made underlined sentences read as phantoms ("underlined, but no
    // suggested edit anywhere I can see").
    if (!mineRow() && !ownChanged()) {
      if (others.length) w.selectLeft('u:' + others[0].user_id);
      else if (stale.length) w.selectLeft('st:0');
    }
    // Opened from a footnote body (renderer setupSentenceHover): land the
    // caret just inside the k-th "&footnote{" of the text being edited —
    // the note IS this sentence, so the modal is the sentence's, only the
    // caret knows which note was clicked (FOOTNOTES_PLAN.md §5).
    if (opts.caret && textarea) {
      const tok = opts.caret.token || '&footnote{';
      let at = -1;
      for (let k = 0, from = 0; k <= (opts.caret.ordinal || 0); k++) {
        at = textarea.value.indexOf(tok, from);
        if (at < 0) break;
        from = at + tok.length;
      }
      if (at >= 0) {
        const p = at + tok.length;
        setTimeout(() => {
          try {
            // Mono (raw text) mode is entered by clicking the formatted pane.
            if (leftFmt && !(leftCtl && leftCtl.isMono && leftCtl.isMono())) leftFmt.click();
            textarea.focus();
            textarea.setSelectionRange(p, p);
          } catch (e) { /* pane hidden (someone else's edit shown) — no caret */ }
        }, 0);
      }
    }
    w.refresh();

    // Closing ALWAYS flushes first; a failing save keeps the modal open with
    // the retry/stale status showing — an accidental overlay click or Escape
    // can no longer lose anything.
    const close = async () => {
      if (!(await saver.flush())) return false;
      this._activeClose = null;
      document.removeEventListener('keydown', onDocKey);
      mobileMql.removeEventListener('change', onLayoutChange);
      saver.destroy();
      if (notesStack) {
        notesStack.remove();
        notesStack = null;
      }
      overlay.remove();
      modal.remove();
      // Phone: the sentence's viewport offset while the page was pinned —
      // the close puts it back there whatever the scroll does meanwhile.
      const pinnedTop = pageLock && typeof pageLock.top === 'number' ? pageLock.top : null;
      const R0 = window.WriteSysRenderer;
      const holdPinned = () => { if (pinnedTop !== null && R0 && R0.holdSentenceAt) R0.holdSentenceAt(sentenceId, pinnedTop); };
      // Before anything below measures the page: the book scrolls back to
      // where it was when the modal opened, so the re-render's anchor is the
      // sentence's real pre-edit position.
      unlockPage();

      // A re-login happened while this editor was open: the renderer deferred
      // its post-restore refresh to avoid racing our autosave (see
      // refreshAfterRelogin). Our own text is flushed now, so pull the
      // authoritative state — including anything written on another device —
      // before the local-rows re-render below, which would otherwise never
      // see it.
      const r0 = window.WriteSysRenderer;
      const deferredRefresh = !!(r0 && r0._refreshWhenEditorCloses);
      if (deferredRefresh) r0._refreshWhenEditorCloses = false;

      const finalText = (this.bySentenceId[sentenceId] !== undefined)
        ? this.bySentenceId[sentenceId] : original;
      if (finalText === openCurrent && !deferredRefresh) { holdPinned(); return true; } // no net change → no re-render

      // Stamp the URL so a manual hard-reload comes back to this sentence
      // instead of the top of the manuscript. replaceState — don't pollute
      // back/forward history.
      const url = new URL(window.location.href);
      url.searchParams.set('scroll_to', sentenceId);
      window.history.replaceState(null, '', url.toString());

      // Optimistic: patch the sentence inside the CURRENT pages so the edit
      // is visible the instant the modal closes; the full re-paginate below
      // (seconds on a long manuscript) then swaps in the authoritative
      // layout. Selection is applied here for the interim too — the full
      // render re-applies it on the fresh spans.
      if (window.WriteSysRenderer && window.WriteSysRenderer.patchSentenceInPlace) {
        if (window.WriteSysRenderer.patchSentenceInPlace(sentenceId)) {
          document.querySelectorAll(`.sentence[data-sentence-id="${CSS.escape(sentenceId)}"]`)
            .forEach((el) => el.classList.add('selected'));
        }
      }

      if (deferredRefresh) {
        // Refetch, then render: the local rows are missing whatever landed
        // while we sat expired.
        await r0.refreshAfterRelogin();
        holdPinned();
      } else if (window.WriteSysRenderer && window.WriteSysRenderer.renderManuscript) {
        await window.WriteSysRenderer.renderManuscript({
          anchorSentenceId: sentenceId,
          selectSentenceId: sentenceId,
          anchorViewportTop: pinnedTop === null ? undefined : pinnedTop,
        });
      }
      if (window.WriteSysPush) {
        window.WriteSysPush.refresh();
      }
      return true;
    };
    this._activeClose = close;
    // The backdrop closes — and so does the phone note stack's own empty
    // space (its grid cells with no card in them): the stack is a child of
    // the overlay, so a tap there hit the stack, not the backdrop, and the
    // whole row swallowed the exit (2026-11-25).
    overlay.addEventListener('click', (e) => { if (e.target === overlay || (notesStack && e.target === notesStack)) close(); });
    // Escape closes from ANYWHERE while the modal is open — the formatted
    // default means focus often never enters the modal, so a modal-scoped
    // keydown would go deaf. Removed on close.
    const onDocKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      // ←/→ flip through the suggested edits — only while NOT typing or
      // selecting in a pane (any focused field keeps its own arrows).
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const t = document.activeElement;
        const editing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);
        if (!editing) {
          e.preventDefault();
          this._navModal(sentenceId, e.key === 'ArrowLeft' ? -1 : 1);
        }
      }
    };
    document.addEventListener('keydown', onDocKey);
    // Variation-editor keys: Tab inserts a literal \t (a "\n\t" paragraph break
    // is typeable); Shift-Tab still escapes the field.
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        pane.insertAtCaret('\t');
      }
    });

    // No autofocus: the pane opens FORMATTED (click to edit) — focusing the
    // hidden editor would fight that, and on phones it pops the keyboard.
    pane.autoGrow();
    if (restored) {
      modal.querySelector('.sn-save').textContent = 'restored unsaved draft';
      saver.poke();
    }
  },

  // Read-only viewer for a suggested-edit HISTORY event (the settings
  // page's audit table): the manuscript modal's shell (pane-widget), mono
  // editors (edit-pane) and word-diff pipeline (renderDiffHTML), fed from
  // the event's snapshots — no editing, autosave, review, or nav.
  openHistoryDialog(ev) {
    if (document.getElementById('suggestion-modal')) return;
    const overlay = document.createElement('div');
    overlay.id = 'suggestion-modal-overlay';
    const modal = document.createElement('div');
    modal.id = 'suggestion-modal';
    const color = ev.status === 'accepted' ? '#2e7d32'
      : ev.status === 'rejected' ? '#b03030' : '#c77d00'; // 'unaccepted' by a migration
    const committed = ev.committed_text || '';
    const suggested = ev.suggested_text || '';
    let leftCtl = null, rightCtl = null;

    const w = window.WriteSysPaneWidget.create({
      className: 'sgm-widget',
      headerHTML: '<span class="sn-status">Suggested edit</span>',
      left: {
        rail: () => [{ key: 'sug', label: (ev.owner_id[0] || '?').toUpperCase(),
          title: `${ev.owner_id}'s suggestion`, color }],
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
    if (ev.status === 'accepted' || ev.status === 'rejected') {
      leftHost.classList.add(ev.status === 'accepted' ? 'rv-accepted' : 'rv-rejected');
    }

    const mkMono = (value) => {
      const p = window.WriteSysEditPane.createMonoEditor({
        value, overlayHTML: window.WriteSysEditPane.tabMarkupHTML });
      p.textarea.readOnly = true;
      p.textarea.spellcheck = false;
      return p;
    };
    const leftPane = mkMono(suggested);
    leftPane.textarea.classList.add('suggestion-modal-textarea');
    leftHost.appendChild(leftPane.wrap);
    const rightPane = mkMono(committed);
    rightPane.textarea.classList.add('suggestion-modal-original', 'sgm-version-text');
    w.rightContent.appendChild(rightPane.wrap);

    const leftFmt = document.createElement('div');
    leftFmt.className = 'sgm-fmt sgm-fmt-left sgm-fmt-ro';
    leftFmt.title = 'Click for the raw source';
    leftHost.appendChild(leftFmt);
    const rightFmt = document.createElement('div');
    rightFmt.className = 'sgm-fmt sgm-fmt-right';
    rightFmt.title = 'Click for the raw source';
    w.rightContent.appendChild(rightFmt);

    const dmp = (typeof diff_match_patch !== 'undefined') ? new diff_match_patch() : null;
    const paint = (host, html) => {
      if (window.WriteSysScratchRender) window.WriteSysScratchRender.renderHTML(host, html);
      else host.innerHTML = html;
    };
    leftCtl = window.WriteSysPaneWidget.formattedMono({
      fmtEl: leftFmt,
      render: () => paint(leftFmt, renderCommandsHTML(suggested === committed
        ? escapeHTML(suggested)
        : renderDiffHTML(committed, suggested, dmp))),
      showMono: () => { leftPane.wrap.hidden = false; leftPane.autoGrow(); },
      hideMono: () => { leftPane.wrap.hidden = true; },
      focusMono: () => leftPane.textarea.focus(),
    });
    rightCtl = window.WriteSysPaneWidget.formattedMono({
      fmtEl: rightFmt,
      render: () => paint(rightFmt, renderCommandsHTML(escapeHTML(committed))),
      showMono: () => { rightPane.wrap.hidden = false; rightPane.autoGrow(); },
      hideMono: () => { rightPane.wrap.hidden = true; },
      focusMono: () => rightPane.textarea.focus(),
    });
    leftPane.textarea.addEventListener('blur', () => leftCtl.exitMono());
    rightPane.textarea.addEventListener('blur', () => rightCtl.exitMono());

    document.body.appendChild(overlay);
    document.body.appendChild(modal);
    const close = () => {
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      modal.remove();
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    w.refresh();
  },
};

// On a fresh page load, restore WHERE YOU WERE: ?scroll_to= (the post-edit
// stamp, old links), else #at= (every sentence click stamps it — renderer
// rememberPosition, 2026-11-25), else this manuscript's remembered spot in
// localStorage (the tabbed shell reloads the panel from its own URL). A
// #note-sentence= deep link owns the scroll instead (pagedjs-config.js).
// The renderer fires renderManuscript() during init; we need to wait until
// .sentence elements exist before trying to scroll. Poll briefly because
// Paged.js doesn't expose a "render done" event we can hook.
//
// After a migration the URL's id may belong to the OLD version (the Reload
// banner stamps the sentence you were on): once the book has loaded and
// the id isn't in it, ask the server for its counterpart in the current
// version and scroll there instead.
// → { id, select }: ?scroll_to= (a post-edit reload) also SELECTS the
// sentence so the change is easy to spot; a remembered spot (#at= / the
// memory) only scrolls there and flashes it — selecting would make the
// reader's next click on it a re-click that opens the editor, with the
// notes margin never shown.
function rememberedSentenceFromURL() {
  const q = new URLSearchParams(window.location.search);
  const hash = window.location.hash || '';
  const at = hash.match(/[#&]at=([^&]+)/);
  if (q.get('scroll_to')) return { id: q.get('scroll_to'), select: true };
  if (at) return { id: decodeURIComponent(at[1]), select: false };
  if (/[#&]note-sentence=/.test(hash)) return null;
  try { const id = localStorage.getItem('ms_at:' + q.get('manuscript_id')); return id ? { id, select: false } : null; } catch (e) { return null; }
}
function restoreScrollFromURL(explicit) {
  const want = explicit ? { id: explicit, select: false } : rememberedSentenceFromURL();
  if (!want) return;
  let target = want.id;
  let escaped = CSS.escape(target);
  let forwarding = false;
  const start = Date.now();
  const tick = () => {
    const R = window.WriteSysRenderer;
    if (!forwarding && R && R.sentenceMap && Object.keys(R.sentenceMap).length && !(target in R.sentenceMap)) {
      forwarding = true;
      WriteSysHttp.get(`api/sentences/${encodeURIComponent(target)}/current`)
        .catch(() => null)
        .then((d) => {
          if (!d || !d.sentence_id) return;
          target = d.sentence_id;
          escaped = CSS.escape(target);
          const url = new URL(window.location.href);
          url.searchParams.set('scroll_to', target);
          window.history.replaceState(null, '', url.toString());
        })
        .catch(() => {});
    }
    const el = document.querySelector(`.sentence[data-sentence-id="${escaped}"]`);
    if (el) {
      el.scrollIntoView({ behavior: 'auto', block: 'center' });
      if (want.select) {
        // Also mark it selected so the user instantly sees what changed.
        document.querySelectorAll(`.sentence[data-sentence-id="${escaped}"]`).forEach(s => s.classList.add('selected'));
        if (window.WriteSysRenderer) window.WriteSysRenderer.currentSelectedSentenceId = target;
      } else {
        // Where you were: a flash says "here", the click semantics stay.
        el.classList.add('flash-highlight');
        setTimeout(() => el.classList.remove('flash-highlight'), 1200);
      }
      return;
    }
    if (Date.now() - start < 10000) setTimeout(tick, 100);
  };
  tick();
}

document.addEventListener('DOMContentLoaded', () => restoreScrollFromURL());
// The shell forwards a #at= into a LIVE panel (a home.html#tab=m1&at=<id>
// link): follow it like a fresh load would.
if (typeof window.addEventListener === 'function') { // unit tests stub window
  window.addEventListener('hashchange', () => {
    const m = (window.location.hash || '').match(/[#&]at=([^&]+)/);
    if (m) restoreScrollFromURL(decodeURIComponent(m[1]));
  });
}

window.WriteSysSuggestions = WriteSysSuggestions;
