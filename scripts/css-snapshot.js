#!/usr/bin/env node
// css-snapshot — the computed style of every element (and its ::before /
// ::after) on the app's pages and main open states, at desktop and phone
// widths: the check for a CSS change that must not change rendering (dead
// rules removed, a stylesheet cut into partials). Capture before, change,
// capture after, diff — an empty diff means every rendered element kept
// every computed property.
//
//   MS_TEST_PORT=5002 node scripts/css-snapshot.js /tmp/before.json
//   MS_TEST_PORT=5002 node scripts/css-snapshot.js /tmp/after.json
//   node scripts/css-snapshot.js --diff /tmp/before.json /tmp/after.json
//   … --diff a.json b.json --ignore=--accent,--ink   (a NEW custom property
//   is inherited by every element: ignore it to see what else changed)
//
// Needs the dev stack's server and the test user (tests/test-utils.js).
// Transitions and animations are switched off and Math.random is seeded,
// so values are settled and repeatable; the
// pad and note it opens are made for the run and removed after (psql — the
// dev database only).
const fs = require('fs');
const path = require('path');

if (process.argv[2] === '--diff') {
  const [a, b] = [process.argv[3], process.argv[4]].map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const ignoreArg = process.argv.find((x) => x.startsWith('--ignore='));
  const ignored = ignoreArg ? ignoreArg.slice('--ignore='.length).split(',').filter(Boolean) : [];
  const keep = (s) => (s == null || !ignored.length ? s
    : s.split('\n').filter((l) => !ignored.some((p) => l.startsWith(p + ':'))).join('\n'));
  let diffs = 0;
  for (const state of Object.keys(a)) {
    if (!b[state]) { console.log(`state missing after: ${state}`); diffs++; continue; }
    const A = a[state], B = b[state];
    const bByKey = new Map(B.elements.map((e) => [e[0], e]));
    if (A.elements.length !== B.elements.length) {
      console.log(`${state}: ${A.elements.length} elements before, ${B.elements.length} after`);
      diffs++;
    }
    let shown = 0;
    for (const ea of A.elements) {
      const eb = bByKey.get(ea[0]);
      for (let i = 1; i <= 3; i++) {
        const sa = keep(ea[i] == null ? null : A.styles[ea[i]]);
        const sb = keep(!eb || eb[i] == null ? null : B.styles[eb[i]]);
        if (sa === sb) continue;
        diffs++;
        if (shown++ >= 8) continue;
        const pa = new Map((sa || '').split('\n').map((l) => [l.split(':')[0], l]));
        const pb = new Map((sb || '').split('\n').map((l) => [l.split(':')[0], l]));
        const changed = [...new Set([...pa.keys(), ...pb.keys()])].filter((k) => pa.get(k) !== pb.get(k));
        console.log(`${state} ${ea[0]}${['', '', '::before', '::after'][i]}`);
        for (const k of changed.slice(0, 6)) console.log(`    - ${pa.get(k) || '(none)'}\n    + ${pb.get(k) || '(none)'}`);
      }
    }
  }
  console.log(diffs ? `\n${diffs} difference(s)` : '\nno differences');
  process.exit(diffs ? 1 : 0);
}

const { chromium } = require('playwright');
const { TEST_URL, BASE_URL, loginAsTestUser, waitForPagination, psql } = require('../tests/test-utils');

// Runs in the page: every element's computed style, deduplicated.
function capture() {
  const styles = [];
  const index = new Map();
  const idOf = (s) => {
    if (!index.has(s)) { index.set(s, styles.length); styles.push(s); }
    return index.get(s);
  };
  const flat = (cs) => {
    const out = [];
    for (let i = 0; i < cs.length; i++) out.push(cs[i] + ':' + cs.getPropertyValue(cs[i]));
    return out.sort().join('\n'); // custom properties enumerate in no fixed order
  };
  const keyOf = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const i = n.parentElement ? Array.prototype.indexOf.call(n.parentElement.children, n) : 0;
      parts.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + '[' + i + ']');
    }
    return parts.join('>');
  };
  const elements = [];
  for (const el of document.querySelectorAll('*')) {
    if (el.closest('head')) continue;
    const pseudo = (p) => {
      const cs = getComputedStyle(el, p);
      return cs.content && cs.content !== 'none' && cs.content !== 'normal' ? idOf(flat(cs)) : null;
    };
    elements.push([keyOf(el), idOf(flat(getComputedStyle(el))), pseudo('::before'), pseudo('::after')]);
  }
  return { styles, elements };
}

