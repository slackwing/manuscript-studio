// The fragment renderer (web/js/render-html.js) in Node — no browser, no
// server: it and the pure modules it reads load into a vm with a stubbed
// window, and every case of the golden corpus (fixtures/render-cases.js)
// must render exactly what the real page rendered (fixtures/
// render-golden.json, which test-render-golden.js checks in the page).
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const cases = require('./fixtures/render-cases');
const golden = require('./fixtures/render-golden.json');

const web = path.join(__dirname, '..', 'web');
// icons.js fills [data-icon] markup at load: an empty document is enough.
const document = { querySelectorAll: () => [], readyState: 'complete', addEventListener() {} };
const ctx = { window: {}, document, console };
ctx.window.window = ctx.window;
vm.createContext(ctx);
for (const f of ['js/text-markers.js', 'js/icons.js', 'js/command.js', 'js/canonicalize.js',
  'js/placeholder.js', 'js/marker-symbols.js', 'js/vendor/diff-match-patch.js',
  // the word-diff engine (renderDiffHTML) still lives in suggestions.js
  'js/suggestions.js', 'js/render-html.js']) {
  vm.runInContext(fs.readFileSync(path.join(web, f), 'utf-8'), ctx, { filename: f });
}
// Classic scripts publish through window.X; the bare globals they declare
// (escapeHTML, diff_match_patch, …) live on the context itself.
const W = ctx.window;
const H = W.WriteSysRenderHTML;

let failed = 0;
for (const c of cases) {
  const gates = c.gates || { markers: false, glyphs: false };
  W.WriteSysSuggestions = {
    renderBySentenceId: c.sug || {}, renderRowBySentence: c.rows || {},
    staleBySentence: c.stale || {}, viewer: c.viewer || '',
  };
  W.WriteSysActions = {
    currentManuscriptId: () => 1,
    has: (_mid, action) => (action === 'see-markers' ? gates.markers : action === 'manage-suggestions' ? gates.glyphs : false),
  };
  W.WriteSysMarkerSymbols.display = !!gates.markers;
  W.WriteSysMarkerSymbols.map = c.markerMap || {};
  W.WriteSysOutline = { slugMap: c.slugMap || {} };
  let got;
  try { got = H.renderSentencesToHTML(c.sentences); } catch (e) { got = 'THREW ' + e.stack; }
  const ok = got === golden[c.name];
  console.log(`${ok ? '✓' : '✗'} ${c.name}`);
  if (!ok) { failed++; console.log(`   want: ${golden[c.name]}\n   got:  ${got}`); }
}
console.log(failed ? `\n❌ ${failed} of ${cases.length} failed` : `\n✅ Test passed (${cases.length} cases)`);
process.exit(failed ? 1 : 0);
