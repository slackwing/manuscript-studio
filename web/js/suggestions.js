/**
 * Suggested-edits feature.
 *
 * Suggestions are keyed by original sentence_id so they never drift even if
 * an edit adds or removes sentence boundaries. Rendering is the FRAGMENT
 * MODEL (SUGGESTION_RENDER_PLAN.md): renderer.js renderSentencesToHTML
 * builds each sentence from its EFFECTIVE text (the suggestion if one
 * exists, else committed), segmented into command/prose fragments; a
 * lone-prose edit is word-diffed against the committed prose via
 * renderDiffHTML (suggestion-diff.js, called from the renderer). The diff
 * runs on RAW straight-quote text; smartquotes runs on the assembled HTML
 * afterwards (CLAUDE.md N9 — don't reorder).
 *
 * This file is the STORE: the rows, their derived maps and counts, and the
 * writes. The editor and the history dialog are suggestion-modal.js;
 * where-you-were restore is position-restore.js.
 *
 * Loaded in parallel with the manuscript; endpoint failure is non-fatal.
 */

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

  // PUSHABLE sentences ('all' | 'own') — an accepted, fresh edit on a
  // fully-reviewed sentence (SUGGESTION_REVIEW_RULES.md), one per sentence.
  // The push button's live count: the server's push gate (Go
  // suggestion.PushSet), held to it by a shared corpus
  // (tests/fixtures/push-set-cases.json).
  // A sentence's text with its pending suggestion applied (reader review
  // F9: this was recomputed inline at each use). whose: 'winner' — what the
  // book shows (accepted, else People order) — or 'own', the viewer's. An
  // EMPTY suggestion is a deletion proposal: it comes back as '' and
  // isDeletion() says so; what a deletion means is the caller's (the book
  // strikes it, copy drops it, a note's default keeps the committed words).
  effectiveText(sentenceId, committed, whose = 'winner') {
    const map = whose === 'own' ? this.bySentenceId : this.renderBySentenceId;
    const s = map[sentenceId];
    return s !== undefined ? s : (committed || '');
  },
  isDeletion(sentenceId, whose = 'winner') {
    const map = whose === 'own' ? this.bySentenceId : this.renderBySentenceId;
    const s = map[sentenceId];
    return s !== undefined && String(s).trim() === '';
  },

  acceptedCount(scope) {
    const pending = this._pendingSentences();
    return new Set(this.rows.filter(s => !s.stale && s.review_status === 'accepted'
      && !pending.has(s.sentence_id)
      && (scope !== 'own' || s.user_id === this.viewer)).map(s => s.sentence_id)).size;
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

  // putSuggestion PUTs a sentence's suggestion text — the ONE write path,
  // shared by the modal autosaver and range-delete.js. Rejects with an
  // ApiError (.status; 409 = stale migration). Callers own any local
  // bySentenceId mirroring and/or refetching.
  async putSuggestion(sentenceId, text) {
    await WriteSysHttp.put(`${this.apiBaseUrl}/sentences/${encodeURIComponent(sentenceId)}/suggestion`, { text });
  },

  // recordOwnSuggestion mirrors a saved own edit locally: the server
  // collapses "text == committed" into a delete, and an edit resets review
  // and staleness (v3).
  recordOwnSuggestion(sentenceId, text, committed) {
    this.rows = this.rows.filter(r => !(r.sentence_id === sentenceId && r.user_id === this.viewer));
    if (text !== committed) {
      this.rows.push({ sentence_id: sentenceId, user_id: this.viewer, text,
        review_status: null, stale: false, updated_at: new Date().toISOString(),
        base_text: committed });
    }
    this.rebuildMaps();
  },

  // review sets row's verdict (null clears it). → false when the server
  // refuses because another edit on the sentence is already accepted (409);
  // other failures reject. Accepting FRESHENS a stale row (the server does
  // the same): it becomes a live edit of the sentence as it now reads, its
  // basis the current text.
  async review(sentenceId, row, status, committed) {
    try {
      await WriteSysHttp.post(`${this.apiBaseUrl}/sentences/${encodeURIComponent(sentenceId)}/suggestion/review`,
        { username: row.user_id, status });
    } catch (e) {
      if (e.status === 409) return false;
      throw e;
    }
    row.review_status = status;
    if (status === 'accepted') {
      row.stale = false;
      row.base_text = committed;
    }
    this.rebuildMaps();
    if (window.WriteSysStats) window.WriteSysStats.refreshSoon(); // NEW ACCEPTED
    if (window.WriteSysPush) window.WriteSysPush.refresh();
    return true;
  },

  // The editor (suggestion-modal.js). opts: { viaNav } on a tour (✓ keeps it
  // open), { caret: { token, ordinal } } from a footnote body.
  openModal(sentenceId, opts) {
    window.WriteSysSuggestionModal.open(this, sentenceId, opts);
  },
};

window.WriteSysSuggestions = WriteSysSuggestions;
