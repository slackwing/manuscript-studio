/**
 * Landing page (HOME_PLAN.md): recent manuscript + scratchpad cards, with
 * "See all" views of everything (?view=manuscripts|scratchpads). Clicking a
 * manuscript opens it; clicking a scratchpad opens THE modal. Data comes
 * from /api/home (same payload the global search uses).
 *
 * window.WriteSysHome, assembled from home/ — cards, points, notes, board,
 * views; this file holds its state, start-up and loading.
 */
import { cards } from './home/cards.mjs';
import { points } from './home/points.mjs';
import { notes } from './home/notes.mjs';
import { board } from './home/board.mjs';
import { views } from './home/views.mjs';

const core = {
  RECENT: 8,

  data: null,

  async init() {
    if (this._inited) return;
    this._inited = true;
    // Re-render cards whenever the modal closes (titles/sketches change).
    window.addEventListener('scratchpad-modal-closed', () => this.reload());
    // Manuscript created/settings-saved → refresh cards.
    window.addEventListener('manuscript-modal-saved', () => this.reload());
    // (The points grid refits itself on resize — grid-of-squares' mount
    // watches its host.)
    window.addEventListener('popstate', () => { this._noteDeepLinked = false; this.reload(); });
    // After an in-place re-login (session-guard), the page's data fetches
    // had 401'd — reload them, else the landing page stays broken until a
    // manual refresh.
    document.addEventListener('ms:session-restored', () => this.reload());
    // The note modal edits notes in place; the cards behind it follow — once
    // its last writes have answered, or the reload's GET overtakes them.
    document.addEventListener('note-modal-closed', async () => {
      const W = window.WriteSysNoteWidget;
      if (W && W.settled) await W.settled();
      this.reload();
    });
    await this.reload();
  },

  async reload() {
    try {
      this.data = await WriteSysHttp.get('api/home');
      // A board (BOARDS_PLAN.md): its own payload — board, rules, notes.
      if (this.view() === 'board') {
        const bid = new URLSearchParams(window.location.search).get('board_id') || '';
        this.board = await WriteSysHttp.get('api/boards/' + encodeURIComponent(bid));
      }
      // The daily-tasks view has its own payload (date-seeded task pick).
      if (this.view() === 'daily') {
        const mid = new URLSearchParams(window.location.search).get('manuscript_id') || '';
        this.daily = await WriteSysHttp.get('api/daily-tasks?manuscript_id=' + encodeURIComponent(mid));
      }
      // Points grid (default view only): the FULL per-day history — the
      // bulldozer cascade needs every day since the first point. v3: the
      // points surfaces belong to the POINTER role (award-points).
      if (this.view() === 'home'
          && window.WriteSysActions && window.WriteSysActions.hasAnywhere('award-points')) {
        try { this.points = await WriteSysHttp.get('api/points-daily'); }
        catch (e) { this.points = null; } // grid is an enhancement, not a gate
      } else {
        this.points = null;
      }
    } catch (e) {
      document.getElementById('home-root').innerHTML =
        `<div class="home-empty">Failed to load: ${this.esc(e.message)}</div>`;
      return;
    }
    this.render();
  },

  view() {
    return new URLSearchParams(window.location.search).get('view') || 'home';
  },
};

const WriteSysHome = Object.assign(core, cards, points, notes, board, views);
window.WriteSysHome = WriteSysHome;
// The page's auth bootstrap (an inline module) may finish before or after
// this runs — whoever comes second triggers init (idempotent).
if (window.currentSession) {
  WriteSysHome.init();
} else {
  const t = setInterval(() => {
    if (window.currentSession) { clearInterval(t); WriteSysHome.init(); }
  }, 50);
}
