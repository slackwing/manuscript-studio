// Split-pane e2e (SPLIT_PANE_PLAN.md): the shell splits its panel area into
// two panes with a tab bar each. Split button eligibility; splitting moves
// the focused tab right and the left pane shows its next most recent;
// panels NEVER reload on a pane move (sentinels); each pane is its own
// iframe viewport so the 1239px mobile breakpoint fires per pane; tabs
// drag between bars; the last right tab leaving (drag or ×) collapses the
// split; the layout survives reload; the divider drags and persists.
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser, cleanupTestAnnotations, tabFrame } = require('./test-utils');
const HOME_URL = new URL('home.html', TEST_URL).href;

(async () => {
  console.log('=== split pane e2e ===\n');
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  let failed = 0;
  const check = (n, ok, extra) => {
    console.log(`${ok ? '✅' : '❌'} ${n}${extra ? ' — ' + extra : ''}`);
    if (!ok) failed++;
  };
  const splitState = () => page.evaluate(() => JSON.parse(localStorage.getItem('ms_split') || '{}'));
  const barKeys = (side) => page.evaluate((s) =>
    [...document.querySelectorAll(`.ms-tabbar-${s} .ms-tab[data-key]`)].map((t) => t.dataset.key), side);
  // Native HTML5 DnD, dispatched by hand (Playwright has no dataTransfer
  // plumbing): dragstart on the tab, dragover on the destination bar's
  // empty area (→ append), dragend commits from the DOM.
  const dragTabToBar = (key, side) => page.evaluate(({ key, side }) => {
    const tab = document.querySelector(`.ms-tab[data-key="${key}"]`);
    const bar = document.querySelector(`.ms-tabbar-${side}`);
    const dt = new DataTransfer();
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    bar.dispatchEvent(new DragEvent('dragover', { bubbles: true, dataTransfer: dt }));
    bar.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: dt }));
    tab.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  }, { key, side });

  await cleanupTestAnnotations();
  await loginAsTestUser(page);
  await page.goto(HOME_URL);
  await page.evaluate(() => { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); });
  await page.reload();
  await page.waitForSelector('a.card-manuscript', { timeout: 15000 });

  // ---- seed: manuscript panel + two API pads ----
  await page.click('a.card-manuscript');
  await page.waitForSelector('#ms-tab-panels .ms-panel.active', { timeout: 15000 });
  const mKey = await page.evaluate(() => JSON.parse(localStorage.getItem('ms_pinned_tabs')).map((p) => p.type[0] + p.id)[0]);

  check('two tabs (Home + manuscript) → split button disabled',
    await page.evaluate(() => document.getElementById('ms-split-btn').disabled));

  const pads = await page.evaluate(async () => {
    const csrf = (localStorage.getItem('csrf_token') || sessionStorage.getItem('csrf_token')) || '';
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
    const a = (await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'split pad A' }) })).json()).scratchpad_id;
    const b = (await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'split pad B' }) })).json()).scratchpad_id;
    return { a, b };
  });
  await page.evaluate(({ a, b }) => {
    window.WriteSysTabs.openPad(a, 'split pad A');
    window.WriteSysTabs.openPad(b, 'split pad B');
  }, pads);
  const keyA = 's' + pads.a, keyB = 's' + pads.b;
  await page.waitForSelector(`#ms-tab-panels iframe[src*="scratchpad_id=${pads.b}"].active`, { timeout: 15000 });

  check('home tab focused → split button disabled even with 3 pins', await page.evaluate(() => {
    document.querySelector('#ms-tabs .ms-tab-home').click();
    return document.getElementById('ms-split-btn').disabled;
  }));
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyB);
  check('pin focused with ≥2 pins → split button enabled',
    await page.evaluate(() => !document.getElementById('ms-split-btn').disabled));

  // ---- split: focused tab moves right, next most recent stays left ----
  const frameB = await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${pads.b}"]`);
  await frameB.waitForSelector('.spm-editor .ProseMirror', { timeout: 20000 });
  await frameB.evaluate(() => { window.__sentinelB = 'alive'; });
  await page.click('#ms-split-btn');
  await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
  check('split → two bars; focused tab went right; pad A (next most recent) left-active',
    JSON.stringify(await barKeys('right')) === JSON.stringify([keyB])
    && await page.evaluate((k) =>
      document.querySelector(`.ms-tabbar-left .ms-tab[data-key="${k}"]`).classList.contains('active'), keyA));
  check('two live panels, geometry split at 50vw', await page.evaluate(() => {
    const vis = [...document.querySelectorAll('#ms-tab-panels .ms-panel.active')];
    if (vis.length !== 2) return false;
    const [l, r] = vis[0].classList.contains('pane-right') ? [vis[1], vis[0]] : [vis[0], vis[1]];
    // r.right must reach the viewport edge — width:auto on an iframe
    // collapses to its intrinsic 300px (replaced element), which once
    // shipped a 300px right pane. Assert the full box, not just the seam.
    return Math.abs(l.getBoundingClientRect().width - 800) < 3
      && Math.abs(r.getBoundingClientRect().left - 800) < 3
      && Math.abs(r.getBoundingClientRect().right - 1600) < 3;
  }));
  check('no reload on split (sentinel survived)',
    (await frameB.evaluate(() => window.__sentinelB).catch(() => 'GONE')) === 'alive');
  check('right pane is focused after split; left bar dims its active tab',
    await page.evaluate(() =>
      document.querySelector('.ms-tabbar-right').classList.contains('focused')
      && document.querySelector('.ms-tabbar-left').classList.contains('unfocused')));

  // ---- per-pane mobile mode: 800px pane < 1239px breakpoint ----
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), mKey);
  const mFrame = await tabFrame(page, '#ms-tab-panels iframe[src*="manuscript_id"]');
  await mFrame.waitForSelector('.pagedjs_page', { timeout: 60000 });
  check('manuscript pane at ~800px sees ITSELF as mobile (iframe = viewport)',
    await mFrame.evaluate(() =>
      window.innerWidth < 1240 && window.matchMedia('(max-width: 1239px)').matches));

  // ---- reload: layout survives ----
  await page.reload();
  await page.waitForSelector('#ms-tabs.split', { timeout: 15000 });
  check('reload restores the split (right set + both panes live)',
    JSON.stringify(await barKeys('right')) === JSON.stringify([keyB])
    && await page.evaluate(() => document.querySelectorAll('#ms-tab-panels .ms-panel.active').length === 2));
  check('divider present after reload', await page.locator('#ms-split-divider').count() === 1);

  // ---- a link INSIDE the right pad to the manuscript open on the LEFT ----
  // (the sketch widget's "Open in book", 2026-10-09 report): a tab move to
  // the existing left tab — never a navigation of the pad's own frame, never
  // a second manuscript panel.
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), mKey);
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyB);
  const padB = await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${pads.b}"]`);
  await padB.waitForSelector('.spm-editor .ProseMirror', { timeout: 20000 });
  await padB.evaluate(() => { window.__sentinelLink = 'alive'; });
  const mId = +mKey.slice(1);
  const afterLink = async () => {
    await page.waitForFunction((k) => document.querySelector('.ms-tabbar-left').classList.contains('focused')
      && document.querySelector(`.ms-tabbar-left .ms-tab[data-key="${k}"]`).classList.contains('active'), mKey,
    { timeout: 8000 }).catch(() => {});
    return page.evaluate(({ k, kb }) => ({
      leftActive: document.querySelector(`.ms-tabbar-left .ms-tab[data-key="${k}"]`).classList.contains('active'),
      leftFocused: document.querySelector('.ms-tabbar-left').classList.contains('focused'),
      rightStill: [...document.querySelectorAll('.ms-tabbar-right .ms-tab[data-key]')].map((t) => t.dataset.key).join() === kb,
      bookPanels: document.querySelectorAll('#ms-tab-panels iframe[src*="manuscript_id"]').length,
    }), { k: mKey, kb: keyB });
  };
  await padB.evaluate((id) => {
    const a = document.createElement('a');
    a.id = 'open-in-book-probe';
    a.href = `index.html?manuscript_id=${id}#probe-sketch`;
    a.textContent = 'open in book';
    document.body.appendChild(a);
    a.click();
  }, mId);
  const viaLink = await afterLink();
  check('a pad link to the open manuscript activates the LEFT tab (no second book panel)',
    viaLink.leftActive && viaLink.leftFocused && viaLink.rightStill && viaLink.bookPanels === 1, JSON.stringify(viaLink));
  check('…and the pad frame was NOT navigated (sentinel alive, still the pad)',
    (await padB.evaluate(() => window.__sentinelLink + '|' + location.pathname).catch(() => 'GONE')) === 'alive|' + new URL('pad.html', TEST_URL).pathname);
  // The widget's button path: a programmatic route() from inside the pad.
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyB);
  const routed = await padB.evaluate((id) => !!(window.WriteSysTabs
    && window.WriteSysTabs.route(`index.html?manuscript_id=${id}#probe-sketch`)), mId);
  const viaRoute = await afterLink();
  check('route() from inside the pad moves to the left tab too',
    routed && viaRoute.leftActive && viaRoute.leftFocused && viaRoute.bookPanels === 1, JSON.stringify({ routed, ...viaRoute }));
  check('pad still alive after both', (await padB.evaluate(() => window.__sentinelLink).catch(() => 'GONE')) === 'alive');

  // ---- divider drag persists; dblclick resets ----
  await page.dispatchEvent('#ms-split-divider', 'pointerdown', { pointerId: 7, clientX: 800, clientY: 500 });
  await page.dispatchEvent('#ms-split-divider', 'pointermove', { pointerId: 7, clientX: 1100, clientY: 500 });
  await page.dispatchEvent('#ms-split-divider', 'pointerup', { pointerId: 7, clientX: 1100, clientY: 500 });
  const pct = (await splitState()).dividerPct;
  check('divider drag → dividerPct persisted (~68.75)', Math.abs(pct - 68.75) < 1, String(pct));
  await page.dispatchEvent('#ms-split-divider', 'dblclick');
  check('divider dblclick → back to 50/50', Math.abs((await splitState()).dividerPct - 50) < 0.01);

  // ---- Home in the left pane: landing stays interactive beside the pane ----
  await page.click('#ms-tabs .ms-tab-home');
  await page.waitForSelector('#ms-tab-panels.split.home-left', { timeout: 8000 });
  check('Home on the left: host shrinks right, landing clickable, right pane intact',
    await page.evaluate(() => {
      const host = document.getElementById('ms-tab-panels');
      const el = document.elementFromPoint(200, 400); // left region → landing page
      return !host.hidden && Math.abs(host.getBoundingClientRect().left - 800) < 3
        && !host.contains(el)
        && document.querySelectorAll('#ms-tab-panels .ms-panel.active').length === 1;
    }));

  // ---- duplicates: reopening an open pad focuses it, no second pin ----
  await page.evaluate((id) => window.WriteSysTabs.openPad(id, 'split pad B'), pads.b);
  check('reopening an open doc adds no pin; focuses its pane', await page.evaluate(() =>
    JSON.parse(localStorage.getItem('ms_pinned_tabs')).length === 3
    && document.querySelector('.ms-tabbar-right').classList.contains('focused')));

  // ---- drag across bars: move without reload ----
  // (Panels are lazy — pad A has no frame since the reload until activated;
  // pad B's frame + sentinel from before the reload are gone, re-arm both.)
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyA);
  const frameA = await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${pads.a}"].active`, 15000);
  const frameB2 = await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${pads.b}"]`);
  await frameB2.waitForSelector('.spm-editor .ProseMirror', { timeout: 20000 });
  await frameB2.evaluate(() => { window.__sentinelB = 'alive'; });
  await frameA.waitForSelector('.spm-editor .ProseMirror', { timeout: 20000 });
  await frameA.evaluate(() => { window.__sentinelA = 'alive'; });
  await dragTabToBar(keyA, 'right');
  await page.waitForFunction((k) =>
    [...document.querySelectorAll('.ms-tabbar-right .ms-tab[data-key]')].some((t) => t.dataset.key === k), keyA);
  check('dragged pad A to the right bar; it becomes right-active; no reload',
    await page.evaluate((k) =>
      document.querySelector(`.ms-tabbar-right .ms-tab[data-key="${k}"]`).classList.contains('active'), keyA)
    && (await frameA.evaluate(() => window.__sentinelA).catch(() => 'GONE')) === 'alive');

  // ---- last right tab dragged left → split collapses, nothing reloads ----
  await dragTabToBar(keyA, 'left');
  await dragTabToBar(keyB, 'left');
  await page.waitForFunction(() => !document.querySelector('#ms-tabs.split'));
  check('last right tab moved over → split closes; one bar, no divider', await page.evaluate(() =>
    document.querySelectorAll('.ms-tabbar').length === 1
    && !document.getElementById('ms-split-divider')
    && JSON.parse(localStorage.getItem('ms_split')).right.length === 0));
  check('both pads alive through every move (never reloaded)',
    (await frameA.evaluate(() => window.__sentinelA).catch(() => 'GONE')) === 'alive'
    && (await frameB2.evaluate(() => window.__sentinelB).catch(() => 'GONE')) === 'alive');

  // ---- × on the last right tab also collapses the split ----
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyB);
  await page.click('#ms-split-btn');
  await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
  await page.hover(`.ms-tabbar-right .ms-tab[data-key="${keyB}"]`);
  await page.click(`.ms-tabbar-right .ms-tab[data-key="${keyB}"] .ms-tab-x`);
  await page.waitForFunction(() => !document.querySelector('#ms-tabs.split'));
  check('× on the last right tab → split closes, pin gone', await page.evaluate(() =>
    JSON.parse(localStorage.getItem('ms_pinned_tabs')).length === 2
    && JSON.parse(localStorage.getItem('ms_split')).right.length === 0));

  // ======================================================================
  // 2026-11-25 (SPLIT_PANE_PLAN.md §9): the strip scrolls; the seam goes
  // past the floor.
  // ======================================================================

  // ---- strip: a wheel over a NON-overflowing strip goes nowhere (the shell
  // page behind the panels must not scroll) ----
  await page.evaluate(() => { document.body.style.minHeight = '5000px'; window.scrollTo(0, 0); });
  const wideBar = await page.locator('#ms-tabs .ms-tabbar-left').boundingBox();
  await page.mouse.move(wideBar.x + wideBar.width / 2, wideBar.y + wideBar.height / 2);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(250);
  check('wheel over a strip that does not overflow leaves the page behind unscrolled',
    (await page.evaluate(() => window.scrollY)) === 0, String(await page.evaluate(() => window.scrollY)));
  await page.evaluate(() => { document.body.style.minHeight = ''; });

  // ---- strip: overflow scrolls with the wheel; the focused tab is revealed ----
  await page.setViewportSize({ width: 640, height: 900 });
  const stripPads = await page.evaluate(async () => {
    const csrf = (localStorage.getItem('csrf_token') || sessionStorage.getItem('csrf_token')) || '';
    const H = { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf };
    const ids = [];
    for (let i = 1; i <= 7; i++) {
      ids.push((await (await fetch('api/scratchpads', { method: 'POST', headers: H, body: JSON.stringify({ title: 'strip pad number ' + i }) })).json()).scratchpad_id);
    }
    return ids;
  });
  for (const id of stripPads) await page.evaluate((id) => window.WriteSysTabs.openPad(id, 'strip pad number ' + id), id);
  const lastKey = 's' + stripPads[stripPads.length - 1];
  await page.waitForSelector(`#ms-tab-panels iframe[src*="scratchpad_id=${stripPads[stripPads.length - 1]}"].active`, { timeout: 15000 });
  await page.waitForTimeout(300);
  const barGeom = () => page.evaluate((k) => {
    const bar = document.querySelector('#ms-tabs .ms-tabbar-left');
    const tab = document.querySelector(`#ms-tabs .ms-tab[data-key="${k}"]`);
    const br = bar.getBoundingClientRect(), tr = tab.getBoundingClientRect();
    return { overflow: bar.scrollWidth > bar.clientWidth + 1, scrollLeft: Math.round(bar.scrollLeft),
      visible: tr.left >= br.left - 1 && tr.right <= br.right + 1 };
  }, lastKey);
  let g = await barGeom();
  check('narrow strip: more tabs than fit → the bar overflows', g.overflow, JSON.stringify(g));
  check('opening a tab reveals it (scrolled into view)', g.visible && g.scrollLeft > 0, JSON.stringify(g));
  const barBox = await page.locator('#ms-tabs .ms-tabbar-left').boundingBox();
  await page.mouse.move(barBox.x + barBox.width / 2, barBox.y + barBox.height / 2);
  // Further than the bar overflows, however many tabs it holds (a fixed
  // 1200px stopped short once the strip outgrew it).
  const back = -(await page.evaluate(() => document.querySelector('#ms-tabs .ms-tabbar-left').scrollWidth)) - 100;
  await page.mouse.wheel(0, back);
  // Wait for the scroll to land, not a fixed 250 ms (under load it hadn't).
  await page.waitForFunction(() => document.querySelector('#ms-tabs .ms-tabbar-left').scrollLeft === 0, null, { polling: 100, timeout: 5000 }).catch(() => {});
  g = await barGeom();
  check('wheel over the strip scrolls it (back to the start; the open tab leaves view)', g.scrollLeft === 0 && !g.visible, JSON.stringify(g));
  await page.mouse.wheel(0, 300);
  await page.waitForFunction(() => document.querySelector('#ms-tabs .ms-tabbar-left').scrollLeft > 0, null, { polling: 100, timeout: 5000 }).catch(() => {});
  g = await barGeom();
  check('wheel the other way scrolls it right again', g.scrollLeft > 0, JSON.stringify(g));
  await page.mouse.wheel(0, back);
  await page.waitForFunction(() => document.querySelector('#ms-tabs .ms-tabbar-left').scrollLeft === 0, null, { polling: 100, timeout: 5000 }).catch(() => {});
  // Clicking the pane's content (already the focused pane) scrolls the strip back to its tab.
  // (The pad page lays out with fixed boxes — its <html> has no height for
  // Playwright to click — so fire the pointerdown the shell listens for.)
  await (await tabFrame(page, `#ms-tab-panels iframe[src*="scratchpad_id=${stripPads[stripPads.length - 1]}"]`))
    .evaluate(() => document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
  await page.waitForTimeout(250);
  g = await barGeom();
  check('clicking the tab content scrolls the strip back to its tab', g.visible, JSON.stringify(g));
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.waitForTimeout(300);

  // ---- divider beyond the floor: push-off, snap, persist 0, restore ----
  await page.evaluate((k) => document.querySelector(`.ms-tab[data-key="${k}"]`).click(), keyA);
  await page.waitForFunction(() => !document.getElementById('ms-split-btn').disabled);
  await page.click('#ms-split-btn');
  await page.waitForSelector('#ms-tabs.split', { timeout: 8000 });
  const panes = () => page.evaluate(() => {
    const L = document.querySelector('#ms-tab-panels .ms-panel.active:not(.pane-right)');
    const R = document.querySelector('#ms-tab-panels .ms-panel.active.pane-right');
    const D = document.getElementById('ms-split-divider');
    const r = (el) => { const b = el.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) }; };
    return { L: L ? r(L) : null, R: R ? r(R) : null, D: r(D), pct: JSON.parse(localStorage.getItem('ms_split')).dividerPct,
      edgeL: document.documentElement.classList.contains('ms-split-edge-left'), edgeR: document.documentElement.classList.contains('ms-split-edge-right') };
  });
  const drag = async (from, to) => {
    await page.dispatchEvent('#ms-split-divider', 'pointerdown', { pointerId: 9, clientX: from, clientY: 500 });
    await page.dispatchEvent('#ms-split-divider', 'pointermove', { pointerId: 9, clientX: to, clientY: 500 });
    await page.dispatchEvent('#ms-split-divider', 'pointerup', { pointerId: 9, clientX: to, clientY: 500 });
    await page.waitForTimeout(150);
  };
  await drag(800, 300);
  let s = await panes();
  check('seam at 300px (below the 480 floor): left pane keeps 480 wide, pushed off the left edge', s.L && s.L.width === 480 && s.L.left === -180 && s.L.right === 300, JSON.stringify(s));
  check('…right pane starts at the seam', s.R && s.R.left === 300, JSON.stringify(s));
  await drag(300, 60);
  s = await panes();
  check('within the snap zone → magnets shut: dividerPct 0, left pane fully off-screen', s.pct === 0 && s.L && s.L.right <= 0 && s.edgeL, JSON.stringify(s));
  check('parked divider is a 12px handle on the left edge', s.D.left === 0 && s.D.width === 12, JSON.stringify(s));
  await page.reload();
  await page.waitForSelector('#ms-split-divider', { timeout: 15000 });
  await page.waitForTimeout(300);
  s = await panes();
  check('a collapsed left pane survives reload (0 is not "unset")', s.pct === 0 && s.edgeL && s.D.left === 0, JSON.stringify(s));
  await drag(6, 800);
  s = await panes();
  check('dragging the handle out restores the pane (50/50, classes gone)', Math.abs(s.pct - 50) < 0.5 && !s.edgeL && !s.edgeR && s.L && s.L.left === 0 && s.L.width === 800, JSON.stringify(s));
  await drag(800, 1540);
  s = await panes();
  check('snap on the right: dividerPct 100, right pane fully off-screen, 24px handle on the right edge (inner half clears an overlay scrollbar)', s.pct === 100 && s.edgeR && s.R && s.R.left >= 1600 && s.D.right === 1600 && s.D.width === 24, JSON.stringify(s));
  await drag(1300, 1200);
  s = await panes();
  check('seam at 1200 (right pane below the floor): right pane keeps 480 wide and hangs off the right edge', s.R && s.R.left === 1200 && s.R.width === 480 && !s.edgeR, JSON.stringify(s));
  await page.dispatchEvent('#ms-split-divider', 'dblclick');
  await page.waitForTimeout(150);
  s = await panes();
  check('dblclick resets to 50/50 from anywhere', Math.abs(s.pct - 50) < 0.01 && s.L.width === 800 && s.R.left === 800, JSON.stringify(s));

  await page.evaluate(() => { localStorage.removeItem('ms_pinned_tabs'); localStorage.removeItem('ms_split'); sessionStorage.removeItem('ms_split_session'); });
  await cleanupTestAnnotations();
  await browser.close();
  console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ Test passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('Test crashed:', e); process.exit(1); });
