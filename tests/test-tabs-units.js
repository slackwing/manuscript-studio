// The shell's link table (web/js/tabs/classify.mjs) — pure, so tested in
// Node: every same-origin target the shell hosts becomes a tab move; the
// rest is the browser's.
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const { classify } = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'js', 'tabs', 'classify.mjs')).href);
  const here = { href: 'https://x.test/manuscripts/home.html', origin: 'https://x.test' };
  const c = (href, at) => classify(href, at ? { href: at, origin: here.origin } : here);
  let failed = false;
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    console.log(`${ok ? '✅' : '❌'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
    if (!ok) failed = true;
  };
  const tab = (r) => r && { kind: r.kind, type: r.type, id: r.id, hash: r.hash };
  check('a manuscript, with its hash', tab(c('./?manuscript_id=5#note-sentence=a')), { kind: 'tab', type: 'manuscript', id: 5, hash: '#note-sentence=a' });
  check('index.html is the book page too', tab(c('index.html?manuscript_id=7')), { kind: 'tab', type: 'manuscript', id: 7, hash: '' });
  check('a pad', tab(c('pad.html?scratchpad_id=9')), { kind: 'tab', type: 'scratchpad', id: 9, hash: '' });
  check('a board is its own tab', tab(c('home.html?view=board&board_id=3')), { kind: 'tab', type: 'board', id: 3, hash: '' });
  check('settings and the cheatsheet are singleton tabs', [c('settings.html'), c('cheatsheet.html')].map((r) => [r.type, r.id, r.name]),
    [['settings', 1, 'Settings'], ['cheatsheet', 1, 'Syntax']]);
  check('home, any view, is the Home tab', [c('home.html').kind, c('home.html?view=notes').kind, c('home.html#tab=m1').kind], ['home', 'home', 'home']);
  check('relative to the page it is on', tab(c('../manuscripts/pad.html?scratchpad_id=2', 'https://x.test/manuscripts/settings.html')),
    { kind: 'tab', type: 'scratchpad', id: 2, hash: '' });
  check('not ours: another origin, another page, a missing id, a bad URL',
    [c('https://example.com/'), c('login.html'), c('pad.html'), c('./?manuscript_id=0'), c('http://[bad')], [null, null, null, null, null]);
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
