// classify(href, here): what a same-origin link means to the shell — pure,
// so the link table is unit-tested without a browser (tests/test-tabs-units).
//   home.html?view=board&board_id=N  → { kind:'tab', type:'board' }  (a board is its own tab)
//   home.html[?view=…][#tab=k]       → { kind:'home', url }
//   settings.html / cheatsheet.html  → the singleton tabs
//   pad.html?scratchpad_id=N         → { kind:'tab', type:'scratchpad' }
//   ./?manuscript_id=N[#hash]        → { kind:'tab', type:'manuscript' }
//   search.html?id=N&q=…             → { kind:'tab', type:'search', name: q }
//   anything else                    → null (not ours: the browser navigates)
// `here` is { href, origin } — the page the link is on (window.location).
export function classify(href, here) {
  let u;
  try { u = new URL(href, here.href); } catch (e) { return null; }
  if (u.origin !== here.origin) return null;
  const file = u.pathname.split('/').pop();
  const q = u.searchParams;
  if (file === 'home.html' && q.get('view') === 'board' && +q.get('board_id')) {
    return { kind: 'tab', type: 'board', id: +q.get('board_id'), hash: u.hash };
  }
  if (file === 'home.html') return { kind: 'home', url: u };
  if (file === 'settings.html') return { kind: 'tab', type: 'settings', id: 1, name: 'Settings', hash: u.hash };
  if (file === 'cheatsheet.html') return { kind: 'tab', type: 'cheatsheet', id: 1, name: 'Syntax', hash: u.hash };
  if (file === 'pad.html' && +q.get('scratchpad_id')) {
    return { kind: 'tab', type: 'scratchpad', id: +q.get('scratchpad_id'), hash: u.hash };
  }
  if (file === 'search.html' && +q.get('id') && (q.get('q') || '').trim()) {
    return { kind: 'tab', type: 'search', id: +q.get('id'), name: q.get('q').trim(), hash: u.hash };
  }
  if ((file === '' || file === 'index.html') && +q.get('manuscript_id')) {
    return { kind: 'tab', type: 'manuscript', id: +q.get('manuscript_id'), hash: u.hash };
  }
  return null;
}
