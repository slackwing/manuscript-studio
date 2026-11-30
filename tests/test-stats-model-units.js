// The statistics pane's numbers (web/js/stats.js model()), in Node: the
// series, the average and recent pace, the goal's crossing points, and the
// "as it stood" look-backs — everything the graphs and the readout draw
// from. Until now only the browser tests reached them.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const ctx = { window: {}, document: { addEventListener() {} }, console, Date, Math };
ctx.window.window = ctx.window;
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'js', 'stats.js'), 'utf-8'), ctx, { filename: 'stats.js' });
const S = ctx.window.WriteSysStats;

let failed = false;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) failed = true;
};
const DAY = 86400000;
const T = (iso) => Date.parse(iso + 'T00:00:00Z');
const model = (data, today) => {
  S.data = data;
  S.todayT = () => T(today);
  return S.model();
};
const round = (x) => (x == null ? x : Math.round(x * 100) / 100);

check('no data, no model', model(null, '2026-11-30'), null);

const rows = [
  { day: '2026-11-30', words_effective: 1300, words_sketches: 200, rate_average: 10, rate_past_30d: 20 },
  { day: '2026-01-01', words_effective: 100, words_sketches: 0 },
  { day: '2026-11-15', words_effective: 1000, words_sketches: 100, rate_average: 9, rate_past_30d: 18 },
];
const m = model({ rows, birthday: '2026-01-01', word_goal: 10000, new_accepted: 42 }, '2026-11-30');
check('rows sorted by day; total = the book plus its sketches', m.rows.map((r) => r.total), [100, 1100, 1500]);
check('current = the latest total', m.current, 1500);
check('average pace = words since the birthday per day', round(m.avgRate), round(1500 / 333));
check('recent pace = the slope across the last 30 days\' rows', round(m.trendRate), round((1500 - 1100) / 15));
check('needed pace = what is left over a year', round(m.needRate), round(8500 / 365));
check('the goal is crossed where each pace says', [m.avgCrossT, m.trendCrossT].map((t) => new Date(t).toISOString().slice(0, 10)),
  [new Date(T('2026-11-30') + (8500 / (1500 / 333)) * DAY).toISOString().slice(0, 10),
    new Date(T('2026-11-30') + (8500 / (400 / 15)) * DAY).toISOString().slice(0, 10)]);
check('the rate series: only days the cron froze rates for', m.ratePts.map((r) => r.t), [T('2026-11-15'), T('2026-11-30')]);
check('as it stood: a day, a week, 30 days, a year back (null before the history)', m.ago, { y1: null, d30: 100, w1: 1100, d1: 1100 });
check('words added by accepted edits ride along', m.newAccepted, 42);

const lone = model({ rows: [{ day: '2026-10-15', words_effective: 300, words_sketches: 0 }, { day: '2026-11-30', words_effective: 600, words_sketches: 0 }], birthday: '2026-10-01' }, '2026-11-30');
check('one row in the 30-day window: recent pace falls back to the average', round(lone.trendRate), round(lone.avgRate));
check('no goal set: 40,000', lone.goal, 40000);

const reached = model({ rows: [{ day: '2026-11-30', words_effective: 50000, words_sketches: 0 }], birthday: '2026-01-01', word_goal: 40000 }, '2026-11-30');
check('past the goal: nothing more needed, no crossing ahead', [reached.needRate, reached.avgCrossT, reached.trendCrossT], [0, null, null]);
check('no birthday: no paces at all', model({ rows }, '2026-11-30').avgRate, undefined);

console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
process.exit(failed ? 1 : 0);
