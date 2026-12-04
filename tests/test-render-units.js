/**
 * Render + suggestion pipeline units evaluated on the REAL book page
 * (CODE_REVIEW_AUG_2026.md §3.4 rows R1–R16, R19, R22, S1, S12, P4, D7).
 *
 * Pattern: like test-anchor-inline.js — load the app, then drive
 * renderSentencesToHTML / renderInlineCommand / etc. via page.evaluate on
 * SYNTHETIC sentences, temporarily swapping WriteSysSuggestions.bySentenceId
 * and restoring it. READ-ONLY against the fixture: no suggestion PUTs reach
 * the server (S12 stubs WriteSysHttp.put; everything else is local render).
 */
const { chromium } = require('playwright');
const path = require('path');
const { TEST_URL, loginAsTestUser, waitForPagination } = require('./test-utils');
const { suggestEditor } = require('./test-utils');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  let failed = false;
  const check = (name, ok, extra) => {
    console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
    if (!ok) failed = true;
  };

  await loginAsTestUser(page);
  await page.goto(TEST_URL);
  await waitForPagination(page);

  // Render synthetic sentences through the real pipeline with a temporary
  // suggestion map; the live map is restored before returning.
  const render = (sentences, sug = {}) => page.evaluate(({ sentences, sug }) => {
    const R = window.WriteSysRenderer;
    const S = window.WriteSysSuggestions;
    const prev = S.bySentenceId;
    const prevRender = S.renderBySentenceId;
    S.bySentenceId = sug;
    S.renderBySentenceId = sug; // v3 render map
    let html;
    try { html = window.WriteSysRenderHTML.renderSentencesToHTML(sentences); }
    finally { S.bySentenceId = prev; S.renderBySentenceId = prevRender; }
    return html;
  }, { sentences, sug });

  // ---- R1: paragraph grouping ------------------------------------------
  {
    const html = await render([
      { id: 'r1a', text: 'One.' }, { id: 'r1b', text: 'Two.' },
      { id: 'r1c', text: '\n\tThree.' }, { id: 'r1d', text: '\n\nFour.' },
    ]);
    const paras = html.split('\n');
    check('R1: no-marker sentences join one <p> (separator-span joined — bare spaces die in pagination)',
      paras[0] === '<p><span class="sentence" data-sentence-id="r1a">One.</span><span class="sent-sp"> </span><span class="sentence" data-sentence-id="r1b">Two.</span></p>', paras[0]);
    check('R1: \\n\\t opens an indented paragraph, marker stripped from text',
      paras[1] === '<p class="indented"><span class="sentence" data-sentence-id="r1c">Three.</span></p>', paras[1]);
    check('R1: \\n\\n opens a section-break paragraph',
      paras[2] === '<p class="section-break"><span class="sentence" data-sentence-id="r1d">Four.</span></p>', paras[2]);
  }

  // ---- R2: delete proposal renders committed text struck ----------------
  {
    const html = await render([{ id: 'r2', text: 'Keep me.' }], { r2: '' });
    check('R2: empty suggestion → suggested-delete class',
      /class="sentence has-suggestion suggested-delete"/.test(html), html);
    check('R2: committed text still visible (not blank)', html.includes('Keep me.'), html);
    // A delete proposal on a paragraph LEADER keeps its paragraph: the
    // break still renders, the struck text at its head, and the rest of
    // the old paragraph follows in that same <p> — the removal shows in
    // place, never pre-joined onto the previous paragraph (2026-11-09; it
    // used to "preview the join"). The break itself stays — the push hands
    // it to the next sentence (carryBreaks, 2026-12-04) — so no struck ¶.
    const lead = await render([
      { id: 'r2a', text: 'Before.' },
      { id: 'r2b', text: '\n\tGone leader.' },
      { id: 'r2c', text: 'Stays.' },
    ], { r2b: '' });
    const leadParas = lead.split('\n');
    check('R2: deleted ¶-leader still opens <p class="indented"> (two paragraphs)',
      leadParas.length === 2 && leadParas[1].startsWith('<p class="indented">'), lead);
    check('R2: no struck ¶ — the break survives on the next sentence (2026-12-04)',
      leadParas[1].startsWith('<p class="indented"><span class="sentence has-suggestion suggested-delete" data-sentence-id="r2b">Gone leader.</span>'), lead);
    check('R2: the previous paragraph does not absorb it',
      leadParas[0] === '<p><span class="sentence" data-sentence-id="r2a">Before.</span></p>', lead);
    check('R2: the rest of the old paragraph follows in the same <p>',
      leadParas[1].endsWith('<span class="sentence" data-sentence-id="r2c">Stays.</span></p>'), lead);
    const secLead = await render([
      { id: 'r2d', text: 'Before.' }, { id: 'r2e', text: '\n\nGone section.' },
    ], { r2e: '' });
    check('R2: deleted §-leader still opens <p class="section-break"> behind a struck §',
      secLead.split('\n')[1] === '<p class="section-break"><span class="sentence has-suggestion suggested-delete" data-sentence-id="r2e"><span class="marker-removed">§</span>Gone section.</span></p>', secLead);
    // The WHOLE paragraph deleted: its break really goes — struck ¶.
    const whole = await render([
      { id: 'r2f', text: 'Before.' }, { id: 'r2g', text: '\n\tGone one.' },
      { id: 'r2h', text: 'Gone two.' }, { id: 'r2i', text: '\n\tNext.' },
    ], { r2g: '', r2h: '' });
    check('R2: a wholly deleted paragraph shows its struck ¶',
      whole.split('\n')[1].startsWith('<p class="indented"><span class="sentence has-suggestion suggested-delete" data-sentence-id="r2g"><span class="marker-removed">¶</span>Gone one.</span>'), whole);
    check('R2: …and the next paragraph keeps its own break',
      whole.split('\n')[2] === '<p class="indented"><span class="sentence" data-sentence-id="r2i">Next.</span></p>', whole);
    // A wholly deleted scene opener: its § passes to the next paragraph.
    const scene = await render([
      { id: 'r2j', text: 'Before.' }, { id: 'r2k', text: '\n\nGone scene opener.' },
      { id: 'r2l', text: '\n\tNext.' },
    ], { r2k: '' });
    check('R2: a deleted scene opener\'s § opens the next paragraph',
      scene.split('\n')[2] === '<p class="section-break"><span class="sentence" data-sentence-id="r2l">Next.</span></p>', scene);
    check('R2: …and is not struck (it survives)',
      !scene.includes('marker-removed'), scene);
  }

  // ---- R3: lone-prose diffs; multi-fragment doesn't ---------------------
  {
    const lone = await render([{ id: 'r3a', text: 'The red cat.' }], { r3a: 'The blue cat.' });
    check('R3: single-prose suggestion word-diffs',
      lone.includes('<del>red</del>') && lone.includes('<strong>blue</strong>'), lone);
    const multi = await render([{ id: 'r3b', text: 'Base.' }], { r3b: 'One.\n\nTwo.' });
    // 2026-08-24: an all-prose multi-paragraph rewrite collapses to ONE
    // whole-text diff (¶/§ preview inline) — the placed-region case.
    check('R3: multi-paragraph prose suggestion DOES word-diff now',
      multi.includes('<del>Base.</del>') && multi.includes('<strong>')
      && multi.includes('suggested-marker'), multi);
    check('R3: collapsed to a single has-suggestion span',
      (multi.match(/has-suggestion/g) || []).length === 1, multi);
    const cmdSug = await render([{ id: 'r3c', text: 'Base.' }], { r3c: '&title{X}' });
    check('R3: command-from-suggestion marked blue (cmd-suggested), no diff',
      cmdSug.includes('cmd-title cmd-suggested') && !cmdSug.includes('<del'), cmdSug);
    // A structural command riding along with ONE prose fragment no longer
    // suppresses the prose's word diff (2026-08-17 enhancement): the command
    // renders blue as before, the prose keeps green/red words.
    const anchored = await render(
      [{ id: 'r3d', text: 'One night five of us met.' }],
      { r3d: '&anchor{camp}\nOne night five of us gathered.' });
    check('R3: anchor+prose suggestion still word-diffs the prose',
      anchored.includes('<del>met.') && anchored.includes('<strong>gathered.'), anchored);
    check('R3: the riding anchor is marked suggested', /cmd-suggested/.test(anchored), anchored);
    // Two prose fragments (added paragraph break) still take the no-diff
    // path — there is no single sound baseline to diff each against.
    const twoProse = await render([{ id: 'r3e', text: 'Base.' }], { r3e: '&anchor{x}\nOne.\n\nTwo.' });
    check('R3: command + TWO prose fragments still does not diff',
      !twoProse.includes('<del'), twoProse);
  }

  // ---- R4: marker glyph diff (4 branches + integrated) ------------------
  {
    const g = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      return {
        added: window.WriteSysRenderHTML.markerGlyphDiff('', '\n\n'),
        removed: window.WriteSysRenderHTML.markerGlyphDiff('\n\n', ''),
        changed: window.WriteSysRenderHTML.markerGlyphDiff('\n\n', '\n\t'),
        same: window.WriteSysRenderHTML.markerGlyphDiff('\n\t', '\n\t'),
      };
    });
    check('R4: break added → green §', g.added === '<span class="marker-added">§</span>', g.added);
    check('R4: break removed → struck §', g.removed === '<span class="marker-removed">§</span>', g.removed);
    check('R4: type change → struck old + green new',
      g.changed === '<span class="marker-removed">§</span><span class="marker-added">¶</span>', g.changed);
    check('R4: unchanged → empty', g.same === '');
    const integ = await render([{ id: 'r4', text: 'Hello.' }], { r4: '\n\tHello.' });
    check('R4: integrated — added ¶ glyph rides the diffed span',
      integ.includes('marker-added">¶</span>') && /<p class="indented"/.test(integ), integ);
    // A REMOVED break shows in place: the paragraph still opens where it
    // did (committed class) with the struck ¶ at its head and its tail
    // sentences behind it — never a join onto the previous paragraph
    // (2026-11-09). A type change follows the suggestion's class.
    const gone = await render([
      { id: 'r4a', text: 'Before.' },
      { id: 'r4b', text: '\n\tHello.' },
      { id: 'r4c', text: 'After.' },
    ], { r4b: 'Hello.' });
    const goneParas = gone.split('\n');
    check('R4: removed ¶ still opens <p class="indented"> behind the struck glyph',
      goneParas.length === 2 && goneParas[1].startsWith('<p class="indented"><span class="sentence has-suggestion" data-sentence-id="r4b"><span class="marker-removed">¶</span>'), gone);
    check('R4: removed ¶ — the previous paragraph is untouched',
      goneParas[0] === '<p><span class="sentence" data-sentence-id="r4a">Before.</span></p>', gone);
    check('R4: removed ¶ — the paragraph tail stays with it',
      goneParas[1].endsWith('<span class="sentence" data-sentence-id="r4c">After.</span></p>'), gone);
    const typed = await render([{ id: 'r4d', text: '\n\tHello.' }], { r4d: '\n\nHello.' });
    check('R4: type change follows the suggestion (section-break): struck ¶ + green §',
      typed.startsWith('<p class="section-break"><span class="sentence has-suggestion" data-sentence-id="r4d"><span class="marker-removed">¶</span><span class="marker-added">§</span>'), typed);
  }

  // ---- R5: meta fragment hidden vs suggested ----------------------------
  {
    const quiet = await render([{ id: 'r5a', text: '&meta{chapter-align}{left}' }]);
    check('R5: unchanged &meta renders hidden', /<div class="cmd-meta" hidden>/.test(quiet), quiet);
    const loud = await render([{ id: 'r5b', text: '&meta{chapter-align}{left}' }],
      { r5b: '&meta{chapter-align}{center}' });
    check('R5: suggested &meta renders visible ⚙ marked cmd-suggested',
      loud.includes('cmd-meta cmd-suggested') && loud.includes('⚙') && !loud.includes('hidden'), loud);
  }

  // ---- R6: &end renders nothing in all three paths ----------------------
  {
    const blockPath = await render([{ id: 'r6a', text: '&end#reg' }]);
    check('R6: block &end sentence renders nothing at all', blockPath === '', JSON.stringify(blockPath));
    const fragPath = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderBlockCommandFrag({ kind: 'end', slug: 'x', args: [], raw: '&end#x' }, 'id1', false, ''));
    check('R6: renderBlockCommandFrag(end) → hidden cmd-end div',
      fragPath === '<div class="cmd-end" data-slug="x" hidden><span class="sentence" data-sentence-id="id1"></span></div>', fragPath);
    const inlinePath = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommand({ kind: 'end', slug: 'x', notes: '', args: [], raw: '&end#x' }));
    check('R6: renderInlineCommand(end) → invisible inline-end span',
      inlinePath === '<span class="inline-end" data-slug="x" aria-hidden="true"></span>', inlinePath);
    const mid = await render([{ id: 'r6b', text: 'before &end#x after' }]);
    check('R6: mid-text &end invisible but present as inline-end',
      mid.includes('inline-end') && mid.includes('before') && mid.includes('after') && !mid.includes('&amp;end'), mid);
    // Unknown commands (generic grammar): invisible by default, kind/args
    // preserved as data attributes for future tooling. (&marker is the
    // exception — a display type — so it's tested separately in R14.)
    const unk = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommand({ kind: 'widget', slug: '', notes: '', args: ['interesting'], raw: '&widget{interesting}', unknown: true }));
    check('R6: renderInlineCommand(unknown) → invisible inline-cmd span',
      unk === '<span class="inline-cmd" data-kind="widget" data-args="interesting" aria-hidden="true"></span>', unk);
    const midUnk = await render([{ id: 'r6c', text: 'before &widget{tag} after' }]);
    check('R6: mid-text unknown command invisible, no literal leaks',
      midUnk.includes('inline-cmd') && midUnk.includes('before') && midUnk.includes('after') && !midUnk.includes('&amp;widget'), midUnk);
    // &fix{…} is a DISPLAY command: contents render in place (with
    // emphasis), bold-purple span, no literal, no invisible span.
    const fix = await render([{ id: 'r6d', text: 'sound so far away, &fix{like an *echo* from another lifetime}.' }]);
    check('R6: &fix renders its prose bold-purple in place (emphasis intact)',
      fix.includes('<span class="cmd-fix" title="fix">like an <em>echo</em> from another lifetime</span>')
      && !fix.includes('&amp;fix') && !fix.includes('inline-cmd'), fix);
  }

  // ---- R7: placeholder block branches -----------------------------------
  {
    const invalid = await render([{ id: 'r7a', text: '&placeholder#p{bogus}' }]);
    check('R7: mis-syntaxed placeholder prints as literal prose',
      invalid.includes('&amp;placeholder#p{bogus}'), invalid);
    const paras = await render([{ id: 'r7b', text: '&placeholder#pp{paragraphs}{s}' }]);
    check('R7: paragraphs unit → blockHTML region',
      paras.includes('cmd-placeholder') && (paras.match(/<p/g) || []).length >= 2, paras.slice(0, 120));
    const line = await render([{ id: 'r7c', text: '&placeholder#ps{sentences}' }]);
    check('R7: sentences unit alone → one-run ph-line paragraph',
      /<p class="ph-line"/.test(line) && line.includes('class="ph"'), line.slice(0, 120));
    // Indent by context (PLACEHOLDER_PLAN.md v2): a flush placeholder after a
    // paragraph is a follower; after a heading it opens the section.
    const afterProse = await render([{ id: 'r7d1', text: 'A paragraph of prose.' }, { id: 'r7d2', text: '\n\n&placeholder{sentences}{s}' }]);
    check('R7: flush placeholder after prose → indented follower', /<p class="ph-line indented"/.test(afterProse), afterProse.slice(-160));
    const afterChapter = await render([{ id: 'r7e1', text: '&chapter{One}' }, { id: 'r7e2', text: '\n\n&placeholder{sentences}{s}' }]);
    check('R7: flush placeholder after a heading → opens the section (no indent)', /<p class="ph-line section-break"/.test(afterChapter), afterChapter.slice(-160));
    const blockAfterProse = await render([{ id: 'r7f1', text: 'A paragraph of prose.' }, { id: 'r7f2', text: '\n\n&placeholder{paragraphs}{s}' }]);
    check('R7: flush block placeholder after prose → first filler paragraph indented', /<div class="cmd-placeholder"><p class="indented">/.test(blockAfterProse), blockAfterProse.slice(-200));
    const explicitTab = await render([{ id: 'r7g1', text: '&chapter{One}' }, { id: 'r7g2', text: '\n\t&placeholder{sentences}{s}' }]);
    check('R7: an explicit \\n\\t placeholder stays indented even after a heading', /<p class="ph-line indented"/.test(explicitTab), explicitTab.slice(-160));
    const throughMeta = await render([{ id: 'r7h1', text: 'Prose.' }, { id: 'r7h2', text: '&meta{font}{Georgia}' }, { id: 'r7h3', text: '\n\n&placeholder{sentences}{s}' }]);
    check('R7: context looks through invisible &meta', /<p class="ph-line indented"/.test(throughMeta), throughMeta.slice(-160));
  }

  // ---- R8: carried marker strength --------------------------------------
  {
    const indent = await render([{ id: 'r8a', text: 'x' }], { r8a: '\n\n&sketch#ab{}\n\tPara' });
    check('R8: explicit \\n\\t indent beats carried \\n\\n section',
      /<p class="indented has-anchor-margin"/.test(indent) && !indent.includes('section-break'), indent);
    const carry = await render([
      { id: 'r8b', text: 'First.' }, { id: 'r8c', text: '\n\n&anchor#z{lbl}' }, { id: 'r8d', text: 'Prose.' },
    ]);
    check('R8: carried section marker sections the NEXT sentence (cross-sentence)',
      /<p class="section-break has-anchor-margin"/.test(carry), carry);
  }

  // ---- R9: margin-glyph attachment, 3 ways ------------------------------
  {
    // (a) glyphs open the NEXT paragraph (indent case covered in R8a): glyph
    // markup precedes the sentence span inside the same <p>.
    const a = await render([{ id: 'r9a', text: 'x' }], { r9a: '\n\t&anchor{L} Prose.' });
    check('R9a: glyph precedes the prose span at paragraph start',
      /has-anchor-margin"><span class="sentence cmd-anchor-glyph cmd-anchor-margin[^>]*>.*<span class="sentence has-suggestion"/.test(a), a);
    // (b) mid-flow: anchor between two same-paragraph sentences joins the
    // OPEN paragraph — never forces a break.
    const b = await render([
      { id: 'r9b1', text: 'First.' }, { id: 'r9b2', text: '&anchor#m{lbl}' }, { id: 'r9b3', text: 'Continues.' },
    ]);
    check('R9b: mid-flow glyph joins the open paragraph (exactly one <p>)',
      (b.match(/<p/g) || []).length === 1 && b.includes('data-slug="m"')
      && b.includes('has-anchor-margin') && b.indexOf('data-slug="m"') < b.indexOf('Continues.'), b);
    // (c) promoted glyph in the same piece that attaches mid-flow is
    // RE-QUEUED for the following paragraph (the :583 duplicated line).
    const c = await render([
      { id: 'r9c1', text: 'First.' }, { id: 'r9c2', text: '&anchor#g1{}' },
      { id: 'r9c3', text: 'tail prose.\n&anchor#g2{}' }, { id: 'r9c4', text: '\n\tNext para.' },
    ]);
    const paras = c.split('\n');
    check('R9c: pending glyph lands mid-flow, promoted glyph re-queued to next <p>',
      paras.length === 2 && paras[0].includes('data-slug="g1"') && !paras[0].includes('data-slug="g2"')
      && paras[1].includes('data-slug="g2"') && paras[1].includes('indented'), c);
  }

  // ---- R10: trailing-glyph promotion ------------------------------------
  {
    const multi = await render([
      { id: 'r10a', text: 'prose.\n&anchor#x1{}\n&anchor#x2{}' }, { id: 'r10b', text: '\n\tNext.' },
    ]);
    const p2 = multi.split('\n')[1] || '';
    check('R10: BOTH trailing anchors promote to the next paragraph',
      p2.includes('data-slug="x1"') && p2.includes('data-slug="x2"'), multi);
    check('R10: previous paragraph keeps no dangling glyph',
      !multi.split('\n')[0].includes('cmd-anchor-glyph'), multi);
    const endGone = await render([{ id: 'r10c', text: 'prose.\n&end#r' }]);
    check('R10: trailing &end just vanishes',
      endGone.includes('prose.') && !endGone.includes('end') && !endGone.includes('inline-end'), endGone);
    const refStays = await render([{ id: 'r10d', text: 'prose &reference#nowhere{see}' }]);
    check('R10: trailing &reference stays in the flow (never promoted)',
      refStays.includes('inline-ref broken') && refStays.includes('see'), refStays);
    const midText = await render([{ id: 'r10e', text: 'a &anchor#mid{} b' }]);
    check('R10: genuinely mid-text anchor rides the MARGIN at its line (2026-11-28), prose closes up',
      midText.includes('cmd-anchor-margin-inline') && !midText.includes('cmd-anchor-inline')
      && / b<\/span>/.test(midText), midText);
  }

  // ---- R11: orphan-glyph fallbacks --------------------------------------
  {
    const intoLast = await render([{ id: 'r11a', text: 'Prose.' }, { id: 'r11b', text: '&anchor#tail{lbl}' }]);
    check('R11: anchor after last prose unshifts into the last <p>',
      /<p class="has-anchor-margin"><span class="sentence cmd-anchor-glyph[^>]*data-slug="tail"/.test(intoLast), intoLast);
    // An anchor right BEFORE a chapter heading introduces what follows: its
    // ⚓ rides onto the new chapter's first paragraph (and the outline files
    // it under that chapter — 2026-11-28, one rule for page and nav).
    const beforeHeading = await render([{ id: 'r11d', text: 'Prose A.' }, { id: 'r11e', text: '&anchor{Cobalt}' }, { id: 'r11f', text: '&chapter#c5{V}{Five}' }, { id: 'r11g', text: '\n\tProse B.' }]);
    const hIdx = beforeHeading.indexOf('<h3'), bIdx = beforeHeading.indexOf('Prose B');
    const afterHeading = beforeHeading.slice(hIdx);
    check('R11: an anchor before a chapter heading rides onto the new chapter\'s first paragraph',
      hIdx > 0 && bIdx > hIdx && /has-anchor-margin/.test(afterHeading) && afterHeading.indexOf('cmd-anchor-glyph') < afterHeading.indexOf('Prose B') && !/cmd-anchor-glyph/.test(beforeHeading.slice(0, hIdx)), beforeHeading);

    // --- R14: a placeholder under a pending DELETION is struck but stays blue ---
    // (2026-11-28: it rendered plain blue — nothing said it was going. Deleted
    // prose goes red; a placeholder is a suggested command, and those read
    // blue, so: blue + line-through.)
    const delBlock = await render([{ id: 'r13a', text: 'Prose before.' }, { id: 'r13b', text: '\n\t&placeholder{paragraphs}{s}' }, { id: 'r13c', text: '\n\tProse after.' }], { r13b: '' });
    check('R14: deleted block placeholder: wrapper + every run carry suggested-delete',
      /cmd-placeholder cmd-suggested suggested-delete/.test(delBlock) && (delBlock.match(/sentence ph has-suggestion suggested-delete/g) || []).length === 2, delBlock);
    const delLine = await render([{ id: 'r13d', text: 'Prose before.' }, { id: 'r13e', text: '\n\t&placeholder{sentences}{s}' }], { r13e: '' });
    check('R14: deleted sentences-unit placeholder line carries suggested-delete',
      /ph-line[^"]*suggested-delete/.test(delLine) && /sentence has-suggestion suggested-delete/.test(delLine), delLine);
    const keptBlock = await render([{ id: 'r13f', text: 'Prose.' }, { id: 'r13g', text: '\n\t&placeholder{paragraphs}{s}' }], { r13g: '\n\t&placeholder{paragraphs}{m}' });
    check('R14: a changed (not deleted) placeholder is blue only — no suggested-delete', /cmd-suggested/.test(keptBlock) && !/suggested-delete/.test(keptBlock), keptBlock);
    const standalone = await render([{ id: 'r11c', text: '&anchor#only{lbl}' }]);
    check('R11: no prose anywhere → quiet standalone cmd-anchor line, non-margin',
      /<div class="cmd-anchor">/.test(standalone) && !standalone.includes('cmd-anchor-margin'), standalone);
  }

  // ---- R12: applyInlineFormatting segmentation --------------------------
  {
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      return {
        em: window.WriteSysRenderHTML.applyInlineFormatting('a *b* c'),
        esc: window.WriteSysRenderHTML.applyInlineFormatting('5 < 6 & "q"'),
        astral: window.WriteSysRenderHTML.applyInlineFormatting('\u{1D49C} *i* &reference#tgt-none{n} tail'),
        anchor: window.WriteSysRenderHTML.applyInlineFormatting('a &anchor#s{} b'),
      };
    });
    check('R12: *x* → <em>', out.em === 'a <em>b</em> c', out.em);
    check('R12: escapes entities', out.esc === '5 &lt; 6 &amp; &quot;q&quot;', out.esc);
    check('R12: multibyte offsets — text before/after command intact',
      out.astral.startsWith('\u{1D49C} <em>i</em> ') && out.astral.endsWith(' tail')
      && out.astral.includes('inline-ref broken'), out.astral);
    check('R12: inline anchor renders target + margin glyph',
      out.anchor.includes('inline-anchor') && out.anchor.includes('cmd-anchor-margin-inline'), out.anchor);
    // The suggest-edit panes (renderCommandsHTML → renderInlineCommandsInHtml
    // with inline:true) have no margin: the ⚓ rides in the prose there.
    const paneAnchor = await page.evaluate(() => ({
      pane: window.WriteSysRenderHTML.renderInlineCommandsInHtml('a &amp;anchor{Probe} b', { inline: true }),
      page: window.WriteSysRenderHTML.renderInlineCommandsInHtml('a &amp;anchor{Probe} b'),
    }));
    check('R12: in a pane (inline option) the anchor shows an in-prose ⚓ with its label; on the page the margin glyph',
      paneAnchor.pane.includes('cmd-anchor-inline') && !paneAnchor.pane.includes('cmd-anchor-margin') && paneAnchor.pane.includes('title="Probe"') && paneAnchor.pane.includes('⚓')
      && paneAnchor.page.includes('cmd-anchor-margin-inline'), JSON.stringify(paneAnchor));
  }

  // ---- R21: bold (**x** / __x__) everywhere the Markdown subset renders ---
  {
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      return {
        b: window.WriteSysRenderHTML.emphasize('a **b** c'), u: window.WriteSysRenderHTML.emphasize('a __b__ c'), nest: window.WriteSysRenderHTML.emphasize('*it **bold** it*'),
        triple: window.WriteSysRenderHTML.emphasize('***x***'), intra: window.WriteSysRenderHTML.emphasize('snake__case__name'), lone: window.WriteSysRenderHTML.emphasize('a ** b'),
        prose: window.WriteSysRenderHTML.applyInlineFormatting('He **left** and *stayed*.'),
      };
    });
    check('R21: **x** → <b>', out.b === 'a <b>b</b> c', out.b);
    check('R21: __x__ → <b>', out.u === 'a <b>b</b> c', out.u);
    check('R21: bold nests inside italics', out.nest === '<em>it <b>bold</b> it</em>', out.nest);
    check('R21: ***x*** → italic bold', out.triple === '<em><b>x</b></em>', out.triple);
    check('R21: intraword underscores untouched', out.intra === 'snake__case__name', out.intra);
    check('R21: unpaired ** untouched', out.lone === 'a ** b', out.lone);
    check('R21: prose path renders both', out.prose === 'He <b>left</b> and <em>stayed</em>.', out.prose);
    const fnB = await render([{ id: 'r21a', text: 'He left.&footnote{A **bold** note.} She stayed.' }]);
    check('R21: bold inside a footnote body', fnB.includes('data-fn-ordinal="0">A <b>bold</b> note.</span>'), fnB);
    const head = await render([{ id: 'r21b', text: '&chapter#b{The **Bold** One}' }]);
    check('R21: bold in a heading label', head.includes('The <b>Bold</b> One'), head);
    const fix = await render([{ id: 'r21c', text: 'x &fix{make it **pop**} y' }]);
    check('R21: bold inside &fix', fix.includes('make it <b>pop</b>'), fix);
    const sug = await render([{ id: 'r21d', text: 'He left the valley.' }], { r21d: 'He **left** the valley.' });
    check('R21: a suggestion bolding a word shows the ** reviewable in green with <b> straddling them',
      /\*\*<b><\/strong>left<strong class="md-marker"><\/b>\*\*/.test(sug), sug);
  }

  // ---- R13: renderInlineCommand all kinds -------------------------------
  {
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      window.WriteSysOutline = window.WriteSysOutline || {};
      const prevMap = window.WriteSysOutline.slugMap;
      window.WriteSysOutline.slugMap = { tgt: 'sent-9' };
      const r = {
        phValid: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'placeholder', slug: 'p', notes: '', args: ['sentences', 's'], raw: '&placeholder#p{sentences}{s}' }),
        phInvalid: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'placeholder', slug: 'p', notes: '', args: ['paragraphs'], raw: '&placeholder#p{paragraphs}' }),
        anchor: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'anchor', slug: 's', notes: '', args: [], raw: '&anchor#s{}' }),
        sketch: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'sketch', slug: 's', notes: '', args: [], raw: '&sketch#s{}' }),
        refOk: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'reference', slug: 'tgt', notes: 'see here', args: ['see here'], raw: '&reference#tgt{see here}' }),
        refBroken: window.WriteSysRenderHTML.renderInlineCommand({ kind: 'reference', slug: 'nope', notes: '', args: [], raw: '&reference#nope{}' }),
      };
      window.WriteSysOutline.slugMap = prevMap;
      return r;
    });
    check('R13: valid sentences-placeholder → ph run', out.phValid.includes('class="ph"'), out.phValid.slice(0, 80));
    check('R13: paragraphs-form riding inline → literal prose',
      out.phInvalid === '&amp;placeholder#p{paragraphs}', out.phInvalid);
    check('R13: inline anchor → ⚓ aria-label anchor',
      out.anchor.includes('⚓') && out.anchor.includes('aria-label="anchor"') && out.anchor.includes('inline-anchor'), out.anchor);
    check('R13: inline sketch → sketch glyph', out.sketch.includes('cmd-sketch-glyph') && out.sketch.includes('aria-label="sketch"'), out.sketch);
    check('R13: resolvable reference → link with target',
      out.refOk === '<a class="inline-ref" data-ref-target="sent-9" title="tgt">see here</a>', out.refOk);
    check('R13: dangling reference → broken marker with ↪ slug fallback',
      out.refBroken.includes('inline-ref broken') && out.refBroken.includes('↪ nope'), out.refBroken);
  }

  // ---- R14: renderInlineCommandsInHtml regex over escaped diff HTML -----
  {
    // Markers are visibility-gated (see-markers + display toggle); the
    // test user is author+editor, so flip the toggle for the battery.
    await page.evaluate(() => { window.WriteSysMarkerSymbols.display = true; });
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      window.WriteSysOutline = window.WriteSysOutline || {};
      const prevMap = window.WriteSysOutline.slugMap;
      window.WriteSysOutline.slugMap = { tgt: 'sent-9' };
      const r = {
        ref: window.WriteSysRenderHTML.renderInlineCommandsInHtml('foo &amp;reference#tgt{see} bar'),
        sketch: window.WriteSysRenderHTML.renderInlineCommandsInHtml('x &amp;sketch#ab{lbl} y'),
        legacySnippet: window.WriteSysRenderHTML.renderInlineCommandsInHtml('x &amp;snippet#ab{lbl} y'),
        straddle: window.WriteSysRenderHTML.renderInlineCommandsInHtml('x &amp;refer<del>ence#a{n}</del>'),
        end: window.WriteSysRenderHTML.renderInlineCommandsInHtml('x &amp;end#zz y'),
        ph: window.WriteSysRenderHTML.renderInlineCommandsInHtml('&amp;placeholder#p{sentences}{s}'),
        unkAdded: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;marker#interesting</strong> here'),
        unkRemoved: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <del>&amp;marker#interesting</del> here'),
        unkBrace: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was &amp;widget{interesting} here'),
        markerBrace: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was &amp;marker{interesting} here'),
        knownInDiff: window.WriteSysRenderHTML.renderInlineCommandsInHtml('<strong>&amp;end#zz</strong>'),
        fixInDiff: window.WriteSysRenderHTML.renderInlineCommandsInHtml('<strong>&amp;fix{keep this prose}</strong>'),
        blockMidProse: window.WriteSysRenderHTML.renderInlineCommandsInHtml('x &amp;title{The Fire} y'),
      };
      window.WriteSysOutline.slugMap = prevMap;
      return r;
    });
    check('R14: escaped reference token → link',
      out.ref.includes('<a class="inline-ref" data-ref-target="sent-9"') && out.ref.startsWith('foo '), out.ref);
    check('R14: sketch token → sketch glyph', out.sketch.includes('cmd-sketch-glyph'), out.sketch);
    check('R14: legacy snippet spelling → sketch kind (same glyph)', out.legacySnippet.includes('cmd-sketch-glyph'), out.legacySnippet);
    check('R14: token straddling a <del> boundary left as text',
      out.straddle === 'x &amp;refer<del>ence#a{n}</del>', out.straddle);
    check('R14: escaped &end#slug form → inline-end', out.end.includes('inline-end') && out.end.includes('data-slug="zz"'), out.end);
    check('R14: escaped placeholder → ph run', out.ph.includes('class="ph"'), out.ph.slice(0, 80));
    // The generic grammar in the diff stream — a suggested &marker must NOT
    // print its literal in green; an ADDED/REMOVED unknown shows the ◆ (the
    // diamond is the command, diff color says which way). Known kinds keep
    // their live rendering even in diffs. Unchanged unknowns stay invisible
    // — except &marker, the display type, which keeps its black diamond.
    // The diff diamond carries the marker's data-kind/data-slug plus
    // data-diff: the attention harvest reads a SUGGESTED marker off the
    // same attributes as a committed one (added fires, removed is skipped).
    check('R14: ADDED &marker → green-side diamond (SVG lozenge) with the raw as tooltip + marker data',
      out.unkAdded.includes('<strong><span class="cmd-diamond cmd-diamond-added" data-kind="marker" data-slug="interesting" data-diff="added" title="&amp;marker#interesting">')
      && out.unkAdded.includes('<svg') && !out.unkAdded.includes('&amp;marker#interesting<'), out.unkAdded);
    check('R14: REMOVED &marker → del-side diamond + data-diff="removed"',
      out.unkRemoved.includes('<del><span class="cmd-diamond cmd-diamond-removed" data-kind="marker" data-slug="interesting" data-diff="removed" title="&amp;marker#interesting">')
      && out.unkRemoved.includes('<svg'), out.unkRemoved);
    check('R14: unchanged unknown (outside del/strong) → invisible, args preserved',
      out.unkBrace.includes('inline-cmd') && out.unkBrace.includes('data-args="interesting"') && !out.unkBrace.includes('&amp;widget') && !out.unkBrace.includes('cmd-diamond'), out.unkBrace);
    check('R14: unchanged &marker → BLACK diamond (marker is a display type)',
      out.markerBrace.includes('cmd-diamond-marker') && out.markerBrace.includes('data-args="interesting"')
      && !/>[^<]*&amp;marker/.test(out.markerBrace) && !out.markerBrace.includes('cmd-diamond-added'), out.markerBrace);
    check('R14: KNOWN invisible kind (&end) in a diff keeps its usual render (no ◆)',
      out.knownInDiff.includes('inline-end') && !out.knownInDiff.includes('cmd-diamond'), out.knownInDiff);
    check('R14: &fix in a diff shows its prose (display command — never a ◆)',
      out.fixInDiff.includes('cmd-fix') && out.fixInDiff.includes('keep this prose')
      && !out.fixInDiff.includes('cmd-diamond'), out.fixInDiff);
    // WRAP case (the leak): a suggestion that wraps EXISTING words in a
    // multi-word command must not let the word-diff straddle the token —
    // commands are atomic diff tokens now.
    const wrapMk = await render(
      [{ id: 'r14w', text: 'sound so far away, like an echo.' }],
      { r14w: 'sound so far away, &marker{like an echo}.' });
    check('R14: wrapping words in &marker{…} → ◆, literal never leaks',
      wrapMk.includes('cmd-diamond-added') && !/>[^<]*&amp;marker/.test(wrapMk), wrapMk);
    // COMMITTED marker: the display type survives commit as a BLACK diamond
    // (every other unknown still renders as nothing once committed).
    // Visibility needs the see-markers action (test user is author+editor)
    // AND the display toggle — flip it on for these cases.
    await page.evaluate(() => { window.WriteSysMarkerSymbols.display = true; });
    const committedMk = await render(
      [{ id: 'r14c', text: 'sound so far away, &marker{like an echo}.' }]);
    check('R14: committed &marker → black diamond persists',
      committedMk.includes('cmd-diamond-marker') && !/>[^<]*&amp;marker/.test(committedMk), committedMk);
    // Both live spellings, both bare-#slug form: &mark#slug diamonds too.
    const committedBare = await render(
      [{ id: 'r14b', text: 'boarding his flight &mark#pressure with a plan.' }]);
    check('R14: committed bare-slug &mark#slug → black diamond (both spellings display)',
      committedBare.includes('cmd-diamond-marker') && committedBare.includes('data-slug="pressure"')
      && !/>[^<]*&amp;mark/.test(committedBare), committedBare);
    // {weak}/{strong} argument → data-weight (attention scales 70%/130%);
    // any other argument is a tag and gets no weight. Committed AND diff.
    const committedWeak = await render(
      [{ id: 'r14wk', text: 'boarding his flight &mark#pressure{weak} with a plan.' }]);
    check('R14: {weak} argument → data-weight="weak" beside the slug',
      committedWeak.includes('data-weight="weak"') && committedWeak.includes('data-slug="pressure"')
      && committedWeak.includes('cmd-diamond-marker'), committedWeak);
    const weightDiff = await page.evaluate(() => ({
      strong: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;marker#twist{strong}</strong> here'),
      tag: window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;marker#twist{note}</strong> here'),
    }));
    check('R14: {strong} rides into the diff diamond as data-weight="strong"',
      weightDiff.strong.includes('data-weight="strong"') && weightDiff.strong.includes('cmd-diamond-added'), weightDiff.strong);
    check('R14: an unrelated argument carries no data-weight',
      !weightDiff.tag.includes('data-weight') && weightDiff.tag.includes('data-args="note"'), weightDiff.tag);
    // Custom marker symbols (settings "Markers"): a mapped slug wears its
    // shape — committed AND in diffs; unmapped slugs keep the diamond.
    await page.evaluate(() => { window.WriteSysMarkerSymbols.map = { weird: { symbol: 'triangle-down', attention: 0 } }; });
    const TRI = 'M0 2.5h9L4.5 11.5z';
    const mapped = await render([{ id: 'r14m', text: 'so odd &marker#weird it was.' }]);
    check('R14: mapped slug → custom shape (triangle-down path)',
      mapped.includes(TRI) && mapped.includes('cmd-diamond-marker'), mapped);
    const unmapped = await render([{ id: 'r14n', text: 'so odd &marker#normal it was.' }]);
    check('R14: unmapped slug wears the ※ default (2026-09-09: one default everywhere)',
      unmapped.includes('M1.7 3.7') && !unmapped.includes(TRI), unmapped);
    const mappedDiff = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;marker#weird</strong> here'));
    check('R14: mapped slug keeps its shape in a diff (green triangle)',
      mappedDiff.includes('cmd-diamond-added') && mappedDiff.includes(TRI), mappedDiff);
    await page.evaluate(() => { window.WriteSysMarkerSymbols.map = {}; });
    // Non-marker unknowns in diffs wear the ※ reference mark (2026-09-09:
    // the diamond belongs to markers now).
    const refMark = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;widget{x}</strong> here'));
    check('R14: added non-marker unknown → ※ reference mark',
      refMark.includes('cmd-diamond-added') && refMark.includes('M1.7 3.7'), refMark);
    // VISIBILITY GATES. Toggle off (the new-user default): committed
    // markers vanish into the invisible span.
    await page.evaluate(() => { window.WriteSysMarkerSymbols.display = false; });
    const toggledOff = await render(
      [{ id: 'r14g', text: 'sound so far away, &marker{like an echo}.' }]);
    check('R14: display toggle off → committed marker renders invisible',
      toggledOff.includes('inline-cmd') && !toggledOff.includes('cmd-diamond-marker'), toggledOff);
    await page.evaluate(() => { window.WriteSysMarkerSymbols.display = true; });
    // Role gates: without see-markers no committed glyph; without
    // manage-suggestions a diff leaves NO trace of the command.
    await page.evaluate(() => {
      window.__savedSession = window.currentSession;
      window.currentSession = { accessible_manuscripts: [{ manuscript_id: 1, actions: ['see-manuscript'] }] };
    });
    const noRole = await render(
      [{ id: 'r14h', text: 'sound so far away, &marker{like an echo}.' }]);
    check('R14: no see-markers action → committed marker invisible',
      noRole.includes('inline-cmd') && !noRole.includes('cmd-diamond-marker'), noRole);
    const noRoleDiff = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;marker#interesting</strong> here'));
    // A marker keeps an INVISIBLE data span (the attention envelope of an
    // alpha-reader must follow the suggested text); every other unknown
    // leaves nothing at all.
    check('R14: no manage-suggestions → suggested marker shows no glyph, keeps its data span',
      !noRoleDiff.includes('cmd-diamond') && !noRoleDiff.includes('<svg')
      && noRoleDiff === 'was <strong><span class="inline-cmd" data-kind="marker" data-slug="interesting" data-diff="added" aria-hidden="true"></span></strong> here',
      noRoleDiff);
    const noRoleDiffUnk = await page.evaluate(() =>
      window.WriteSysRenderHTML.renderInlineCommandsInHtml('was <strong>&amp;widget{x}</strong> here'));
    check('R14: no manage-suggestions → non-marker unknown leaves no trace',
      noRoleDiffUnk === 'was <strong></strong> here', noRoleDiffUnk);
    await page.evaluate(() => { window.currentSession = window.__savedSession; });
    // &fix CONTENT-level diff (the weird-by-design rules, 2026-09-07):
    // wrapping unchanged words → NO strike/repeat: purple ◆ at the wrap
    // point + the words in bold purple, nothing red, nothing green.
    const wrapFix = await render(
      [{ id: 'r14x', text: 'sound so far away, like an echo.' }],
      { r14x: 'sound so far away, &fix{like an echo}.' });
    check('R14: wrapping unchanged words in &fix → purple ◆ + purple words, NO strike',
      wrapFix.includes('cmd-diamond-fixadd')
      && wrapFix.includes('<span class="cmd-fix">like an echo</span>')
      && !wrapFix.includes('<del>') && !wrapFix.includes('&amp;fix'), wrapFix);
    // Words edited INSIDE the wrap: the word diff overrides the purple —
    // removed red, added green, untouched words purple.
    const wrapEdit = await render(
      [{ id: 'r14y', text: 'sound so far away, like an echo.' }],
      { r14y: 'sound so far away, &fix{like a loud echo}.' });
    check('R14: edits inside &fix → red/green word diff over purple rest',
      wrapEdit.includes('cmd-diamond-fixadd') && wrapEdit.includes('<del>')
      && wrapEdit.includes('<strong>') && wrapEdit.includes('cmd-fix'), wrapEdit);
    // UNWRAPPING: red ◆ at the removal point, surviving words plain black.
    const unwrapFix = await render(
      [{ id: 'r14z', text: 'sound so far away, &fix{like an echo}.' }],
      { r14z: 'sound so far away, like an echo.' });
    check('R14: removing &fix → red ◆, words back to plain (no purple, no strike)',
      unwrapFix.includes('cmd-diamond-fixrem')
      && !unwrapFix.includes('cmd-fix"') && !unwrapFix.includes('<del>'), unwrapFix);
    // PERSISTENT wrapper (fix on both sides, other words edited): purple
    // stays, no diamonds.
    const persistFix = await render(
      [{ id: 'r14p', text: 'It began &fix{like an echo} at dawn.' }],
      { r14p: 'It started &fix{like an echo} at dawn.' });
    check('R14: persistent &fix → purple content, no diamonds, normal diff elsewhere',
      persistFix.includes('<span class="cmd-fix">like an echo</span>')
      && !persistFix.includes('cmd-diamond') && persistFix.includes('<del>began'), persistFix);
    check('R14: KNOWN block kind mid-prose stays literal (no inline renderer for it)',
      out.blockMidProse === 'x &amp;title{The Fire} y', out.blockMidProse);
  }

  // ---- R15: applyEffectiveSettings overlay ------------------------------
  {
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      const S = window.WriteSysSuggestions;
      const prevSent = R.currentSentences;
      const prevSug = S.bySentenceId;
      const read = () => ({
        chapter: document.body.getAttribute('data-chapter-align'),
        font: document.documentElement.style.getPropertyValue('--book-font') || null,
      });
      const r = {};
      try {
        R.currentSentences = [{ id: 'm1', text: '&meta{chapter-align}{left}' },
                              { id: 'm2', text: '&meta{font}{Baskerville}' }];
        S.bySentenceId = {};
        S.renderBySentenceId = {}; // v3: settings overlay reads the render map
        R.applyEffectiveSettings();
        r.committed = read();
        S.bySentenceId = { m1: '&meta{chapter-align}{center}' };
        S.renderBySentenceId = { m1: '&meta{chapter-align}{center}' };
        R.applyEffectiveSettings();
        r.suggested = read();
        S.bySentenceId = { m1: '', m2: '' }; // suggested removal of both metas
        S.renderBySentenceId = { m1: '', m2: '' };
        R.applyEffectiveSettings();
        r.removed = read();
      } finally {
        R.currentSentences = prevSent;
        S.bySentenceId = prevSug;
        S.renderBySentenceId = prevSug || {};
        R.applyEffectiveSettings(); // restore the real fixture settings
      }
      return r;
    });
    check('R15: committed &meta lands on body/documentElement',
      out.committed.chapter === 'left' && out.committed.font === 'Baskerville', JSON.stringify(out.committed));
    check('R15: suggested &meta wins over committed', out.suggested.chapter === 'center', JSON.stringify(out.suggested));
    check('R15: suggested removal drops attr and custom property',
      out.removed.chapter === null && out.removed.font === null, JSON.stringify(out.removed));
  }

  // ---- S1: loadForMigration map + failure -------------------------------
  {
    const out = await page.evaluate(async () => {
      const S = window.WriteSysSuggestions;
      const prevGet = window.WriteSysHttp.get;
      const prevMap = S.bySentenceId;
      const r = {};
      try {
        S.bySentenceId = { pre: 'x' };
        await S.loadForMigration(null);
        r.nullIdKeepsMap = JSON.stringify(S.bySentenceId);
        window.WriteSysHttp.get = async () => ({ viewer: 'unit', suggestions: [
          { sentence_id: 's1', user_id: 'unit', text: 't1' },
          { sentence_id: 's2', user_id: 'unit', text: '' }] });
        await S.loadForMigration(42);
        r.map = JSON.stringify(S.bySentenceId);
        window.WriteSysHttp.get = async () => { throw new Error('boom'); };
        await S.loadForMigration(42);
        r.afterFailure = JSON.stringify(S.bySentenceId);
        r.failedRefreshFlag = !!S.loadFailed;
        await S.loadForMigration(43);
        r.afterFirstFailure = JSON.stringify(S.bySentenceId);
        r.failedFirstFlag = !!S.loadFailed;
        window.WriteSysHttp.get = async () => ({}); // no suggestions field
        await S.loadForMigration(42);
        r.noField = JSON.stringify(S.bySentenceId);
        r.flagCleared = !S.loadFailed;
      } finally {
        window.WriteSysHttp.get = prevGet;
        S.rows = [];
        S.rebuildMaps();
        S.bySentenceId = prevMap;
        S.loadFailed = false;
      }
      return r;
    });
    check('S1: falsy migration id leaves the map untouched', out.nullIdKeepsMap === '{"pre":"x"}', out.nullIdKeepsMap);
    check('S1: response keyed into sentence_id → text map (empty text kept)',
      out.map === '{"s1":"t1","s2":""}', out.map);
    check('S1: a failed REFRESH (same migration) keeps the loaded map', out.afterFailure === '{"s1":"t1","s2":""}' && !out.failedRefreshFlag, out.afterFailure);
    check('S1: a failed FIRST load (new migration) → empty map, store marked failed', out.afterFirstFailure === '{}' && out.failedFirstFlag, out.afterFirstFailure);
    check('S1: missing suggestions field → empty map, failure cleared', out.noField === '{}' && out.flagCleared, out.noField);
  }

  // ---- S2: winner selection — rejected never renders; accepted wins ------
  {
    const out = await page.evaluate(() => {
      const S = window.WriteSysSuggestions;
      const prev = { rows: S.rows, viewer: S.viewer, rank: S.peopleRank };
      const r = {};
      try {
        S.viewer = 'me';
        S.peopleRank = { alice: 0, me: 1, zed: 2 };
        // Own rejected suggestion: nothing renders (no owner exception).
        S.rows = [{ sentence_id: 'w1', user_id: 'me', text: 'M', review_status: 'rejected', stale: false }];
        S.rebuildMaps();
        r.ownRejectedHidden = !('w1' in S.renderRowBySentence);
        // A rejected suggestion loses to ANY live one, rank regardless.
        S.rows = [
          { sentence_id: 'w1', user_id: 'alice', text: 'A', review_status: 'rejected', stale: false },
          { sentence_id: 'w1', user_id: 'zed', text: 'Z', review_status: null, stale: false },
        ];
        S.rebuildMaps();
        r.rejectedLoses = S.renderRowBySentence.w1 && S.renderRowBySentence.w1.user_id === 'zed';
        // Accepted beats a better People rank.
        S.rows = [
          { sentence_id: 'w1', user_id: 'alice', text: 'A', review_status: null, stale: false },
          { sentence_id: 'w1', user_id: 'zed', text: 'Z', review_status: 'accepted', stale: false },
        ];
        S.rebuildMaps();
        r.acceptedWins = S.renderRowBySentence.w1 && S.renderRowBySentence.w1.user_id === 'zed';
        // No verdicts: People order picks.
        S.rows = [
          { sentence_id: 'w1', user_id: 'zed', text: 'Z', review_status: null, stale: false },
          { sentence_id: 'w1', user_id: 'alice', text: 'A', review_status: null, stale: false },
        ];
        S.rebuildMaps();
        r.rankPicks = S.renderRowBySentence.w1 && S.renderRowBySentence.w1.user_id === 'alice';
        // suggestedOrder = the ✓✗ counter's exact sentence set: rejected-only
        // and stale-only sentences STAY in the tour (they don't render in
        // the manuscript, but the flip-through must reach them — the counter
        // counts them). 'pending' = not fully reviewed, stale included.
        const R = window.WriteSysRenderer;
        const real = R.currentSentences.slice(0, 2).map(x => x.id);
        if (real.length === 2) {
          S.rows = [
            { sentence_id: real[0], user_id: 'me', text: 'M', review_status: 'rejected', stale: false },
            { sentence_id: real[1], user_id: 'me', text: 'N', review_status: null, stale: true },
          ];
          S.rebuildMaps();
          const order = S.suggestedOrder();
          const pending = S.suggestedOrder('pending');
          r.orderHasRejectedOnly = order.includes(real[0]);
          r.orderHasStaleOnly = order.includes(real[1]);
          r.pendingSkipsVerdicted = !pending.includes(real[0]);
          r.pendingHasStalePending = pending.includes(real[1]);
        }
      } finally {
        S.rows = prev.rows; S.viewer = prev.viewer; S.peopleRank = prev.rank;
        S.rebuildMaps();
      }
      return r;
    });
    check('S2: own rejected suggestion never renders', out.ownRejectedHidden);
    check('S2: rejected loses to any live suggestion', out.rejectedLoses);
    check('S2: accepted wins over People rank', out.acceptedWins);
    check('S2: no verdicts → People order picks', out.rankPicks);
    check('S2: rejected-only sentence stays in the nav space (counter parity)', out.orderHasRejectedOnly);
    check('S2: stale-only sentence stays in the nav space', out.orderHasStaleOnly);
    check('S2: pending filter skips fully-verdicted sentences', out.pendingSkipsVerdicted);
    check('S2: pending filter reaches stale pending edits', out.pendingHasStalePending);
  }

  // ---- S3: review button — ✓✗ pair, SENTENCE-level reviewed/total;
  // acceptedCount counts only PUSHABLE acceptances (fully-reviewed
  // sentences), mirroring the server's push gate. ------------------------
  {
    const out = await page.evaluate(() => {
      const S = window.WriteSysSuggestions;
      const P = window.WriteSysPush;
      const prev = { rows: S.rows, canReview: S.canReview, viewer: S.viewer };
      const r = {};
      try {
        S.viewer = S.viewer || 'unit';
        S.canReview = true;
        S.rows = [
          // w1: fully reviewed (accepted mine + rejected other) → pushable
          { sentence_id: 'w1', user_id: S.viewer, text: 'a', review_status: 'accepted', stale: false },
          { sentence_id: 'w1', user_id: 'someone-else', text: 'b', review_status: 'rejected', stale: false },
          // w2: accepted BUT an unreviewed sibling → pending, not pushable
          { sentence_id: 'w2', user_id: S.viewer, text: 'c', review_status: 'accepted', stale: false },
          { sentence_id: 'w2', user_id: 'someone-else', text: 'd', review_status: null, stale: false },
          // w3: sole pending
          { sentence_id: 'w3', user_id: S.viewer, text: 'e', review_status: null, stale: false },
        ];
        S.rebuildMaps();
        r.sentences = S.reviewedSentences();
        r.accOwn = S.acceptedCount('own');
        r.accAll = S.acceptedCount('all');
        P.refresh();
        const btn = document.getElementById('accept-btn');
        r.count = btn && btn.querySelector('.mc-count') ? btn.querySelector('.mc-count').textContent : null;
        r.greens = btn ? btn.querySelectorAll('path[stroke="#2e7d32"]').length : -1;
        r.reds = btn ? btn.querySelectorAll('path[stroke="#b03030"]').length : -1;
      } finally {
        S.rows = prev.rows; S.canReview = prev.canReview; S.viewer = prev.viewer;
        S.rebuildMaps();
        P.refresh();
      }
      return r;
    });
    check('S3: reviewedSentences counts fully-reviewed sentences only',
      out.sentences.reviewed === 1 && out.sentences.total === 3, JSON.stringify(out.sentences));
    check('S3: acceptedCount skips sentences with pending siblings',
      out.accOwn === 1 && out.accAll === 1, `own=${out.accOwn} all=${out.accAll}`);
    check('S3: button counter reads reviewedSentences/total', out.count === '1/3', String(out.count));
    check('S3: icon is ONE green check + ONE red x', out.greens === 1 && out.reds === 1, JSON.stringify(out));
  }

  // ---- R16: patchSentenceInPlace guards ---------------------------------
  // Uses a REAL rendered sentence; suggestions are set only in the local map
  // (never PUT) and removed again, with a final restoring patch.
  {
    const simple = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      for (const s of R.currentSentences || []) {
        if (s.text.includes('&') || s.text.includes('*') || /['"]/.test(s.text)) continue;
        const spans = document.querySelectorAll(
          `.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(s.id)}"]`);
        if (spans.length === 1 && spans[0].closest('p')) return { id: s.id, text: s.text };
      }
      return null;
    });
    check('R16: found a simple single-span fixture sentence', !!simple);
    if (simple) {
      const out = await page.evaluate(({ id }) => {
        const R = window.WriteSysRenderer;
        const S = window.WriteSysSuggestions;
        const span = () => document.querySelector(
          `.pagedjs_pages .sentence[data-sentence-id="${CSS.escape(id)}"]`);
        const committedHTML = span().innerHTML;
        const r = {};
        const base = R.sentenceMap[id];
        // Success: local suggestion → patch applies diff markup in place.
        S.bySentenceId[id] = base + ' EDITEDWORD';
        S.renderBySentenceId[id] = base + ' EDITEDWORD'; // v3 render map
        r.patched = R.patchSentenceInPlace(id);
        r.patchedHTML = span().innerHTML;
        r.patchedClass = span().className;
        // Restore: remove the suggestion, patch again → committed markup back.
        delete S.bySentenceId[id];
        delete S.renderBySentenceId[id];
        r.restored = R.patchSentenceInPlace(id);
        r.restoredHTML = span().innerHTML;
        r.restoredClass = span().className;
        r.committedHTML = committedHTML;
        // Refusal: unknown id (zero spans).
        r.unknown = R.patchSentenceInPlace('no-such-sentence-id');
        // Multi-PARAGRAPH prose suggestion: collapses to one diffable span
        // (2026-08-24) — patches in place with the ¶/§ inline preview.
        S.bySentenceId[id] = 'Alpha.\n\nBeta.';
        S.renderBySentenceId[id] = 'Alpha.\n\nBeta.';
        r.multi = R.patchSentenceInPlace(id);
        r.multiHTML = span().innerHTML;
        delete S.bySentenceId[id];
        delete S.renderBySentenceId[id];
        R.patchSentenceInPlace(id); // back to committed before the next probe
        // Refusal: structural (non-<p>) suggestion → DOM untouched.
        S.bySentenceId[id] = '&title{Synthetic}';
        S.renderBySentenceId[id] = '&title{Synthetic}';
        r.structural = R.patchSentenceInPlace(id);
        r.structuralHTML = span().innerHTML;
        delete S.bySentenceId[id];
        delete S.renderBySentenceId[id];
        return r;
      }, { id: simple.id });
      check('R16: simple suggestion patches in place (true)',
        out.patched === true && out.patchedHTML.includes('<strong>')
        && out.patchedClass.includes('has-suggestion'), out.patchedClass);
      check('R16: removing the suggestion patches back to committed markup',
        out.restored === true && !out.restoredHTML.includes('<strong>')
        && !out.restoredClass.includes('has-suggestion'), out.restoredHTML.slice(0, 80));
      check('R16: unknown id refused', out.unknown === false);
      check('R16: multi-paragraph prose suggestion patches in place (diff + ¶ preview)',
        out.multi === true && out.multiHTML.includes('<strong>')
        && out.multiHTML.includes('suggested-marker'), (out.multiHTML || '').slice(0, 80));
      check('R16: structural (non-p) suggestion refused, DOM untouched',
        out.structural === false && out.structuralHTML === out.restoredHTML);
    }

    // ---- S12: modal save mirrors the server's delete-collapse ------------
    // WriteSysHttp.put is stubbed, so no PUT ever reaches the server; the
    // local bySentenceId mirror is what we're testing (suggestions.js:244–248).
    if (simple) {
      await page.evaluate(({ id }) => {
        window.__putCount = 0;
        window.__realPut = window.WriteSysHttp.put;
        window.WriteSysHttp.put = async () => { window.__putCount++; return null; };
        localStorage.removeItem(`ms-draft-suggest-${id}`);
        window.WriteSysSuggestions.openModal(id);
      }, { id: simple.id });
      await page.waitForSelector('#suggestion-modal');
      await (await suggestEditor(page)).fill(simple.text + ' PLUSEDIT');
      await page.waitForFunction(({ id, want }) =>
        window.WriteSysSuggestions.bySentenceId[id] === want,
        { id: simple.id, want: simple.text + ' PLUSEDIT' }, { timeout: 10000 });
      check('S12: differing text saved into the local suggestion map', true);
      await (await suggestEditor(page)).fill(simple.text);
      await page.waitForFunction(({ id }) =>
        window.WriteSysSuggestions.bySentenceId[id] === undefined,
        { id: simple.id }, { timeout: 10000 });
      check('S12: text == original collapses to a local delete', true);
      const puts = await page.evaluate(() => window.__putCount);
      check('S12: both saves went through the stub (server untouched)', puts >= 2, `puts=${puts}`);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('suggestion-modal'), null, { timeout: 10000 });
      check('S12: modal closes clean with no net change (no re-render needed)', true);
      await page.evaluate(({ id }) => {
        window.WriteSysHttp.put = window.__realPut;
        delete window.__realPut;
        localStorage.removeItem(`ms-draft-suggest-${id}`);
      }, { id: simple.id });
    }
  }

  // ---- R22: info-line format --------------------------------------------
  {
    const out = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      const el = document.getElementById('mc-info');
      const prev = el.textContent;
      const r = {};
      R.renderInfoLine({ processed_at: '2026-08-01T15:30:00Z', commit_hash: 'abcdef1234', word_count: 12345 });
      r.full = el.textContent;
      R.renderInfoLine({ processed_at: '2026-08-01T15:30:00Z', commit_hash: 'abcdef1234' });
      r.noCount = el.textContent;
      R.renderInfoLine(null);
      r.cleared = el.textContent;
      el.textContent = prev; // restore
      return r;
    });
    check('R22: "Updated <ts> · <short7>" shape (word count lives in Statistics)',
      /^Updated [^·]+ · abcdef1$/.test(out.full), out.full);
    check('R22: no word count in the info line', !/words/.test(out.full), out.full);
    check('R22: missing commit still renders Updated', /· abcdef1$/.test(out.noCount), out.noCount);
    check('R22: null migration clears the line', out.cleared === '');
  }

  // ---- D7: range-delete orderedIds field contract ----------------------
  {
    const out = await page.evaluate(() => {
      const RD = window.WriteSysRangeDelete;
      const R = window.WriteSysRenderer;
      const prev = R.currentSentences;
      const r = {};
      try {
        // PINNED (review D7): orderedIds maps `s.sentence_id || s.id` — the
        // sentence_id fallback wins over id when both are present. The fix
        // phase may remove the fallback (renderer rows only carry `id`);
        // update this pin then.
        R.currentSentences = [{ sentence_id: 'sid-1' }, { id: 'id-2' }, { sentence_id: 'sid-3', id: 'shadowed' }];
        r.mixed = JSON.stringify(RD.orderedIds());
        R.currentSentences = null;
        r.absent = JSON.stringify(RD.orderedIds());
      } finally {
        R.currentSentences = prev;
      }
      return r;
    });
    check('D7: sentence_id preferred, id fallback honored (pinned contract)',
      out.mixed === '["sid-1","id-2","sid-3"]', out.mixed);
    check('D7: missing sentence list → empty array', out.absent === '[]');
  }

  // ---- R19: no-Paged fallback path -------------------------------------
  // Temporarily hides window.Paged and renders synthetic sentences: the
  // fallback must write the HTML into #manuscript-content (not crash, not
  // touch the paginated tree). Everything is restored afterwards.
  {
    const out = await page.evaluate(async () => {
      const R = window.WriteSysRenderer;
      const container = document.getElementById('manuscript-content');
      const prevPaged = window.Paged;
      const prevSent = R.currentSentences;
      const prevHTML = container.innerHTML;
      const pagesBefore = document.querySelectorAll('.pagedjs_pages').length;
      const r = {};
      try {
        window.Paged = undefined;
        R.currentSentences = [{ id: 'r19', text: 'Fallback sentence.' }];
        await R.renderManuscript();
        r.containerHTML = container.innerHTML;
        r.pagesAfter = document.querySelectorAll('.pagedjs_pages').length;
        r.pagesBefore = pagesBefore;
      } finally {
        window.Paged = prevPaged;
        R.currentSentences = prevSent;
        container.innerHTML = prevHTML;
        R.applyEffectiveSettings();
        if (window.WriteSysOutline) window.WriteSysOutline.refresh();
      }
      return r;
    });
    check('R19: fallback writes rendered HTML into #manuscript-content',
      out.containerHTML.includes('data-sentence-id="r19"') && out.containerHTML.includes('Fallback sentence.'),
      out.containerHTML.slice(0, 100));
    check('R19: fallback leaves the paginated tree alone',
      out.pagesAfter === out.pagesBefore, `${out.pagesBefore} → ${out.pagesAfter}`);
  }

  // ---- R20: footnotes (FOOTNOTES_PLAN.md) ---------------------------------
  // A footnote IS its host sentence: the body is a fragment with the host's
  // id (and an ordinal for the modal's caret); suggestions diff inside it.
  {
    const fnC = await render([{ id: 'r20a', text: 'He left the valley.&footnote{A note. *Two* sentences.} She stayed.' }]);
    check('R20: committed footnote → body inside the host span, stamped with the host id + ordinal',
      fnC.includes('<span class="sentence fn-body" data-sentence-id="r20a" data-fn-ordinal="0">A note. <em>Two</em> sentences.</span>')
      && !fnC.includes('&amp;footnote'), fnC);
    const fnTwo = await render([{ id: 'r20b', text: 'One,&footnote{First.} and two.&footnote{Second.}' }]);
    check('R20: ordinals count the live notes in order',
      fnTwo.includes('data-fn-ordinal="0">First.') && fnTwo.includes('data-fn-ordinal="1">Second.'), fnTwo);
    const fnS = await render([{ id: 'r20c', text: 'He left.&footnote{A red note.} She stayed.' }],
      { r20c: 'He left.&footnote{A blue note.} She stayed.' });
    check('R20: suggested change inside a note → green/red inside the stamped body',
      /<span class="sentence fn-body" data-sentence-id="r20c" data-fn-ordinal="0">A <del>red<\/del><strong>blue<\/strong> note\.<\/span>/.test(fnS), fnS);
    const fnR = await render([{ id: 'r20d', text: 'He left.&footnote{Old.} She stayed.' }], { r20d: 'He left. She stayed.' });
    check('R20: suggested removal → fn-removed body with the host id and no ordinal',
      fnR.includes('<span class="sentence fn-body fn-removed" data-sentence-id="r20d"><del>Old.</del></span>'), fnR);
    const fnA = await render([{ id: 'r20e', text: 'He left. She stayed.' }], { r20e: 'He left.&footnote{New.} She stayed.' });
    check('R20: suggested addition → fn-added body stamped with the host id + ordinal, icon alongside',
      fnA.includes('<span class="sentence fn-body fn-added" data-sentence-id="r20e" data-fn-ordinal="0"><strong>New.</strong></span><span class="cmd-diamond cmd-diamond-added fn-diamond"'), fnA);
    const fnSet = await page.evaluate(() => window.WriteSysCommand.extractSettings(['a', 'b', 'c'],
      { a: '&meta{footnote-marks}{symbols}', b: '&meta{footnote-reset}{page}', c: '&meta{footnote-reset}{book}' }));
    check('R20: footnote settings validate; an unmappable value is dropped',
      fnSet['footnote-marks'] === 'symbols' && fnSet['footnote-reset'] === 'page', JSON.stringify(fnSet));
    const fnAttr = await page.evaluate(() => {
      const R = window.WriteSysRenderer;
      const read = () => [document.body.getAttribute('data-footnote-marks'), document.body.getAttribute('data-footnote-reset')];
      const r = {};
      R.applySettings({}); r.def = read();
      R.applySettings({ 'footnote-marks': 'symbols' }); r.sym = read();
      R.applySettings({ 'footnote-marks': 'numbers', 'footnote-reset': 'never' }); r.never = read();
      R.applySettings({});
      return r;
    });
    check('R20: defaults — numbers restart per chapter, symbols per page; explicit reset wins',
      JSON.stringify(fnAttr.def) === '["numbers","chapter"]' && JSON.stringify(fnAttr.sym) === '["symbols","page"]'
      && JSON.stringify(fnAttr.never) === '["numbers","never"]', JSON.stringify(fnAttr));
    const sym = await page.evaluate(() => [1, 2, 6, 7, 8, 13].map((n) => window.WriteSysFootnotes.symbolFor(n)));
    check('R20: Chicago symbol sequence doubles past six, triples past twelve',
      JSON.stringify(sym) === JSON.stringify(['*', '†', '¶', '**', '††', '***']), JSON.stringify(sym));
  }

  // ---- P4: pagedjs-config late-load retry -------------------------------
  // A FRESH page (no app, no real Paged — setContent on the app page keeps
  // the window and its Paged global, defeating the late-load scenario).
  {
    const p4 = await browser.newPage();
    await p4.setContent('<!DOCTYPE html><html><body></body></html>');
    await p4.addScriptTag({ path: path.join(__dirname, '..', 'web', 'js', 'pagedjs-config.js') });
    await p4.waitForTimeout(250); // let the 100ms poll spin while Paged is absent
    const before = await p4.evaluate(() => typeof Paged);
    check('P4: nothing to register while Paged is absent', before === 'undefined', before);
    await p4.evaluate(() => {
      window.__regCount = 0;
      window.Paged = {
        Handler: class {},
        registerHandlers() { window.__regCount++; },
      };
    });
    await p4.waitForFunction(() => window.__regCount === 1, null, { timeout: 5000 });
    check('P4: handler registered once Paged appears (100ms poll)', true);
    await p4.waitForTimeout(400); // < 1s: give the poll time to (wrongly) re-fire
    const after = await p4.evaluate(() => window.__regCount);
    check('P4: no double registration after the poll stops', after === 1, String(after));
    await p4.close();
  }

  await browser.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
