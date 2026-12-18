// The tab strip under the chrome: Home first (uncloseable, the house icon),
// then one tab per pin with its × — and, split, a second bar for the right
// pane. The strip is a VIEW: renderStrip(host, view, act) rebuilds it from
// `view` and reports every interaction through `act`.
//   view — { shell, split, focused, pins, paneOf(key), homeActive,
//            isActive(pin), canSplit, revealKey }
//   act  — { go(pin), goHome(), close(pin), refresh(pin), refreshHome(),
//            split(), drag: { wireTab, wireBar } | null }
import { keyOf } from './layout-store.mjs';

const svg = (body) => `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${body}</svg>`;
// Icon tabs — Home, Settings and the syntax cheatsheet wear a glyph; the
// title carries the name. A search wears the house magnifier (icons.js)
// AND its terms.
const ICON = {
  home: svg('<path fill="currentColor" d="M8 1 1 7h2v7h4v-4h2v4h4V7h2L8 1z"/>'),
  settings: svg('<path fill="currentColor" d="M8 4.75a3.25 3.25 0 100 6.5 3.25 3.25 0 000-6.5zM6.5 8a1.5 1.5 0 113 0 1.5 1.5 0 01-3 0z"/>'
    + '<path fill="currentColor" d="M9.4 1l.35 1.8c.4.14.78.33 1.13.55l1.73-.63 1.4 2.42-1.38 1.17a5.6 5.6 0 010 1.38l1.38 1.17-1.4 2.42-1.73-.63c-.35.22-.73.41-1.13.55L9.4 13H6.6l-.35-1.8a5.6 5.6 0 01-1.13-.55l-1.73.63L2 8.86l1.38-1.17a5.6 5.6 0 010-1.38L2 5.14l1.4-2.42 1.73.63c.35-.22.73-.41 1.13-.55L6.6 1h2.8z"/>'),
  cheatsheet: svg('<circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.5"/>'
    + '<circle cx="8" cy="5" r="1" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M8 7.4v4"/>'),
};

// Scroll a bar so the tab is in view (a bar holding more tabs than fit
// scrolls sideways).
export function revealTab(tab) {
  const bar = tab && tab.closest('.ms-tabbar');
  if (!bar) return;
  const tr = tab.getBoundingClientRect(), br = bar.getBoundingClientRect();
  if (tr.left < br.left) bar.scrollLeft += tr.left - br.left - 8;
  else if (tr.right > br.right) bar.scrollLeft += tr.right - br.right + 8;
}

// The strip is chrome: a wheel over it scrolls the bar under the pointer
// and never reaches the page behind (the shell document would scroll under
// the panels, its scrollbar wandering for no visible reason).
function wheelScrollsBars(host) {
  if (host.dataset.wheel) return;
  host.dataset.wheel = '1';
  host.addEventListener('wheel', (e) => {
    e.preventDefault();
    const bar = e.target.closest && e.target.closest('.ms-tabbar');
    if (!bar || bar.scrollWidth <= bar.clientWidth + 1) return;
    const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 16 : 1);
    bar.scrollLeft += d;
  }, { passive: false });
}

function mkTab(bar, cls, name, active, onClick) {
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'ms-tab ' + cls + (active ? ' active' : '');
  tab.title = name;
  const label = document.createElement('span');
  label.className = 'ms-tab-label';
  label.textContent = name;
  tab.appendChild(label);
  tab.addEventListener('click', onClick);
  bar.appendChild(tab);
  return tab;
}

// The ACTIVE tab's refresh, beside its × (same box, same hover reveal —
// chrome.css): a pin reloads its panel (or the page, standalone); Home
// reloads the landing's data in place.
function addRefresh(tab, onRefresh) {
  const r = document.createElement('span');
  r.className = 'ms-tab-refresh';
  r.title = 'Refresh';
  r.textContent = '↻';
  r.addEventListener('click', (e) => { e.stopPropagation(); onRefresh(); });
  tab.appendChild(r);
}