const SETTLE = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}';

(async () => {
  const out = process.argv[2];
  if (!out) { console.error('usage: css-snapshot.js <out.json> | --diff <a.json> <b.json>'); process.exit(2); }
  const browser = await chromium.launch({ headless: true });
  const snaps = {};
  const shoot = async (page, name) => {
    await page.addStyleTag({ content: SETTLE });
    await page.waitForTimeout(150);
    snaps[name] = await page.evaluate(capture);
    process.stdout.write(`${name}: ${snaps[name].elements.length} elements\n`);
  };
  let padId = 0, noteId = 0, sentenceNoteId = 0;
  try {
    for (const [w, h, tag] of [[1280, 900, 'desktop'], [390, 844, 'phone']]) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      // One seeded Math.random per page: the chrome's cloth (a random dye
      // each load) and anything else random renders the same every run.
      await ctx.addInitScript(() => {
        let s = 20261130;
        Math.random = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
      });
      const page = await ctx.newPage();
      await page.goto(new URL('login.html', BASE_URL).href);
      await shoot(page, `login@${tag}`);
      await loginAsTestUser(page);

      await page.goto(TEST_URL);
      await waitForPagination(page);
      await shoot(page, `book@${tag}`);
      const sid = await page.evaluate(() => {
        const s = document.querySelector('.pagedjs_pages .sentence[data-sentence-id]');
        if (s) s.click();
        return s && s.dataset.sentenceId;
      });
      await shoot(page, `book-selected@${tag}`);
      // A sentence note with everything a note can wear — a task type,
      // priority, a tag — in the margin, beside the uncreated card.
      if (sid) {
        if (!sentenceNoteId) {
          sentenceNoteId = await page.evaluate(async (id) => {
            const n = await window.WriteSysHttp.post('api/notes', { sentence_id: id, color: 'green', body: 'css-snapshot note' });
            await window.WriteSysNoteAPI.update(n.note_id, { task_type: 'write', priority: 'must', impact: 'chapter' });
            await window.WriteSysNoteAPI.addTag(n.note_id, 'csssnap');
            return n.note_id;
          }, sid);
        }
        await page.goto(TEST_URL);
        await waitForPagination(page);
        await page.evaluate((id) => document.querySelector(`.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(id)}"]`).click(), sid);
        await page.waitForSelector(`.sticky-note[data-note-id="${sentenceNoteId}"]`, { timeout: 10000 }).catch(() => {});
        await shoot(page, `book-notes@${tag}`);
        await page.evaluate((id) => window.WriteSysSuggestions.openModal(id), sid);
        await page.waitForSelector('#suggestion-modal', { timeout: 10000 });
        await shoot(page, `suggest-modal@${tag}`);
      }

      for (const p of ['home.html', 'settings.html', 'cheatsheet.html']) {
        await page.goto(new URL(p, BASE_URL).href, { waitUntil: 'networkidle' });
        await shoot(page, `${p.replace('.html', '')}@${tag}`);
      }

      await page.goto(new URL('home.html', BASE_URL).href, { waitUntil: 'networkidle' });
      if (!padId) padId = (await page.evaluate(() => window.WriteSysHttp.post('api/scratchpads', { title: 'css-snapshot pad' }))).scratchpad_id;
      if (!noteId) noteId = (await page.evaluate(() => window.WriteSysHttp.post('api/notes', { color: 'yellow', body: 'css-snapshot note' }))).note_id;
      await page.evaluate((id) => window.WriteSysNoteModal.open(id), noteId);
      await page.waitForSelector('.nm-overlay', { timeout: 10000 });
      await shoot(page, `note-modal@${tag}`);
      await page.goto(new URL(`pad.html?scratchpad_id=${padId}`, BASE_URL).href, { waitUntil: 'networkidle' });
      await page.waitForSelector('.ProseMirror', { timeout: 15000 }).catch(() => {});
      await shoot(page, `pad@${tag}`);
      await ctx.close();
    }
  } finally {
    // Gone without a trace (a soft delete would add a row to settings'
    // note-actions table and change the next run's page): dev DB only.
    psql("DELETE FROM note WHERE body = 'css-snapshot note'");
    psql("DELETE FROM tag WHERE tag_name = 'csssnap'");
    psql("DELETE FROM scratchpad WHERE title = 'css-snapshot pad'");
    await browser.close();
  }
  fs.writeFileSync(out, JSON.stringify(snaps));
  console.log(`wrote ${out}`);
})();
