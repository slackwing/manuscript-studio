// URLs are relative so the server's <base href> controls the path prefix.

// Returns the session JSON, or redirects to login and returns null if unauthenticated.
async function checkAuth() {
  try {
    return await WriteSysHttp.get('api/session');
  } catch (error) {
    if (!(error instanceof ApiError)) console.error('Auth check failed:', error);
    window.location.href = 'login.html';
    return null;
  }
}

// The page's session — started ONCE by the page's boot (its inline module
// calls startSession) and awaited by everything that needs it (whenSession),
// instead of each page copying the boot and three scripts polling
// window.currentSession (shell review F11).
let resolveSession;
const sessionReady = new Promise((resolve) => { resolveSession = resolve; });
async function startSession() {
  const session = await checkAuth();
  if (!session) return null; // checkAuth is sending the browser to login
  window.currentSession = session;
  if (session.csrf_token) sessionStorage.setItem('csrf_token', session.csrf_token);
  resolveSession(session);
  return session;
}
function whenSession() {
  return sessionReady;
}

async function logout() {
  try {
    // Every mutating session route requires the CSRF header (server
    // middleware), logout included — a forged logout is a nuisance, and one
    // rule for all routes is the point.
    await WriteSysHttp.post('api/logout');
  } catch (error) {
    console.error('Logout failed:', error);
  } finally {
    window.location.href = 'login.html';
  }
}

async function getSession() {
  try {
    return await WriteSysHttp.get('api/session');
  } catch (error) {
    if (!(error instanceof ApiError)) console.error('Failed to get session:', error);
    return null;
  }
}

// THE CSRF token getter — every request reads it through here (the server
// rotates the token on re-login; session-guard.js writes the new one to
// localStorage first, so that store wins). tests/test-one-csrf-source.js
// keeps it the only reader.
function getCSRFToken() {
  return (localStorage.getItem('csrf_token') || sessionStorage.getItem('csrf_token'));
}

// THE transport (CLAUDE.md principle: one way to call the server). Every
// API call in web/ goes through WriteSysHttp — tests/test-one-transport.js
// keeps raw fetch() out of everything else. Same-origin credentials, the
// CSRF header on writes, a JSON body in. Resolves to the parsed JSON body
// (text for a non-JSON body, null for an empty one); rejects with an
// ApiError {status, body, data} — data is the body parsed when it is JSON —
// whose message is the server's own words (a JSON body's "error", else its
// text), or "HTTP <status>" when it sent none. 401 → login modal and 403 → CSRF
// resync live in session-guard.js's fetch hook, under every call.
class ApiError extends Error {
  constructor(status, body) {
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch (_) { /* plain text */ }
    const said = data && typeof data.error === 'string' ? data.error : body;
    super(said || `HTTP ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.data = data;
  }
}

const WriteSysHttp = {
  ApiError,
  // opts: { headers, keepalive, signal } pass through to fetch. A FormData
  // or Blob body is sent as is; anything else (not undefined) as JSON.
  async request(method, url, body, opts = {}) {
    const init = { method, credentials: 'same-origin', headers: { ...(opts.headers || {}) } };
    if (opts.keepalive) init.keepalive = true;
    if (opts.signal) init.signal = opts.signal;
    if (method !== 'GET' && method !== 'HEAD') {
      const token = getCSRFToken();
      if (token) init.headers['X-CSRF-Token'] = token;
    }
    if (body !== undefined) {
      const raw = (typeof FormData !== 'undefined' && body instanceof FormData) ||
        (typeof Blob !== 'undefined' && body instanceof Blob);
      if (!raw) init.headers['Content-Type'] = 'application/json';
      init.body = raw ? body : JSON.stringify(body);
    }
    const response = await fetch(url, init);
    let text = '';
    try { text = await response.text(); } catch (_) { /* aborted body */ }
    if (!response.ok) throw new ApiError(response.status, text.trim().slice(0, 500));
    if (!text) return null;
    const type = (response.headers && response.headers.get('content-type')) || '';
    return type.toLowerCase().includes('application/json') ? JSON.parse(text) : text;
  },
  get(url, opts) { return this.request('GET', url, undefined, opts); },
  post(url, body, opts) { return this.request('POST', url, body, opts); },
  put(url, body, opts) { return this.request('PUT', url, body, opts); },
  patch(url, body, opts) { return this.request('PATCH', url, body, opts); },
  del(url, body, opts) { return this.request('DELETE', url, body, opts); },
};
window.WriteSysHttp = WriteSysHttp;

