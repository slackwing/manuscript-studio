// Structural-suggestion preview: a suggestion that turns a sentence into a
// block &-command (or Markdown header) renders in the SUGGESTION's resulting
// structure — an <h2 class="cmd-part"> for &part — with the word-level diff of
// the visible text shown inside it, rather than raw "&part{...}" diff text.
//
// Also checks &title / &part get a page break before them.
const { chromium } = require('playwright');
const {
  TEST_URL, TEST_MANUSCRIPT_ID, TEST_USERNAME, SYSTEM_TOKEN,
  cleanupTestAnnotations, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

const API = `http://localhost:${process.env.MS_TEST_PORT || 5001}/api`;

async function syncManuscript() {
  // Re-point manuscript_id=1 at content containing &-commands + a # header we
  // can suggest an edit on, then sync.
  const r = await fetch(`${API}/admin/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SYSTEM_TOKEN}` },
    body: JSON.stringify({ manuscript_name: 'test-manuscripts' }),
  });
  if (!r.ok) throw new Error(`sync failed: ${r.status}`);
}

(async () => {
  console.log('=== Structural suggestion preview ===\n');
  let failed = 0;
  const check = (name, ok, detail = '') => {
    console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` (${detail})` : ''}`);
    if (!ok) failed++;
  };

  await cleanupTestAnnotations();

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1400, height: 1200 });
  page.on('dialog', async d => { try { await d.dismiss(); } catch (e) {} });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));

  try {
    await loginAsTestUser(page);
    await page.goto(TEST_URL);
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    // The canonical manuscript's "## Chapter 1" now renders as literal prose
    // (Markdown # is deprecated). Suggest turning that sentence into a &part
    // command and confirm the preview renders as a Part heading.
    const targetId = await page.evaluate(() => {
      const s = Array.from(document.querySelectorAll('.sentence'))
        .find(x => x.textContent.trim() === '## Chapter 1');
      return s ? s.dataset.sentenceId : null;
    });
    check('found the "## Chapter 1" sentence (now literal)', !!targetId, `id ${targetId}`);
    if (!targetId) throw new Error('no target sentence to test');

    const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
    const putStatus = await page.evaluate(async ({ id, csrf }) => {
      const r = await fetch(`api/sentences/${id}/suggestion`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ text: '&part{Part 1}{A new part now}' }),
      });
      return r.status;
    }, { id: targetId, csrf });
    check('suggestion PUT accepted', putStatus === 200, `status ${putStatus}`);

    await page.reload();
    await page.waitForSelector('.sentence', { timeout: 30000 });
    await waitForPagination(page);

    const preview = await page.evaluate((id) => {
      const span = document.querySelector(`.sentence[data-sentence-id="${id}"]`);
      if (!span) return { found: false };
      const block = span.closest('h1,h2,h3,div,p');
      return {
        found: true,
        blockTag: block ? block.tagName : null,
        blockCls: block ? block.className : null,
        structuralClass: span.classList.contains('has-structural-suggestion'),
        hasDel: !!span.querySelector('del'),
        hasIns: !!span.querySelector('strong'),
        text: span.textContent,
      };
    }, targetId);

    check('preview renders in an <h2>', preview.blockTag === 'H2', `got ${preview.blockTag}`);
    check('preview has cmd-part class', /cmd-part/.test(preview.blockCls || ''), preview.blockCls);
    // NEW (fragment model, SUGGESTION_RENDER_PLAN.md): a suggested block
    // command renders its RESULT with NO word-diff — a Chapter->Part label
    // change is reviewed by seeing the new heading, not <del>/<ins> of the
    // label. So no strikethrough/insertion markup, just the result.
    check('no word-diff on command (result only)', preview.hasDel === false && preview.hasIns === false,
      `hasDel=${preview.hasDel} hasIns=${preview.hasIns}`);
    check('new label text present', /Part 1/.test(preview.text || ''), preview.text);
    // The heading shows the LABEL only — the description must NOT be rendered
    // on the page (it's outline metadata). Regression guard for the "label +
    // desc glued together" bug.
    check('description NOT shown in heading', !/A new part now/.test(preview.text || ''), preview.text);

    // Page break: &title / &part open their own page. The rule is Paged's
    // (css/paged.css — it breaks there and marks the element), so check what
    // the reader sees: the suggested part is the first thing on its page.
    const brk = await page.evaluate(() => {
      const e = document.querySelector('.pagedjs_pages .cmd-part');
      if (!e) return { why: 'no cmd-part on the pages' };
      const content = e.closest('.pagedjs_page_content');
      const first = content && content.querySelector('[data-sentence-id], .cmd-part');
      return { opens: !!first && (first === e || e.contains(first) || first.contains(e)), mark: e.getAttribute('data-break-before') };
    });
    check('cmd-part breaks before (opens its own page)', brk.opens === true && brk.mark === 'page', JSON.stringify(brk));

    // ---- paragraph-break preview (2026-09-21) --------------------------
    // A ¶ INSIDE a suggestion opens its own line at the book's paragraph
    // indent — level with a real p.indented first line — and never dangles
    // at the end of the line before it (it used to be glyph, THEN <br>).
    // Synthetic sentences through the real renderer (the footnotes idiom).
    await page.evaluate(async ({ viewer }) => {
      const R = window.WriteSysRenderer;
      const S = window.WriteSysSuggestions;
      const before = document.body.dataset.paginated;
      const committed = '\n\tThis morning, I should say; soon, dawn should break. It has felt to me the last few days that it is always really night, only sometimes lighter.';
      const sentences = [
        { id: 'pb-0', sentence_id: 'pb-0', text: '\n\tThe evening settled over the valley like a long held breath.' },
        { id: 'pb-1', sentence_id: 'pb-1', text: committed },
      ];
      R.currentSentences = sentences;
      R.sentenceMap = Object.fromEntries(sentences.map((x) => [x.id, x.text]));
      S.rows = [{ sentence_id: 'pb-1', user_id: viewer, text: '\n\tTonight.' + committed,
        review_status: null, stale: false, updated_at: new Date().toISOString(), base_text: committed }];
      S.rebuildMaps();
      await R.renderManuscript();
      await new Promise((res) => {
        const tick = () => (document.body.dataset.paginated !== before ? res() : setTimeout(tick, 50));
        tick();
      });
    }, { viewer: TEST_USERNAME });
    const pb = await page.evaluate(() => {
      const span = document.querySelector('.pagedjs_pages .sentence[data-sentence-id="pb-1"]');
      const p = span && span.closest('p');
      if (!p) return null;
      const pr = p.getBoundingClientRect();
      const g = span.querySelector('.suggested-marker');
      if (!g) return { glyph: null };
      const gr = g.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(span);
      const first = [...range.getClientRects()].find((r) => r.width > 1);
      return {
        glyph: g.textContent,
        ownLine: gr.top - first.top > 5,
        glyphLeft: +(gr.left - pr.left).toFixed(1),
        firstLeft: +(first.left - pr.left).toFixed(1),
        indent: parseFloat(getComputedStyle(p).textIndent),
      };
    });
    check('a ¶ inside a suggestion opens its own line at the 2em paragraph indent, level with the real first line',
      !!pb && pb.glyph === '¶' && pb.ownLine && Math.abs(pb.glyphLeft - pb.indent) < 1
      && Math.abs(pb.glyphLeft - pb.firstLeft) < 1, JSON.stringify(pb));

    // ---- the same markers in the MODAL's formatted pane (2026-09-27) -----
    // The pane mounts the diff in scratch-render's shadow tree, which has
    // no .sentence ancestor — so book.css's .sentence-scoped marker rules
    // missed it and the indent box collapsed to its single nbsp. A ¶ then
    // sat flush with the prose, level with a § (which SHOULD be flush), and
    // the preview read nothing like the book. The rules are restated in the
    // shadow <style>; this pins that they take effect.
    const paneMarkers = await page.evaluate(async () => {
      const host = document.querySelector('#suggestion-modal .sgm-fmt-left')
        || document.createElement('div');
      // Render a known diff straight through the real pipeline into a
      // shadow host, so the check doesn't depend on driving the modal.
      const probe = document.createElement('div');
      document.body.appendChild(probe);
      const dmp = window.WriteSysRenderHTML && window.WriteSysRenderHTML._dmp
        ? window.WriteSysRenderHTML._dmp() : null;
      const html = renderDiffHTML('Committed line.',
        'Committed line.\n\nSection line.\n\tParagraph line that runs on a while.', dmp);
      window.WriteSysScratchRender.renderHTML(probe, html);
      const root = probe.shadowRoot;
      // The linked stylesheet loads async; wait for the shadow style to win.
      for (let i = 0; i < 60; i++) {
        const p = root.querySelector('.suggested-pindent');
        if (p && getComputedStyle(p).display === 'inline-block') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const pin = root.querySelector('.suggested-pindent');
      const marks = [...root.querySelectorAll('.suggested-marker')];
      const out = {
        display: pin ? getComputedStyle(pin).display : null,
        width: pin ? +pin.getBoundingClientRect().width.toFixed(1) : null,
        glyphs: marks.map((m) => m.textContent),
        xs: marks.map((m) => Math.round(m.getBoundingClientRect().left)),
      };
      probe.remove();
      return out;
    });
    // 2em of the shadow tree's 10.5pt ≈ 28px; assert the BOX, not the px.
    check('modal pane: the paragraph-indent box is a real 2em inline-block',
      paneMarkers.display === 'inline-block' && paneMarkers.width > 20,
      JSON.stringify(paneMarkers));
    check('modal pane: § stays flush and ¶ sits one indent in',
      paneMarkers.glyphs.join('') === '§¶'
      && paneMarkers.xs[1] - paneMarkers.xs[0] > 20,
      JSON.stringify(paneMarkers));

    check('no page errors', errs.length === 0, errs.join('; '));
  } finally {
    // Remove the suggestion so the next test starts clean.
    try {
      const csrf = await page.evaluate(() => sessionStorage.getItem('csrf_token'));
      const id = await page.evaluate(() => {
        const s = Array.from(document.querySelectorAll('.sentence'))
          .find(x => /Part 1|Chapter 1/.test(x.textContent));
        return s ? s.dataset.sentenceId : null;
      });
      if (id) {
        await page.evaluate(async ({ id, csrf }) => {
          await fetch(`api/sentences/${id}/suggestion`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
        }, { id, csrf });
      }
    } catch (e) { /* best effort */ }
    await cleanupTestAnnotations();
    await browser.close();
  }

  console.log(failed === 0 ? '\n✅ Test passed' : `\n❌ ${failed} check(s) failed`);
  process.exit(failed === 0 ? 0 : 1);
})().catch(err => { console.error('Test crashed:', err); process.exit(1); });