export function renderStrip(host, view, act) {
  // The bar is ALWAYS there (Home anchors it).
  document.documentElement.classList.add('has-ms-tabs');
  host.hidden = false;
  // The bars are rebuilt; their scroll positions survive it.
  const keepScroll = {};
  host.querySelectorAll('.ms-tabbar').forEach((b) => { keepScroll[b.classList.contains('ms-tabbar-right') ? 'right' : 'left'] = b.scrollLeft; });
  wheelScrollsBars(host);
  host.replaceChildren();
  host.classList.toggle('split', view.split);
  const controls = document.getElementById('controls');
  if (controls) {
    const h = Math.round(controls.getBoundingClientRect().height);
    host.style.top = h + 'px';
    // Where the fixed chrome ends — panels start here (CSS has a static
    // fallback so a late measurement can never swallow the header).
    document.documentElement.style.setProperty('--ms-chrome-b', (h + 36) + 'px'); // 36 = strip height (chrome.css)
  }

  const mkBar = (side) => {
    const bar = document.createElement('div');
    bar.className = 'ms-tabbar ms-tabbar-' + side + (view.split ? (view.focused === side ? ' focused' : ' unfocused') : '');
    host.appendChild(bar);
    if (act.drag) act.drag.wireBar(bar);
    return bar;
  };
  const mkPinTab = (bar, p) => {
    const active = view.isActive(p);
    const tab = mkTab(bar, 'ms-tab-' + p.type, p.name, active, () => act.go(p));
    if (p.type === 'search') {
      const label = tab.querySelector('.ms-tab-label');
      label.innerHTML = window.WriteSysIcons ? window.WriteSysIcons.search(14) : '';
      const terms = document.createElement('span');
      terms.className = 'ms-tab-terms';
      terms.textContent = p.name;
      label.appendChild(terms);
    } else if (ICON[p.type]) {
      tab.querySelector('.ms-tab-label').innerHTML = ICON[p.type];
    }
    if (active) addRefresh(tab, () => act.refresh(p));
    const x = document.createElement('span');
    x.className = 'ms-tab-x';
    x.title = 'Close';
    x.textContent = '×';
    x.addEventListener('click', (e) => { e.stopPropagation(); act.close(p); });
    tab.appendChild(x);
    if (act.drag) act.drag.wireTab(tab, keyOf(p));
    return tab;
  };

  const leftBar = mkBar('left');
  const homeTab = mkTab(leftBar, 'ms-tab-home', 'Home', view.homeActive, act.goHome);
  homeTab.querySelector('.ms-tab-label').innerHTML = ICON.home;
  if (view.shell && view.homeActive) addRefresh(homeTab, act.refreshHome);
  const inPane = (side) => (p) => !view.split || view.paneOf(keyOf(p)) === side;
  view.pins.filter(inPane('left')).forEach((p) => mkPinTab(leftBar, p));
  leftBar.scrollLeft = keepScroll.left || 0;
  if (view.split) {
    const rightBar = mkBar('right');
    view.pins.filter(inPane('right')).forEach((p) => mkPinTab(rightBar, p));
    rightBar.scrollLeft = keepScroll.right || 0;
  }

  // The split button: shell only, gone while split (the split ends by
  // dragging or closing the right pane's last tab, not by a button).
  if (view.shell && !view.split) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'ms-split-btn';
    btn.title = 'Split right';
    btn.disabled = !view.canSplit;
    btn.innerHTML = (window.WriteSysIcons && window.WriteSysIcons.splitPane) ? window.WriteSysIcons.splitPane(13) : '';
    btn.addEventListener('click', act.split);
    host.appendChild(btn);
  }
  // Reveal LAST: the split button just took its share of the strip, so the
  // bar's width is final only now.
  if (view.revealKey) revealTab(host.querySelector(`.ms-tab[data-key="${view.revealKey}"]`));
}
