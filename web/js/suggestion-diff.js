// The suggestion diff engine: a committed text and a suggested one → the
// word-level diff HTML the page, the edit modal's panes and the history
// dialog show (green additions, struck removals, ¶/§ break glyphs, footnote
// bodies diffed on their own, italics paired across inserts). Lifted out of
// suggestions.js (reader review F11: five modules in one file) verbatim;
// file-scope functions, so callers keep reaching them by name until the
// classic scripts become ES modules. Loads after text-markers.js
// (escapeHTML), command.js and the vendored diff-match-patch, before
// suggestions.js and anything that renders a suggestion.

// renderCommandsHTML: inline commands in escaped (or diffed) HTML wear
// their live renders — a committed &marker its symbol, a reference its
// link — exactly as the page shows them. Every formatted pane in the
// modal and the history dialog paints through this, so a command reads
// literally ONLY in the mono (raw) view a click away. Before 2026-09-18 a
// pane with nothing to diff (the committed version; your own not-yet-
// edited copy) escaped the raw text and printed "&marker#picture" as prose.
function renderCommandsHTML(html) {
  const H = window.WriteSysRenderHTML;
  // inline: a pane has no margin, so an anchor's ⚓ rides in the prose here
  // (the page puts it in the gutter — 2026-11-28).
  return H ? H.renderInlineCommandsInHtml(html, { inline: true }) : html;
}

// Render a word-level diff as <del>removed</del><strong>added</strong>.
// Falls back to a single <strong> wrap when diff-match-patch isn't loaded.
//
// Two non-obvious decisions:
//   * No diff_cleanupSemantic. It runs *after* diff_charsToLines_ has
//     expanded each token-char back to its full token text, and at that
//     point it operates char-by-char and will happily split tokens
//     ("wildfires" → "wild" + "fires") to find smaller common substrings.
//     The token-level diff already produces whole-word changes, so we skip
//     the readability pass to preserve token boundaries.
//   * Asterisks → <em>. Done in a post-pass (pairItalicsAcrossInserts)
//     because the diff often splits an italic pair across two inserts
//     ("*A ... away*" becomes <strong>...*A</strong> ... <strong>away*</strong>)
//     and per-segment substitution can't see the matching `*`.
// ---- Footnotes in diffs (FOOTNOTES_PLAN.md §6) ----------------------------
// Each &footnote{…} on either side is lifted out into a private-use
// placeholder char (its own diff token — see the tokeniser) so the prose
// diff treats the note as one unit; the notes are then diffed SEPARATELY,
// index-paired in order, and put back as .fn-body spans (Paged floats them
// into the footnote area; the renderer stamps the host sentence id): an
// unchanged note plain, a changed one with its own green/red words inside,
// a note only on the new side green, only on the old side red-struck
// (fn-removed).
const FN_PLACEHOLDER = '\uE000';
function liftFootnotes(text) {
  const lib = window.WriteSysCommand;
  const notes = [];
  const s = String(text == null ? '' : text);
  if (!lib || s.indexOf('&footnote') < 0) return { text: s, notes };
  const chars = Array.from(s);
  let out = '';
  let i = 0;
  while (i < chars.length) {
    if (chars[i] === '&') {
      const cmd = lib.parse(chars.slice(i).join(''));
      if (cmd && cmd.kind === 'footnote') {
        notes.push((cmd.args || []).join(''));
        out += FN_PLACEHOLDER;
        i += Array.from(cmd.raw).length;
        continue;
      }
    }
    out += chars[i];
    i++;
  }
  return { text: out, notes };
}
function renderDiffHTML(oldText, newText, dmp) {
  const o = liftFootnotes(oldText);
  const n = liftFootnotes(newText);
  const html = renderDiffHTMLCore(o.text, n.text, dmp);
  if (!o.notes.length && !n.notes.length) return html;
  const emph = (t) => (window.WriteSysRenderHTML
    ? window.WriteSysRenderHTML.emphasize(escapeHTML(t)) : escapeHTML(t));
  // A note added or removed WHOLE: on the page its body floats into the
  // footnote area (green / red-struck) and Paged's call marks the spot; in
  // the modal's diff pane — unpaginated, the body would sit inline — it
  // shows as the added/removed COMMAND icon instead, the note on hover
  // (2026-09-11). Both are emitted; book.css shows one per context.
  const glyph = (window.WriteSysMarkerSymbols && window.WriteSysMarkerSymbols.unknownSvg)
    ? window.WriteSysMarkerSymbols.unknownSvg()
    : '<svg width="9" height="13" viewBox="0 0 9 13" aria-hidden="true"><path fill="currentColor" d="M4.5 0 9 6.5 4.5 13 0 6.5z"/></svg>';
  // The tooltip carries the raw command — but renderInlineCommandsInHtml
  // runs over this HTML afterwards and would re-render "&amp;footnote{…}"
  // INSIDE the attribute; "&#38;" reads the same and never matches.
  const icon = (state, t) => `<span class="cmd-diamond cmd-diamond-${state} fn-diamond" title="${escapeHTML('&footnote{' + (t == null ? '' : t) + '}').replace(/&amp;/g, '&#38;')}">${glyph}</span>`;
  const removed = (t) => `<span class="fn-body fn-removed"><del>${emph(t == null ? '' : t)}</del></span>${icon('removed', t)}`;
  const added = (t) => `<span class="fn-body fn-added"><strong>${emph(t == null ? '' : t)}</strong></span>${icon('added', t)}`;
  let oi = 0;
  let ni = 0;
  let inDel = false;
  let inIns = false;
  let out = '';
  let pos = 0;
  const re = /<\/?del>|<\/?strong>|\uE000/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    out += html.slice(pos, m.index);
    pos = m.index + m[0].length;
    const t = m[0];
    if (t === '<del>') { inDel = true; out += t; continue; }
    if (t === '</del>') { inDel = false; out += t; continue; }
    if (t === '<strong>') { inIns = true; out += t; continue; }
    if (t === '</strong>') { inIns = false; out += t; continue; }
    if (inDel) { out += removed(o.notes[oi++]); continue; }
    if (inIns) { out += added(n.notes[ni++]); continue; }
    const old = o.notes[oi++];
    const nw = n.notes[ni++];
    if (nw == null) out += removed(old);
    else if (old == null) out += added(nw);
    else if (old === nw) out += `<span class="fn-body">${emph(nw)}</span>`;
    else out += `<span class="fn-body">${renderDiffHTMLCore(old, nw, dmp)}</span>`;
  }
  out += html.slice(pos);
  return out;
}

