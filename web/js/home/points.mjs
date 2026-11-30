// The points grid (default view): its settings and mount (vendor/tuft grid-of-squares).
// Methods of window.WriteSysHome (home.mjs assembles them; `this` is that object).
export const points = {
  // ---- Points grid: tuft's grid-of-squares (vendored, web/vendor/tuft/) ----
  //
  // One COLUMN per day, one square = 1 point, stacked bottom-up; today sits
  // ~80% of the way across with the future to its right; as many columns
  // as fit the content width (the card grids' edges). The settings
  // reproduce the hand-rolled grid this replaced (2026-11-12):
  //   - two square types at EQUAL rank. A day's GREEN points (scored on a
  //     task on its owner's daily-tasks board — point_event.from_daily,
  //     049) are added first, so they stack first; GOLD (every other
  //     point) sits above them.
  //   - skim bulldozing: a day shows at most its column height, and the
  //     squares on top roll into the next day's column — cascading as far
  //     as needed, even into days that haven't happened yet
  //     (17, 6, 13 → 14, 9, 13). Equal ranks are what keep a carried-in
  //     square ON TOP of a day's own squares (ranked types would sink a
  //     carried green under the next day's gold); a carried square keeps
  //     its color. The component simulates the days before the window, so
  //     a monster day long ago still spills into view — hence the API's
  //     FULL history.
  //   - column height 14, and 21 from 2026-11-12 on (heightChanges: the
  //     columns share a baseline, so the grid grows from the bottom).
  //   - `today` is the server's tz-resolved date (the API's), never the
  //     browser's; each column's tooltip reads "Nov 12 — daily 3 · other 2".
  POINTS_GRID: {
    schema: [
      { type: 'daily', color: 'green', bulldoze: true },
      { type: 'other', color: 'yellow', bulldoze: true },
    ],
    height: 14,
    heightChanges: [{ from: '2026-11-12', height: 21 }],
    bulldozeMode: 'skim',
    lookahead: 0.2,
    cellSize: 10,
    gap: 2,
    minColumns: 10,
    todayMarker: true,
    legend: false,
    tooltip: 'counts',
  },

  pointsGridSettings(today) {
    return Object.assign({}, this.POINTS_GRID, { today });
  },

  renderPointsGrid() {
    if (this._pointsGrid) { this._pointsGrid.destroy(); this._pointsGrid = null; }
    const host = document.getElementById('points-grid');
    const GOS = window.Tuft && window.Tuft.GridOfSquares;
    if (!host || !this.points || !GOS) return;
    const grid = GOS.mount(host, this.pointsGridSettings(this.points.today));
    (this.points.days || []).forEach((d) => {
      const daily = Math.min(d.daily || 0, d.points);
      if (daily > 0) grid.add(d.date, 'daily', daily);
      if (d.points - daily > 0) grid.add(d.date, 'other', d.points - daily);
    });
    grid.render();
    this._pointsGrid = grid;
  },

  // A note was scored on this page: fetch the history again and redraw.
  // One request at a time; a score during it fetches once more after.
  async refreshPoints() {
    if (this._pointsBusy) { this._pointsAgain = true; return; }
    this._pointsBusy = true;
    try {
      do {
        this._pointsAgain = false;
        this.points = await WriteSysHttp.get('api/points-daily');
        this.renderPointsGrid();
      } while (this._pointsAgain);
    } catch (e) {
      console.warn('points grid: refresh failed:', e && e.message ? e.message : e);
    } finally {
      this._pointsBusy = false;
    }
  },
};
