// note-events.mjs: what happened to a note, for every surface showing it
// (notes review F11). Subscribers hear every event in order; one that
// throws does not stop the rest; an unsubscribed one hears nothing more.
const path = require('path');
const { pathToFileURL } = require('url');

(async () => {
  const { subscribe, publish } = await import(pathToFileURL(path.join(__dirname, '..', 'web', 'notes', 'note-events.mjs')).href);
  let failed = false;
  const check = (name, ok, detail = '') => { console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`); if (!ok) failed = true; };
  const warn = console.warn; console.warn = () => {};

  const a = [], b = [];
  const offA = subscribe((ev) => a.push(ev.type));
  subscribe(() => { throw new Error('a broken surface'); });
  const offB = subscribe((ev) => b.push(`${ev.type}:${ev.id}`));
  const origin = { note_id: 7 };
  publish({ type: 'changed', id: 7, fields: { body: 'x' }, origin });
  publish({ type: 'scored', id: 7, points: 3, origin });
  check('every subscriber hears every event, in order', a.join(',') === 'changed,scored' && b.join(',') === 'changed:7,scored:7', `${a} | ${b}`);
  offA();
  publish({ type: 'gone', id: 7, how: 'completed', origin });
  check('an unsubscribed surface hears nothing more', a.length === 2);
  check('the others still hear (a throwing subscriber does not stop them)', b[2] === 'gone:7', b.join(','));
  offB();
  console.warn = warn;
  console.log(failed ? '\n❌ Test failed' : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