function renderDiffHTMLCore(oldText, newText, dmp) {
  if (!dmp) return `<strong>${formatFallbackHTML(newText)}</strong>`;

  // ---- &fix{…} CONTENT-level diffing (a deliberately weird feature) ----
  // Wrapping prose in &fix must NOT read as "old words struck red, same
  // words repeated purple." The rule (owner-specified, 2026-09-07):
  //   * The diff runs on WRAPPER-STRIPPED text — &fix{X} diffs as X — so
  //     the word diff compares content against content.
  //   * Unchanged words inside a fix region render BOLD PURPLE (the fix
  //     look). Added words stay GREEN, removed words stay RED-STRUCK —
  //     diff coloring overrides the purple. No word changes → all purple.
  //   * The WRAPPER's own add/remove is a diamond: PURPLE ◆ where a fix
  //     was added, RED ◆ where one was removed — and after a removal the
  //     surviving words default to normal black (no purple).
  // Mechanics: strip &fix wrappers from both sides, remembering each
  // region's [start,end) in the STRIPPED text. Diff the stripped texts.
  // During assembly, track the old-side and new-side character positions;
  // EQUAL chunks covered by a new-side region emit inside .cmd-fix.
  // Wrapper delta is INDEX-paired (region i ↔ region i): extra new
  // regions are "added" (purple ◆ at their start), extra old regions are
  // "removed" (red ◆). Equal counts = persistent wrappers, no diamonds —
  // a simultaneous remove-one-add-another reads as persistent; accepted.
  // The wholesale-rewrite path below diffs/renders the stripped text too,
  // so a full rewrite shows plain green/red without fix styling; also
  // accepted — everything there is new anyway.
  const stripFix = (text) => {
    const chars = Array.from(String(text));
    const regions = [];
    let out = '';
    let i = 0;
    const lib = window.WriteSysCommand;
    while (i < chars.length) {
      if (chars[i] === '&' && lib) {
        const cmd = lib.parse(chars.slice(i).join(''));
        if (cmd && cmd.kind === 'fix') {
          const content = (cmd.args || []).join('');
          regions.push({ start: out.length, end: out.length + content.length });
          out += content;
          i += Array.from(cmd.raw).length;
          continue;
        }
      }
      out += chars[i];
      i++;
    }
    return { text: out, regions };
  };
  const oldF = stripFix(oldText);
  const newF = stripFix(newText);
  const fixAdded = newF.regions.slice(oldF.regions.length);
  const fixRemoved = oldF.regions.slice(newF.regions.length);
  oldText = oldF.text;
  newText = newF.text;

  const a = dmp.diff_linesToWords_ ? dmp.diff_linesToWords_(oldText, newText) : null;
  let diffs;
  if (a) {
    diffs = dmp.diff_main(a.chars1, a.chars2, false);
    dmp.diff_charsToLines_(diffs, a.lineArray);
  } else {
    diffs = dmp.diff_main(oldText, newText);
  }

  // d-m-p Diff objects are array-like but not real Arrays; copy into a
  // plain [op, data] array so we can splice/merge freely.
  const segs = [];
  for (let i = 0; i < diffs.length; i++) segs.push([diffs[i][0], diffs[i][1]]);

  // WHOLESALE REWRITE: when little text survives (EQ share under 40%),
  // the interleaved word diff reads as noise — a rewritten block (e.g. a
  // placed sketch region) renders as ONE solid strike + ONE solid green
  // block instead, so "replaced entirely" looks replaced entirely.
  // BUT only when a substantial share of the OLD text was actually
  // deleted: a pure extension (splitting one sentence into two, appending
  // a clause) keeps the old text intact — striking it and repeating it in
  // green would misread as a rewrite when only the addition is new.
  const eqChars = segs.reduce((n, sg) => n + (sg[0] === 0 ? sg[1].length : 0), 0);
  const delChars = segs.reduce((n, sg) => n + (sg[0] === -1 ? sg[1].length : 0), 0);
  const maxLen = Math.max(oldText.length, newText.length);
  if (maxLen > 60 && eqChars / maxLen < 0.4
      && oldText.length > 0 && delChars / oldText.length > 0.4) {
    return renderStructuralMarkers(pairItalicsAcrossInserts(
      (oldText ? `<del>${escapeHTML(oldText)}</del>` : '')
      + (newText ? `<strong>${escapeHTML(newText)}</strong>` : '')));
  }

  // Coalesce alternating del/ins runs into contiguous blocks. The token
  // diff produces e.g. DEL "big" EQ " " DEL "red" because spaces between
  // changed words match — visually that's an unreadable barber-pole. Pull
  // pure-whitespace EQ runs INTO the surrounding del+ins so each change
  // becomes one red-strike block followed by one green-bold block.
  //
  // Rule: an EQ run consisting only of whitespace, with a del or ins on
  // both sides (in either order), is absorbed into both. Stops at any
  // non-whitespace EQ — those are real preserved content and must stay
  // visible.
  const isWS = s => /^\s+$/.test(s);
  // Only coalesce a whitespace EQ that sits BETWEEN two change clusters.
  // Both immediate neighbors must be non-EQ (a del or ins). A leading or
  // trailing whitespace EQ would otherwise get absorbed into the
  // adjacent change and render as a phantom marker — e.g. a preserved
  // \n\n at sentence start being pulled into the next INS and rendered
  // as a fake section-break preview.
  function isInterChange(idx) {
    const prev = idx > 0 && segs[idx - 1][0] !== 0;
    const next = idx + 1 < segs.length && segs[idx + 1][0] !== 0;
    return prev && next;
  }
  for (let i = 0; i < segs.length; i++) {
    if (segs[i][0] === 0 && isWS(segs[i][1]) && isInterChange(i)) {
      const ws = segs[i][1];
      segs.splice(i, 1);
      // Append to last del-block before, prepend to first ins-block after.
      // Fall back to creating a new segment if the corresponding side is
      // missing (shouldn't happen given isInterChange, but safe).
      let delIdx = -1;
      for (let j = i - 1; j >= 0 && segs[j][0] !== 0; j--) {
        if (segs[j][0] === -1) { delIdx = j; break; }
      }
      if (delIdx >= 0) segs[delIdx][1] += ws;
      let insIdx = -1;
      for (let j = i; j < segs.length && segs[j][0] !== 0; j++) {
        if (segs[j][0] === 1) { insIdx = j; break; }
      }
      if (insIdx >= 0) segs[insIdx][1] = ws + segs[insIdx][1];
      i--; // re-check the now-collapsed neighborhood
    }
  }

  // Group adjacent dels and inses so they emit as single tags. Order
  // within a change cluster: dels first, then inses, regardless of
  // original interleaving. Italics are NOT substituted here — see the
  // pairItalicsAcrossInserts pass below for why.
  const parts = [];
  // Side-position tracking for the &fix machinery: EQUAL advances both
  // sides, a del/ins cluster advances old/new by its del/ins lengths.
  // (The whitespace-coalescing pass above DUPLICATES an absorbed EQ run
  // into both the del and the ins — which is exactly what keeps both
  // counters honest.) Diamonds flush at part boundaries once the side
  // position passes a region start — ±a cluster of precision, plenty.
  let oldPos = 0;
  let newPos = 0;
  const FIX_DIAMOND = (cls) => `<span class="cmd-diamond ${cls}" title="fix">`
    + '<svg width="9" height="13" viewBox="0 0 9 13" aria-hidden="true">'
    + '<path fill="currentColor" d="M4.5 0 9 6.5 4.5 13 0 6.5z"/></svg></span>';
  const emittedD = new Set();
  // Cluster-boundary fallback for diamonds whose region start never lands
  // inside an EQUAL segment (e.g. the wrapped content was itself all-new).
  const flushDiamonds = () => {
    for (const r of fixAdded) {
      if (!emittedD.has(r) && r.start <= newPos) { parts.push(FIX_DIAMOND('cmd-diamond-fixadd')); emittedD.add(r); }
    }
    for (const r of fixRemoved) {
      if (!emittedD.has(r) && r.start <= oldPos) { parts.push(FIX_DIAMOND('cmd-diamond-fixrem')); emittedD.add(r); }
    }
  };
  // EQUAL text carries BOTH sides' positions, so it's where diamonds land
  // exactly and where purple applies: chunks covered by a new-side region
  // emit inside .cmd-fix; add/remove diamonds weave in at their precise
  // region-start offsets (new-side for adds, old-side for removes).
  const emitEqual = (text) => {
    const nb = newPos;
    const ob = oldPos;
    const L = text.length;
    const marks = [];
    for (const r of fixAdded) {
      if (!emittedD.has(r) && r.start >= nb && r.start <= nb + L) {
        marks.push([r.start - nb, FIX_DIAMOND('cmd-diamond-fixadd')]);
        emittedD.add(r);
      }
    }
    for (const r of fixRemoved) {
      if (!emittedD.has(r) && r.start >= ob && r.start <= ob + L) {
        marks.push([r.start - ob, FIX_DIAMOND('cmd-diamond-fixrem')]);
        emittedD.add(r);
      }
    }
    marks.sort((x, y) => x[0] - y[0]);
    let out = '';
    let p = 0;
    const upTo = (q) => {
      while (p < q) {
        let coverEnd = null;
        for (const r of newF.regions) {
          const s = r.start - nb;
          const e = r.end - nb;
          if (p >= s && p < e) { coverEnd = Math.min(e, q); break; }
        }
        if (coverEnd !== null) {
          out += `<span class="cmd-fix">${escapeHTML(text.slice(p, coverEnd))}</span>`;
          p = coverEnd;
          continue;
        }
        let next = q;
        for (const r of newF.regions) {
          const s = r.start - nb;
          if (s > p && s < next) next = s;
        }
        out += escapeHTML(text.slice(p, next));
        p = next;
      }
    };
    for (const m of marks) { upTo(Math.max(0, Math.min(m[0], L))); out += m[1]; }
    upTo(L);
    return out;
  };
  let i = 0;
  while (i < segs.length) {
    if (segs[i][0] === 0) {
      flushDiamonds();
      parts.push(emitEqual(segs[i][1]));
      oldPos += segs[i][1].length;
      newPos += segs[i][1].length;
      i++;
      continue;
    }
    let dels = '', inses = '';
    while (i < segs.length && segs[i][0] !== 0) {
      if (segs[i][0] === -1) dels += segs[i][1];
      else if (segs[i][0] === 1) inses += segs[i][1];
      i++;
    }
    flushDiamonds();
    oldPos += dels.length;
    newPos += inses.length;
    // A change that is ONLY emphasis markers (e.g. a moved `*`) reads as
    // noise at full weight — tag it so CSS can render it subdued.
    const mdOnly = (t) => /^[\s*_]+$/.test(t) && /[*_]/.test(t);
    // REFINEMENT: when a cluster's del and ins differ ONLY by emphasis
    // markers ("was*—the" → "was—the"), the words themselves didn't change —
    // don't strike them. Char-diff the cluster so the words emit as plain
    // text and only the markers carry (subdued) del/ins styling.
    if (dels && inses && dels !== inses
        && dels.replace(/[*_]/g, '') === inses.replace(/[*_]/g, '')) {
      const sub = dmp.diff_main(dels, inses);
      let ok = true, out = '';
      for (let k = 0; k < sub.length; k++) {
        const op = sub[k][0], t = sub[k][1];
        if (op === 0) out += escapeHTML(t);
        else if (!/^[\s*_]+$/.test(t)) { ok = false; break; }
        else out += op === -1
          ? `<del class="md-marker">${escapeHTML(t)}</del>`
          : `<strong class="md-marker">${escapeHTML(t)}</strong>`;
      }
      if (ok) { parts.push(out); continue; }
    }
    if (dels) parts.push(`<del${mdOnly(dels) ? ' class="md-marker"' : ''}>${escapeHTML(dels)}</del>`);
    if (inses) parts.push(`<strong${mdOnly(inses) ? ' class="md-marker"' : ''}>${escapeHTML(inses)}</strong>`);
  }
  newPos = Infinity;
  oldPos = Infinity;
  flushDiamonds(); // trailing regions (a fix at the very end of the text)
  return renderStructuralMarkers(pairItalicsAcrossInserts(parts.join('')));
}

