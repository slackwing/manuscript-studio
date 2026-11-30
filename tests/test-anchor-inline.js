/**
 * Leading block anchor → ⚓ in the LEFT MARGIN, aligned to its paragraph, with
 * the paragraph keeping its normal indent (read-only: renderSentencesToHTML on
 * a synthetic sentence; nothing persisted).
 */
const { chromium } = require('playwright');
const { TEST_URL, loginAsTestUser,
  waitForPagination,
} = require('./test-utils');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  let failed = false;
  const check = (name, ok, extra) => {
    console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
    if (!ok) failed = true;
  };

  await loginAsTestUser(page);
  await page.goto(TEST_URL);
  await waitForPagination(page);

  const render = (sentences, sug) => page.evaluate(({ sentences, sug }) => {
    const R = window.WriteSysRenderer;
    const prev = window.WriteSysSuggestions.bySentenceId;
    const prevRender = window.WriteSysSuggestions.renderBySentenceId;
    window.WriteSysSuggestions.bySentenceId = sug;
    window.WriteSysSuggestions.renderBySentenceId = sug; // v3 render map
    const html = window.WriteSysRenderHTML.renderSentencesToHTML(sentences);
    window.WriteSysSuggestions.bySentenceId = prev;
    window.WriteSysSuggestions.renderBySentenceId = prevRender;
    return html;
  }, { sentences, sug });

  // Case 1: flush leading anchor (no preceding paragraph marker) is a
  // MID-PARAGRAPH start: since 2026-11-28 its ⚓ rides the LEFT MARGIN at
  // its own line (cmd-anchor-margin-inline), not in the prose — Andrew:
  // "like with block anchors rather than between the sentences".
  {
    const id = 'syn-flush';
    const html = await render([{ id, text: 'We probably recounted tales.' }],
      { [id]: '&anchor{The cobalt night} We probably recounted tales.' });
    check('flush: ⚓ is a margin glyph at its line', /cmd-anchor-margin cmd-anchor-margin-inline/.test(html) && !/cmd-anchor-inline/.test(html), html.match(/<span class="cmd-anchor-glyph[^"]*"/)?.[0]);
    check('flush: the zero-width target stays inline', /inline-anchor/.test(html));
    check('flush: the label rides along for hover', /title="The cobalt night"/.test(html));
  }

  // Case 1b: the OUTLINE lists a slugless, labelled inline anchor like a block one.
  {
    const o = await page.evaluate(() => {
      const O = window.WriteSysOutline;
      const sentences = [{ id: 'o-ch', text: '&chapter#oc{1.}{One}' }, { id: 'o-s', text: 'First sentence. &anchor{The cobalt night} Second sentence.' }];
      const out = O.buildOutline(sentences, {}, window.WriteSysCommand);
      return out.top_chapters[0] && out.top_chapters[0].anchors.map((a) => [a.description, a.sentence_id]);
    });
    check('outline: a labelled inline anchor without a slug lists under its chapter', JSON.stringify(o) === JSON.stringify([['The cobalt night', 'o-s']]), JSON.stringify(o));
    // An anchor right before a chapter heading introduces that chapter.
    const o2 = await page.evaluate(() => {
      const O = window.WriteSysOutline;
      const sentences = [
        { id: 'c4', text: '&chapter#c4{IV}{Four}' }, { id: 'p4', text: 'Prose of four.' },
        { id: 'an', text: '&anchor{The cobalt night.}' }, { id: 'c5', text: '&chapter#c5{V}{Five}' }, { id: 'p5', text: '\n\tProse of five.' },
        { id: 'tail', text: '&anchor{Tail anchor}' },
      ];
      const out = O.buildOutline(sentences, {}, window.WriteSysCommand);
      return out.top_chapters.map((c) => [c.label, c.anchors.map((a) => a.description)]);
    });
    check('outline: an anchor right before a chapter heading files under THAT chapter; a trailing one stays put',
      JSON.stringify(o2) === JSON.stringify([['IV', []], ['V', ['The cobalt night.', 'Tail anchor']]]), JSON.stringify(o2));
  }

  // Case 2: paragraph after a placeholder (\n\t marker) → indented AND margin.
  {
    const id = 'syn-indent';
    const html = await render([{ id, text: 'We probably recounted tales.' }],
      { [id]: '\n\t&anchor{The cobalt night} We probably recounted tales.' });
    check('indented: ⚓ in margin', /cmd-anchor-margin/.test(html));
    check('indented: paragraph is BOTH indented and has-anchor-margin',
      /<p class="[^"]*indented[^"]*has-anchor-margin|<p class="[^"]*has-anchor-margin[^"]*indented/.test(html),
      html.match(/<p class="[^"]*"/)?.[0]);
  }

  // Case 3: standalone anchor, no following prose → own quiet line (not margin).
  {
    const id = 'syn-standalone';
    const html = await render([{ id, text: 'placeholder' }],
      { [id]: '&anchor{Waypoint}' });
    check('standalone: renders a .cmd-anchor line', /<div class="cmd-anchor[ "]/.test(html));
    check('standalone: NOT a margin glyph', !/cmd-anchor-margin/.test(html));
  }

  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
