// WriteSysHttp (auth.js) — the one transport — against a fake fetch: the
// CSRF header on writes only, JSON in and out, null for an empty body, and
// ApiError {status, body} carrying the server's text. No browser.
const fs = require('fs');
const vm = require('vm');
const path = require('path');

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail !== '' ? ` (${detail})` : ''}`);
  if (!ok) failed++;
};

const calls = [];
let next = null; // { status, body, type }
const fakeFetch = async (url, init) => {
  calls.push({ url, init });
  const { status = 200, body = '', type = 'application/json' } = next || {};
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? type : null) },
    text: async () => body,
  };
};
const store = { csrf_token: 'tok-1' };
const ctx = {
  window: {},
  fetch: fakeFetch,
  localStorage: { getItem: (k) => store[k] || null },
  sessionStorage: { getItem: () => null },
  FormData: class FormData {},
  Blob: class Blob {},
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'web', 'js', 'auth.js'), 'utf-8'), ctx);
const H = ctx.window.WriteSysHttp;

(async () => {
  next = { body: '{"a":1}' };
  const got = await H.get('api/x');
  check('GET resolves to the parsed body', got && got.a === 1);
  check('GET sends no CSRF header and no body', !calls[0].init.headers['X-CSRF-Token'] && calls[0].init.body === undefined);
  check('…with same-origin credentials', calls[0].init.credentials === 'same-origin');

  next = { status: 204, body: '' };
  const none = await H.put('api/y', { b: 2 });
  const put = calls[1].init;
  check('PUT sends the CSRF token', put.headers['X-CSRF-Token'] === 'tok-1');
  check('…and a JSON body', put.headers['Content-Type'] === 'application/json' && put.body === '{"b":2}');
  check('an empty response resolves to null', none === null);

  next = { body: 'plain', type: 'text/plain' };
  check('a non-JSON body resolves to its text', (await H.post('api/z')) === 'plain');
  check('a POST without a body sends none', calls[2].init.body === undefined && !calls[2].init.headers['Content-Type']);

  const fd = new ctx.FormData();
  next = { body: '{}' };
  await H.post('api/upload', fd);
  check('FormData goes as is, without a JSON content type', calls[3].init.body === fd && !calls[3].init.headers['Content-Type']);

  await H.del('api/d', undefined, { keepalive: true });
  check('DELETE carries the token; keepalive passes through', calls[4].init.method === 'DELETE' && calls[4].init.headers['X-CSRF-Token'] === 'tok-1' && calls[4].init.keepalive === true);

  next = { status: 409, body: '  changed \n' };
  try {
    await H.put('api/c', {});
    check('a 409 rejects', false);
  } catch (e) {
    check('a non-OK response rejects with an ApiError', e instanceof H.ApiError && e.name === 'ApiError');
    check('…carrying its status and the trimmed server text', e.status === 409 && e.body === 'changed' && e.message === 'changed');
  }
  next = { status: 409, body: '{"error":"changed","hint":"reload"}' };
  try { await H.put('api/j', {}); } catch (e) {
    check('a JSON error body is parsed into .data', e.data && e.data.hint === 'reload');
    check('…and its "error" is the message', e.message === 'changed');
  }
  next = { status: 500, body: '' };
  try { await H.get('api/e'); } catch (e) {
    check('no server text → "HTTP <status>"', e.message === 'HTTP 500' && e.status === 500);
  }

  console.log(failed ? `\n❌ ${failed} failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})();