// Replace storage-form structural markers with visible inline HTML.
//   \n\n  → "§" + line break + indent (section break)
//   \n\t  → "¶" + line break + indent (paragraph break)
// The break is purely visual — the surrounding .sentence span still owns
// the click handler / data-sentence-id. Inside a <del> the break renders
// too: a removed paragraph shows WHERE it was — struck ¶/§, then its
// struck text, opening their own line — never pre-joined onto the line
// before (a removal shows what was there; owner, 2026-11-09).
//
// Indent matches p.indented (text-indent: 2em) so the preview reads like
// a real paragraph break would after commit + resegmentation.
function renderStructuralMarkers(html) {
  // Walk the string tracking which diff context we're inside (<del>,
  // <strong>, or neither = EQ) and whether we've emitted any visible
  // content yet. Three rules:
  //   * Leading EQ marker: emit nothing. The marker was already there
  //     pre-edit; the surrounding <p> shows it; a glyph would just be
  //     noise the user didn't add or change.
  //   * Leading INS or DEL marker: emit the glyph (so the user sees
  //     they added/removed it) but no <br>+indent — the renderer's
  //     paragraph grouping already previews the structure
  //     (renderSentencesToHTML opens a real <p> for an added leading
  //     break AND keeps the committed <p> for a removed one), so the
  //     green / struck glyph at the paragraph's head is the whole story.
  //   * Mid-content marker: full preview — <br> + 2em indent + glyph — the
  //     glyph LEADS the new line, exactly where a leading marker's glyph
  //     sits (before the paragraph's first word), so every ¶/§ reads as
  //     "this line opens a paragraph/section" and never dangles at the end
  //     of the line before it (2026-09-21). Inside <del> too (2026-11-09):
  //     a removed break still renders as the break it was, the struck
  //     glyph and struck text at the head of their own line.
  let out = '';
  let inDel = false;
  let inStrong = false;
  let inTag = false;
  let leading = true;
  for (let i = 0; i < html.length; i++) {
    const c = html[i];
    if (c === '<') {
      inTag = true;
      if (html.startsWith('<del', i)) inDel = true;
      else if (html.startsWith('</del>', i)) inDel = false;
      else if (html.startsWith('<strong', i)) inStrong = true;
      else if (html.startsWith('</strong>', i)) inStrong = false;
      out += c;
      continue;
    }
    if (inTag) {
      out += c;
      if (c === '>') inTag = false;
      continue;
    }
    if (c === '\n' && (html[i + 1] === '\n' || html[i + 1] === '\t')) {
      // §/¶ come from text-markers.js (script-global constants; it loads
      // first) — the single home of the marker-glyph vocabulary.
      const isSection = html[i + 1] === '\n';
      const glyph = isSection ? SECTION_GLYPH : PARAGRAPH_GLYPH;
      const isEq = !inDel && !inStrong;
      if (leading && isEq) {
        // Pre-existing marker at sentence start — drop entirely.
      } else if (leading) {
        out += `<span class="suggested-marker">${glyph}</span>`;
      } else {
        // Only a ¶ (\n\t) indents — a section's first paragraph starts
        // flush BUT with the section's blank-line gap (double spacing),
        // matching the book's own convention.
        // The indent is the book's paragraph indent (p.indented's 2em —
        // suggested-pindent in book.css), so the previewed paragraph lines
        // up with a real one.
        const lead = isSection ? '<br>' : '<span class="suggested-pindent">\u00a0</span>';
        out += `<br>${lead}<span class="suggested-marker">${glyph}</span>`;
      }
      i++;
      continue;
    }
    if (!/\s/.test(c)) leading = false;
    out += c;
  }
  return out;
}

// Replace the Markdown subset's markers across the assembled diff HTML:
// `**x**` / `__x__` → <b>, `*x*` / `_x_` → <em> (`***x***` → both). The
// naïve per-segment substitution misses the common case where the user
// wraps existing text in markers: the diff splits the open and close
// marker into separate <strong> inserts with unchanged text between, e.g.
//   <strong>fixtures. *A</strong> tesselated ... <strong>away*.</strong>
// Pair these by scanning the full HTML, tracking whether we're inside
// a <del> (whose markers are "deleted markdown" and must not pair with
// surviving ones), and inserting tags around the matched content. A tag
// may straddle a <strong> boundary — browsers handle
// <em>foo<strong>bar</strong>baz</em> fine in inline flow. Bold is <b>,
// never <strong>: here <strong> means "inserted text".
function pairItalicsAcrossInserts(html) {
  // Each marker records whether it sits inside a <strong> (an INSERTED
  // marker) and WHICH <strong> (seg): a pair living in the SAME insert
  // means the whole *word* is new prose — the green styling alone carries
  // the change, so the syntax chars hide, same as committed rendering.
  // Markers in DIFFERENT inserts wrap pre-existing text — the styling
  // itself IS the edit, so those stay VISIBLE green. Pre-existing (EQ)
  // markers swap into pure tags as always.
  const lists = { '***': [], '___': [], '**': [], '__': [], '*': [], '_': [] };
  let inDel = false;
  let inStrong = false;
  let inTag = false;
  let seg = 0; // <strong> counter — same seg = same inserted run
  const w = (ch) => ch !== undefined && /\w/.test(ch) && ch !== '_';
  for (let i = 0; i < html.length; i++) {
    const c = html[i];
    if (c === '<') {
      inTag = true;
      if (html.startsWith('<del', i)) inDel = true;
      else if (html.startsWith('</del>', i)) inDel = false;
      else if (html.startsWith('<strong', i)) { inStrong = true; seg++; }
      else if (html.startsWith('</strong>', i)) inStrong = false;
      continue;
    }
    if (inTag) {
      if (c === '>') inTag = false;
      continue;
    }
    if (inDel || (c !== '*' && c !== '_')) continue;
    const len = (html[i + 1] === c && html[i + 2] === c) ? 3 : (html[i + 1] === c ? 2 : 1);
    if (c === '_') {
      // Underscore emphasis is never intraword: require a non-word char (or
      // edge/tag boundary) on at least the OUTER side of the would-be pair.
      const prev = html[i - 1];
      const next = html[i + len];
      if (w(prev) && w(next)) { i += len - 1; continue; }
    }
    lists[c.repeat(len)].push({ i, len, ins: inStrong, seg: inStrong ? seg : 0 });
    i += len - 1;
  }
  // Pair greedily within each marker kind: 0+1, 2+3, etc.
  const pairs = [];
  Object.keys(lists).forEach((k) => {
    const L = lists[k];
    for (let i = 0; i + 1 < L.length; i += 2) pairs.push({ a: L[i], b: L[i + 1], k });
  });
  // Nesting (bold inside italics) is fine — edits are per MARKER, ranges
  // never overlap. CROSSING pairs would mis-nest tags: earliest-open wins.
  pairs.sort((p, q) => p.a.i - q.a.i);
  const kept = [];
  for (const p of pairs) {
    if (!kept.some((q) => p.a.i > q.a.i && p.a.i < q.b.i && p.b.i > q.b.i)) kept.push(p);
  }
  const OPEN = { '***': '<b><em>', '___': '<b><em>', '**': '<b>', '__': '<b>', '*': '<em>', '_': '<em>' };
  const CLOSE = { '***': '</em></b>', '___': '</em></b>', '**': '</b>', '__': '</b>', '*': '</em>', '_': '</em>' };
  const edits = [];
  for (const p of kept) {
    const whole = p.a.ins && p.b.ins && p.a.seg === p.b.seg;
    edits.push({ i: p.a.i, len: p.a.len, rep: (p.a.ins && !whole) ? p.k + OPEN[p.k] : OPEN[p.k] });
    edits.push({ i: p.b.i, len: p.b.len, rep: (p.b.ins && !whole) ? CLOSE[p.k] + p.k : CLOSE[p.k] });
  }
  edits.sort((x, y) => y.i - x.i); // right to left keeps earlier indices valid
  for (const e of edits) html = html.slice(0, e.i) + e.rep + html.slice(e.i + e.len);
  // A pairing that consumed a marker living alone inside an md-marker
  // wrapper leaves the wrapper holding only the inserted tag(s) — hoist
  // them out and drop the husk.
  html = html.replace(/<(del|strong) class="md-marker">\s*((?:<\/?(?:em|b)>)+)\s*<\/\1>/g, '$2');
  html = html.replace(/<(del|strong) class="md-marker">\s*<\/\1>/g, '');
  return html;
}

// Used only by the no-d-m-p fallback path of renderDiffHTML. NOT the same
// as renderer.js applyInlineFormatting — that one also renders inline
// &-commands; this is a bare escape + *italics* pass, so it keeps a
// distinct name. The main diff path escapes per-segment and then runs
// pairItalicsAcrossInserts on the joined HTML to handle cross-insert
// italic pairs.
function formatFallbackHTML(text) {
  return escapeHTML(text)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^\w])__([^_]+)__(?=[^\w]|$)/g, '$1<b>$2</b>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
}

// Word-level tokeniser shim: d-m-p ships diff_linesToChars_ for line diffs;
// adapt to whitespace-delimited "words" so prose reads naturally
// ("the cat" → "the big cat" diffs as inserting "big ").
(function patchDMP() {
  if (typeof diff_match_patch === 'undefined') return;
  diff_match_patch.prototype.diff_linesToWords_ = function(text1, text2) {
    const lineArray = [];
    const lineHash = {};
    lineArray[0] = '';
    function munge(text) {
      let chars = '';
      let lineArrayLength = lineArray.length;
      // Tokenize ws-runs AND non-ws-runs so missing/extra spaces show up too.
      // A whole &-COMMAND is ONE atomic token: word-splitting a multi-word
      // command (&fix{like an echo…} wrapped around existing prose) used to
      // straddle it across diff segments, so no later pass could recognize
      // it — the literal leaked into the rendered diff.
      // A lifted footnote (renderDiffHTML: U+E000) is ALWAYS its own token,
      // so removing a note never drags its host word into the diff.
      const re = /\s+|\uE000|[^\s\uE000]+/g;
      const cmdLib = window.WriteSysCommand;
      let m;
      while ((m = re.exec(text)) !== null) {
        let token = m[0];
        if (cmdLib && token[0] === '&') {
          const cmd = cmdLib.parse(text.slice(m.index));
          if (cmd && cmd.raw.length > token.length) {
            token = cmd.raw;
            re.lastIndex = m.index + token.length;
          }
        }
        if (lineHash.hasOwnProperty(token)) {
          chars += String.fromCharCode(lineHash[token]);
        } else {
          // 65535 = one UTF-16 code unit max; punt to char diff if exceeded.
          if (lineArrayLength === 65535) return null;
          chars += String.fromCharCode(lineArrayLength);
          lineHash[token] = lineArrayLength;
          lineArray[lineArrayLength++] = token;
        }
      }
      return chars;
    }
    const chars1 = munge(text1);
    const chars2 = munge(text2);
    if (chars1 === null || chars2 === null) return null;
    return { chars1, chars2, lineArray };
  };
})();

