// The fragment renderer: sentences (+ the suggestion state, the visibility
// gates) → the book's HTML, before Paged.js paginates it. Lifted out of
// renderer.js (reader review F11 — it held 14 responsibilities) verbatim;
// it reads the page's globals (WriteSysSuggestions, WriteSysActions,
// WriteSysMarkerSymbols, WriteSysOutline, WriteSysCommand, …) and nothing
// of the renderer's state, so a vm with a stubbed window runs it
// (tests/test-render-html-units.js; the golden corpus pins its output).
// Loads after text-markers.js (escapeHTML, the § ¶ glyphs), command.js,
// canonicalize.js, placeholder.js and marker-symbols.js.

// Inter-sentence separator: a real space WRAPPED IN A SPAN. Paged.js
// strips bare whitespace-only text nodes between sentence spans while
// paginating, so a naked ' ' join meant pages were MEASURED without their
// spaces; re-inserting them afterwards re-wrapped lines and pushed the
// tail of page-split paragraphs into the multicol phantom column — words
// invisibly parked beyond the page edge (the 2026-08 "missing words at a
// page boundary" bug). An element survives pagination, so what Paged.js
// measures is what the reader gets.
const SENT_SEP = '<span class="sent-sp"> </span>';

// The same lesson INSIDE a sentence: "**bold** *italic*" renders
// "<b>bold</b> <em>italic</em>", and that space between two tags is a bare
// whitespace-only text node — dropped by Paged.js in the continuation of a
// sentence the page break cut, so "bold italic" read "bolditalic" there
// (reproduced in Chromium and Firefox: tests/test-inline-spaces.js). Every
// whitespace run between two tags is wrapped in a span; an inline <svg> is
// left as it is (a span is not SVG).
const keepInlineSpaces = (html) => html.replace(/(<svg[\s\S]*?<\/svg)|>([ \t\n\r]+)(?=<)/g,
  (m, svg, ws) => (svg !== undefined ? svg : `><span class="in-sp">${ws}</span>`));

// The command diamond: an SVG lozenge (taller than wide), not the ◆ glyph —
// font metrics for U+25C6 differ per platform (Firefox/DejaVu drew it sunk
// to the baseline), an inline SVG centers identically everywhere. Color
// comes from CSS currentColor.
// markerWeightAttr: a marker's {weak} / {strong} argument scales its
// attention value (attention.js TUNING.WEAK_SCALE / STRONG_SCALE — 70% /
// 130%, 2026-09-11). It rides the DOM as data-weight on the same span
// that carries data-slug, so the harvest reads both together. Any other
// argument is just a tag and gets no weight.
const markerWeightAttr = (args) => {
  const w = (args || []).map((a) => String(a).trim().toLowerCase())
    .find((a) => a === 'weak' || a === 'strong');
  return w ? ` data-weight="${w}"` : '';
};

const CMD_DIAMOND_SVG = '<svg width="9" height="13" viewBox="0 0 9 13" aria-hidden="true">'
  + '<path fill="currentColor" d="M4.5 0 9 6.5 4.5 13 0 6.5z"/></svg>';

const WriteSysRenderHTML = {
  // Build paginated HTML directly from the sentence list. Each sentence
  // becomes a <span class="sentence" data-sentence-id="...">, grouped into
  // <p> / <p class="indented"> / <h*> elements based on the sentence's
  // leading marker (\n\t = new indented paragraph, \n\n = new section,
  // # = heading).
  //
  // Replaces parseManuscript + wrapSentences. The DB is now the structural
  // source of truth — no need to re-parse the raw .manuscript file.
  renderSentencesToHTML(sentences) {
    if (!sentences || sentences.length === 0) return '';

    const out = [];
    // { cls, spans, glue } — current open paragraph. glue[i] says whether
    // spans[i]'s effective text opens / closes on an em dash ({lead, trail};
    // null = no text of its own, e.g. a margin glyph — transparent).
    let openP = null;
    // Anchor-family glyphs (⚓ for &anchor/&sketch) NEVER interrupt prose
    // flow: they defer to the NEXT paragraph's LEFT MARGIN (across sentence
    // boundaries — post-push an anchor is its own sentence row). The anchor's
    // own structural marker carries over so \n\n before an anchor still
    // sections the following prose, \n\t still indents it.
    let pendingMarginGlyphs = [];
    let pendingCarriedCls = '';
    const strongestCls = (a, b) => {
      if (a === 'section-break' || b === 'section-break') return 'section-break';
      if (a === 'indented' || b === 'indented') return 'indented';
      return a || b || '';
    };

    // Sentences join with SENT_SEP — except at an EM-DASH GLUE: a sentence
    // that ends on "—", or the next one opening on "—", meets its neighbor
    // with no space ("said" + "—he sounded…—" + "Then" reads
    // "said—he sounded…—Then"). Same rule as Reconstruct (push) and copy.
    const joinSpans = (p) => {
      let html = '';
      let trail = false;
      p.spans.forEach((s, i) => {
        const g = p.glue[i];
        if (i > 0) html += (trail || (g && g.lead)) ? '' : SENT_SEP;
        html += s;
        if (g) trail = g.trail;
      });
      return html;
    };
    const flush = () => {
      if (openP !== null) {
        out.push(openP.cls
          ? `<p class="${openP.cls}">${joinSpans(openP)}</p>`
          : `<p>${joinSpans(openP)}</p>`);
        openP = null;
      }
    };
    const pushProse = (cls, span, glue) => {
      if (cls) flush();
      if (openP === null) openP = { cls: cls || '', spans: [span], glue: [glue || null] };
      else { openP.spans.push(span); openP.glue.push(glue || null); }
    };
    const dashGlue = (text) => window.WriteSysCanonicalize.dashEdges(text);

    const cmdLib = window.WriteSysCommand;
    // v3 multi-user: the RENDERED suggestion per sentence is the winner
    // (renderBySentenceId: accepted, else People-order first non-rejected),
    // not necessarily your own; sugRows carries attribution, staleMap the
    // dotted-underline affordance for suggestions from earlier commits.
    const sugMap = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderBySentenceId) || {};
    const sugRows = (window.WriteSysSuggestions && window.WriteSysSuggestions.renderRowBySentence) || {};
    const staleMap = (window.WriteSysSuggestions && window.WriteSysSuggestions.staleBySentence) || {};
    const viewer = (window.WriteSysSuggestions && window.WriteSysSuggestions.viewer) || '';

    // Deleting sentences never joins paragraphs (2026-12-04): the push hands
    // a deleted opener's break to the next surviving sentence (carryBreaks,
    // twin of Go's sentence.CarryBreaks). Here that means: a deleted opener
    // whose break survives gets NO struck ¶/§ (its paragraph already opens
    // where it did, the struck sentence at its head, the survivors after
    // it), and a paragraph that inherits a stronger break (a wholly deleted
    // scene opener's §) opens with it.
    const C = window.WriteSysCanonicalize;
    const canonOf = (C && C.canonicalize) || ((t) => t);
    const carry = (C && C.carryBreaks) ? (() => {
      const committedC = sentences.map((s) => canonOf(s.text));
      const effectiveC = sentences.map((s, i) => {
        const sug = sugMap[s.id];
        if (sug === undefined) return committedC[i];
        return (String(sug).trim() === '' && String(s.text).trim() !== '') ? '' : canonOf(sug);
      });
      return { ...C.carryBreaks(committedC, effectiveC), effectiveC };
    })() : null;

    for (let si = 0; si < sentences.length; si++) {
      const s = sentences[si];
      const id = s.id;
      const committed = s.text;
      const suggestion = sugMap[id]; // undefined if none
      // An EMPTY suggestion is a pending DELETION proposal (range-delete,
      // emptied suggest-edit). It must render as a proposal — the committed
      // text struck through in red — not disappear as if already applied.
      const isDeleteProposal = suggestion !== undefined
        && String(suggestion).trim() === '' && String(committed).trim() !== '';
      const rawEffective = (suggestion !== undefined && !isDeleteProposal) ? suggestion : committed;
      // Canonicalize per sentence BEFORE segmenting so the preview is truthful:
      // a leading anchor blocks out (⚓ + outline entry), an inline-typed
      // command gains its block form, whitespace tidies. Same canonicalize the
      // server runs at push time, so what you see is what you push.
      const canon = (window.WriteSysCanonicalize && window.WriteSysCanonicalize.canonicalize)
        ? window.WriteSysCanonicalize.canonicalize
        : (t) => t;
      const effective = canon(rawEffective);

      // Segment the effective text into fragments, all sharing this
      // sentence's real ID (SUGGESTION_RENDER_PLAN.md). Each renders by kind.
      let frags = cmdLib ? cmdLib.segmentFragments(effective) : [{ kind: 'prose', text: effective, marker: '' }];
      // A DELETE proposal on a paragraph-LEADING sentence: the paragraph
      // still opens where it did (the fragment keeps its marker), the struck
      // sentence at its head and the rest of the paragraph following in the
      // same <p> — a removal shows in place, like a struck word (2026-11-09).
      // Its break passes to the next survivor (carryBreaks), so it is struck
      // (¶/§ glyph) only when it really goes: the whole paragraph deleted.
      let deletedLeadGlyph = '';
      if (isDeleteProposal && frags.length && frags[0].marker && !(carry && carry.carried.has(si))) {
        deletedLeadGlyph = this.markerGlyphDiff(frags[0].marker, '');
      }
      // A MULTI-PARAGRAPH prose rewrite — every suggested fragment prose,
      // committed all-prose too (e.g. a placed sketch region) — collapses
      // to ONE diffable fragment: the whole-text word diff previews the
      // internal ¶/§ inline (renderStructuralMarkers), where the
      // per-fragment path could only render the pieces plain, with no
      // red/green at all (the "placed section shows no diff" bug).
      if (suggestion !== undefined && !isDeleteProposal && cmdLib
          && frags.length > 1 && frags.every((x) => x.kind === 'prose')
          // OWN-LINE region tokens (\n-adjacent &anchor/&sketch/&end —
          // the tight compose form) keep the fragment path for its
          // margin-glyph promotion and real paragraph grouping. An
          // INLINE-joined opener ("&sketch#x{} prose", mid-paragraph
          // starts) is ordinary prose — it collapses and diffs.
          && !(cmdLib.findInline ? cmdLib.findInline(effective) : [])
            .some((c) => {
              if (c.kind !== 'anchor' && c.kind !== 'sketch' && c.kind !== 'end' && c.kind !== 'zone') return false;
              const chars = Array.from(effective);
              const before = chars.slice(0, c.start).join('');
              const after = chars.slice(c.end).join('');
              return /\n[\t ]*$/.test(before) || /^ *\n/.test(after);
            })
          && cmdLib.segmentFragments(canon(committed)).every((x) => x.kind === 'prose')) {
        frags = [{
          kind: 'prose',
          text: this.stripLeadingMarker(effective),
          marker: this.leadingMarker(effective),
        }];
      }
      // A survivor that inherits a STRONGER break than its own opens with it.
      if (carry && !isDeleteProposal && frags.length && frags[0].marker) {
        const inherited = C.leadingBreak(carry.texts[si]);
        if (inherited && inherited !== C.leadingBreak(carry.effectiveC[si])) {
          frags[0] = { ...frags[0], marker: inherited };
        }
      }
      // The original prose (committed, marker-stripped) to diff a single-prose
      // suggestion against. Canonicalize the committed baseline too so a
      // word-diff reflects real content edits, not whitespace canonicalization.
      const canonCommitted = canon(committed);
      const origProse = this.stripLeadingMarker(canonCommitted);
      const loneProse = frags.length === 1 && frags[0].kind === 'prose';
      // A suggestion that ADDS structural commands (e.g. an &anchor) around a
      // single prose body still deserves its word-level diff: the commands
      // render blue (cmd-suggested) exactly as before, but the prose keeps
      // green/red words. Conditions: exactly ONE prose fragment on the
      // suggested side, and a committed baseline that is itself prose-only —
      // otherwise the diff would chew on command text and produce noise.
      const suggestedProseFrags = frags.filter((x) => x.kind === 'prose').length;
      const committedAllProse = !cmdLib || suggestion === undefined
        || cmdLib.segmentFragments(canonCommitted).every((x) => x.kind === 'prose');
      const diffableProse = suggestion !== undefined && !isDeleteProposal
        && suggestedProseFrags === 1 && (loneProse || committedAllProse);

      // A block anchor that leads a paragraph (canonicalize's "&anchor{x}\n
      // prose" form → [command:anchor, prose] with no marker on the prose) is
      // NOT a standalone line. Its ⚓ marker is pulled into the LEFT MARGIN,
      // aligned with the top of the following paragraph, so the prose starts
      // flush (no indent look). We hold the glyph here and attach it to the
      // paragraph the next prose fragment opens. If there's no following prose,
      // the anchor falls back to its own quiet ⚓ line.
      for (let fi = 0; fi < frags.length; fi++) {
        const f = frags[fi];
        // A structural fragment (command/header) that came from a suggestion
        // is a change we DON'T word-diff — mark it blue ("cmd-suggested") so
        // the author knows to click it to see the change.
        const changed = suggestion !== undefined;
        if (f.kind === 'command') {
          // Anchor family (&anchor / &sketch): ALWAYS a margin glyph on the
          // next paragraph — never a flow-breaking block line. The marker it
          // carried transfers to that paragraph's break class.
          if (f.cmd.kind === 'anchor' || f.cmd.kind === 'sketch') {
            pendingMarginGlyphs.push({ cmd: f.cmd, id, changed });
            pendingCarriedCls = strongestCls(pendingCarriedCls, this.markerClass(f.marker));
            continue;
          }
          // &end: never shown in the preview (the raw text keeps it), and it
          // carries NOTHING — its preceding marker separated the content from
          // the terminator; the next sentence brings its own break.
          if (f.cmd.kind === 'end') continue;
          // A pending margin glyph rides across a heading onto the next
          // chapter's first paragraph: an anchor introduces what FOLLOWS,
          // and the outline files it under that chapter too (2026-11-28 —
          // "shouldn't we just make it make sense").
          // Otherwise a block command fragment → render its result, no diff.
          // &meta renders nothing. All share this sentence's id.
          flush();
          // Glyphs waiting for the next paragraph (a zone or anchor just
          // before) open a placeholder's first paragraph: it stands in for
          // the prose they introduce (2026-12-06 — they skipped the lorem
          // ipsum for the paragraph after it). The break they carried is
          // spent; a placeholder decides its own by context.
          let lead = '';
          if (f.cmd.kind === 'placeholder' && pendingMarginGlyphs.length) {
            lead = pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, /*margin*/ true)).join('');
            pendingMarginGlyphs = [];
            pendingCarriedCls = '';
          }
          const html = this.renderBlockCommandFrag(f.cmd, id, changed, f.marker, out, isDeleteProposal, lead);
          if (html) out.push(html);
          continue;
        }
        // A zone alone (its own sentence, or a block of one) is anchor
        // family too: a margin glyph on the next paragraph, its break
        // carried over (quality.js).
        if (f.kind === 'prose' && cmdLib) {
          const z = this.zoneOnly(f.text);
          if (z) {
            pendingMarginGlyphs.push({ cmd: z, id, changed });
            pendingCarriedCls = strongestCls(pendingCarriedCls, this.markerClass(f.marker));
            continue;
          }
        }
        // Prose fragment. TRAILING inline anchors/sketches (the tight
        // canonize form leaves "…prev.\n&sketch#id{label}" at a piece's end)
        // introduce what FOLLOWS — promote them to the next paragraph's
        // margin glyph instead of letting them dangle (and wrap) at the tail
        // of the previous line. Trailing &end tokens just vanish.
        let pieceText = f.text;
        const promotedGlyphs = []; // become pending only AFTER this piece's own attach check
        if (window.WriteSysCommand && window.WriteSysCommand.findInline) {
          for (;;) {
            const cmds = window.WriteSysCommand.findInline(pieceText);
            if (!cmds.length) break;
            const last = cmds[cmds.length - 1];
            const chars = Array.from(pieceText);
            const tail = chars.slice(last.end).join('');
            if (tail.trim() !== '') break; // genuinely mid-text — leave inline
            if (last.kind === 'anchor' || last.kind === 'sketch' || last.kind === 'zone') {
              promotedGlyphs.push({ cmd: last, id, changed: suggestion !== undefined });
            } else if (last.kind !== 'end') {
              break; // references/placeholders stay in the flow
            }
            pieceText = chars.slice(0, last.start).join('').replace(/\s+$/, '');
          }
        }
        let cls = this.markerClass(f.marker);
        // A lone-prose suggestion that REMOVES the committed break: the
        // paragraph still opens where it did (committed class) and the
        // struck ¶/§ at its head says the break is going — a removal shows
        // in place; the join is what the push does, not what the preview
        // shows (2026-11-09). A type change (§ ↔ ¶) follows the suggestion.
        if (!cls && loneProse && diffableProse) {
          cls = this.markerClass(this.leadingMarker(canonCommitted));
        }
        const body = this.stripLeadingMarker(pieceText);
        let inner;
        if (f.kind === 'prose' && diffableProse) {
          // A prose edit → word-level diff vs. the committed prose, then
          // render any inline &reference/&anchor tokens that survived the diff
          // as links/markers (they're escaped as &amp;… in the diff HTML).
          // Applies to the LONE prose fragment even when suggested commands
          // ride along in the same sentence (they render blue separately).
          inner = this.renderInlineCommandsInHtml(renderDiffHTML(origProse, body, this._dmp()));
          // Glyph diff: if this lone prose's leading structural break was
          // added or removed by the suggestion, show a §/¶ glyph (green added,
          // struck removed) so the break change is reviewable. Lone-prose
          // only — with commands in the sentence the marker often belongs to
          // (or is carried by) the command fragment, not this prose.
          if (loneProse) {
            const glyph = this.markerGlyphDiff(this.leadingMarker(canonCommitted), f.marker);
            if (glyph) inner = glyph + inner;
          }
        } else {
          inner = this.applyInlineFormatting(body);
        }
        inner = this.stampNoteHosts(inner, id); // footnote bodies carry the host id
        inner = keepInlineSpaces(inner); // a space between two tags survives a page break
        if (deletedLeadGlyph) {
          inner = deletedLeadGlyph + inner;
          deletedLeadGlyph = '';
        }
        const sugRow = sugRows[id];
        const sugClass = (suggestion !== undefined ? ' has-suggestion' : '')
          + (isDeleteProposal ? ' suggested-delete' : '')
          + (suggestion !== undefined && sugRow && sugRow.user_id !== viewer ? ' suggestion-others' : '')
          + (staleMap[id] && staleMap[id].length ? ' has-stale-sugg' : '');
        let span = `<span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${inner}</span>`;
        // Em-dash glue reads the EFFECTIVE text (what the push will write);
        // a pending deletion has none of its own — transparent.
        const glue = isDeleteProposal ? null : dashGlue(body);
        // Pending margin glyphs attach to THIS paragraph, absolutely placed
        // in the left margin aligned to its top; the carried break class wins
        // over the prose's own weaker one.
        // A carried marker (from a command line) never overrides an explicit
        // indent: "\n\n&sketch{}\n\tPara" is an INDENTED paragraph — the \n\n
        // was breathing room around the command, not a section break.
        cls = cls === 'indented' ? cls : strongestCls(cls, pendingCarriedCls);
        pendingCarriedCls = '';
        if (pendingMarginGlyphs.length) {
          const glyphs = pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, /*margin*/ true)).join('');
          pendingMarginGlyphs = [];
          if (!cls && openP) {
            // Mid-paragraph: the glyphs join the OPEN paragraph — never force
            // a paragraph break just to host a marker.
            openP.spans.push(glyphs);
            openP.glue.push(null);
            if (openP.cls.indexOf('has-anchor-margin') === -1) {
              openP.cls = (openP.cls ? openP.cls + ' ' : '') + 'has-anchor-margin';
            }
            if (promotedGlyphs.length) pendingMarginGlyphs.push(...promotedGlyphs);
            pushProse(cls, span, glue);
            continue;
          }
          span = glyphs + span;
          cls = (cls ? cls + ' ' : '') + 'has-anchor-margin';
        }
        if (promotedGlyphs.length) pendingMarginGlyphs.push(...promotedGlyphs);
        pushProse(cls, span, glue);
      }
    }
    // Anchors with no following prose anywhere: attach to the last open
    // paragraph, else fall back to a quiet standalone line.
    if (pendingMarginGlyphs.length) {
      if (openP) {
        openP.spans.unshift(pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, true)).join(''));
        openP.glue.unshift(null);
        openP.cls = (openP.cls ? openP.cls + ' ' : '') + 'has-anchor-margin';
      } else {
        // No prose anywhere to host them: quiet standalone line, NON-margin.
        out.push(`<div class="cmd-anchor">${pendingMarginGlyphs.map((g) => this.anchorGlyphHTML(g.cmd, g.id, g.changed, false)).join('')}</div>`);
      }
      pendingMarginGlyphs = [];
    }

    flush();
    return out.join('\n');
  },

  // stripLeadingMarker removes a single leading \n\n or \n\t (structural) so
  // it doesn't appear in visible text — the marker only chooses the block.
  stripLeadingMarker(text) {
    const t = String(text == null ? '' : text);
    if (t.startsWith('\n\n') || t.startsWith('\n\t')) return t.slice(2);
    if (t.startsWith('\t')) return t.slice(1); // bare tab after a \n\n delimiter
    return t;
  },

  // leadingMarker returns the leading structural marker of a text ('\n\n',
  // '\n\t', or '').
  leadingMarker(text) {
    const t = String(text == null ? '' : text);
    if (t.startsWith('\n\n')) return '\n\n';
    if (t.startsWith('\n\t')) return '\n\t';
    return '';
  },

  // placeholderBreakClass: a placeholder is typed flush on its own line
  // ("\n\n&placeholder{…}" — nobody tabs a command), so its own marker says
  // nothing about the paragraph it stands in for. Decide like a reader
  // would, from what precedes it in the flow: after a paragraph (prose or
  // another placeholder) it is a FOLLOWER → indented; after a heading, a
  // part page, or nothing it OPENS the section → the marker's own class
  // (section-break gap, flush). Invisible scaffolding (&meta, &end, a quiet
  // anchor line) is looked through. An explicit "\n\t" stays an indent.
  placeholderBreakClass(markerCls, out) {
    if (markerCls === 'indented') return markerCls;
    for (let i = out.length - 1; i >= 0; i--) {
      const h = out[i];
      if (/^<div class="cmd-(meta|end|anchor)[ "]/.test(h)) continue;
      if (/^<p[ >]/.test(h) || /^<div class="cmd-placeholder[ "]/.test(h)) return 'indented';
      return markerCls;
    }
    return markerCls;
  },

  // markerClass maps a fragment's leading structural marker to its paragraph
  // break class: '\n\n' → section-break, '\n\t' → indented, else ''.
  markerClass(marker) {
    return marker === '\n\n' ? 'section-break' : (marker === '\n\t' ? 'indented' : '');
  },

  // markerGlyphDiff returns a glyph indicator when a suggestion changed a
  // sentence's leading structural break: green §/¶ if a break was added,
  // struck-through §/¶ if removed. Returns '' when unchanged. § = section
  // (\n\n), ¶ = paragraph (\n\t) — the glyphs come from text-markers.js
  // (script-global SECTION_GLYPH/PARAGRAPH_GLYPH; it loads first).
  markerGlyphDiff(committedMarker, effectiveMarker) {
    if (committedMarker === effectiveMarker) return '';
    const glyph = (m) => (m === '\n\n' ? SECTION_GLYPH : (m === '\n\t' ? PARAGRAPH_GLYPH : ''));
    if (!committedMarker && effectiveMarker) {
      // Break added.
      return `<span class="marker-added">${glyph(effectiveMarker)}</span>`;
    }
    if (committedMarker && !effectiveMarker) {
      // Break removed.
      return `<span class="marker-removed">${glyph(committedMarker)}</span>`;
    }
    // Break type changed (\n\n <-> \n\t): show old struck + new green.
    return `<span class="marker-removed">${glyph(committedMarker)}</span><span class="marker-added">${glyph(effectiveMarker)}</span>`;
  },

  _dmp() {
    if (this.__dmp === undefined) {
      this.__dmp = (typeof diff_match_patch !== 'undefined') ? new diff_match_patch() : null;
    }
    return this.__dmp;
  },

  // renderBlockCommandFrag renders a parsed block command as its structural
  // element (heading / part page / anchor marker), or nothing for &meta. The
  // .sentence span carries the given id so the fragment is hoverable/
  // annotatable and shares identity with the rest of the sentence.
  // `deleted`: the sentence's suggestion is a pending DELETION, so this
  // committed command is what's being struck. A placeholder shows that the
  // way struck prose does — crossed out — but stays BLUE like any suggested
  // command (2026-11-28: a deleted placeholder rendered plain blue, nothing
  // said it was going).
  // `lead` (placeholders): margin glyphs to open its first paragraph.
  renderBlockCommandFrag(cmd, id, changed, marker, out, deleted = false, lead = '') {
    // Structural break class from the fragment's leading marker. A block
    // placeholder decides by CONTEXT instead (placeholderBreakClass).
    let markerCls = this.markerClass(marker);
    if (cmd.kind === 'placeholder') {
      markerCls = this.placeholderBreakClass(markerCls, out || []);
      const lib = window.WriteSysPlaceholder;
      const spec = window.WriteSysCommand.placeholderSpec(cmd.args);
      const delClass = deleted ? ' suggested-delete' : '';
      const sugClass = (changed ? ' has-suggestion' : '') + delClass;
      if (!lib || !spec.valid) {
        // Mis-syntaxed placeholder prints as literal prose (PLACEHOLDER_PLAN.md).
        return `<p${lead ? ' class="has-anchor-margin"' : ''}>${lead}<span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${escapeHTML(cmd.raw)}</span></p>`;
      }
      if (spec.unit === 'paragraphs') {
        return lib.blockHTML(spec, cmd.slug, id, changed, escapeHTML, markerCls, deleted, lead);
      }
      // A sentences-unit placeholder alone on its line: a one-run paragraph.
      const chCls = (changed ? ' cmd-suggested' : '') + delClass + (lead ? ' has-anchor-margin' : '');
      return `<p class="ph-line${markerCls ? ' ' + markerCls : ''}${chCls}">${lead}<span class="sentence${sugClass}" data-sentence-id="${escapeHTML(id)}">${lib.inlineHTML(spec, cmd.slug)}</span></p>`;
    }
    if (cmd.kind === 'meta') {
      // A changed &meta renders as a small blue marker (it's otherwise
      // invisible) so the author can find and click it; unchanged is hidden.
      if (changed) {
        return `<div class="cmd-meta cmd-suggested"><span class="sentence" data-sentence-id="${escapeHTML(id)}" title="changed setting — click to view">⚙</span></div>`;
      }
      return `<div class="cmd-meta" hidden><span class="sentence" data-sentence-id="${escapeHTML(id)}"></span></div>`;
    }
    if (cmd.kind === 'end') {
      // Region terminator: NEVER rendered in the preview — it exists in the
      // raw text (suggest-edit shows it) and that's the only place it should.
      const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
      return `<div class="cmd-end"${slugAttr} hidden><span class="sentence" data-sentence-id="${escapeHTML(id)}"></span></div>`;
    }
    const form = window.WriteSysCommand && window.WriteSysCommand.structuralForm(cmd.raw);
    if (!form) return null;
    const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
    const chCls = changed ? ' cmd-suggested' : '';
    // A block anchor renders as a ⚓ glyph marker (grey; hover reveals its
    // label). The label itself is outline metadata, never shown as book text.
    // (Normally the ⚓ rides inline at the start of the following paragraph —
    // see the render loop; this block form is the fallback when an anchor has
    // no following prose in its sentence.)
    if (form.glyph) {
      return `<${form.tag} class="${form.cls}${chCls}"${slugAttr}>${this.anchorGlyphHTML(cmd, id, changed)}</${form.tag}>`;
    }
    // Heading shows the LABEL only. The description is outline metadata and is
    // never rendered in the book (it appears in the left-margin outline nav).
    const inner = `<span class="sentence" data-sentence-id="${escapeHTML(id)}">${this.applyInlineFormatting(form.visible)}</span>`;
    return `<${form.tag} class="${form.cls}${chCls}"${slugAttr}>${inner}</${form.tag}>`;
  },

  // anchorGlyphHTML renders the ⚓ marker span for a block anchor: grey, hover
  // reveals the label (outline metadata, never book text). Shared by the
  // leading-anchor path (margin=true → pulled into the left margin, aligned to
  // the following paragraph's top) and the standalone fallback (margin=false →
  // its own quiet ⚓ line). The span carries the sentence id so the anchor is
  // hoverable/annotatable like any fragment.
  anchorGlyphHTML(cmd, id, changed, margin) {
    if (cmd.kind === 'zone') return this.zoneGlyphHTML(cmd, { id, changed, inline: !margin });
    const label = (cmd.args && cmd.args[0]) || '';
    const titleAttr = label ? ` title="${escapeHTML(label)}"` : '';
    const chCls = changed ? ' cmd-suggested' : '';
    const marginCls = margin ? ' cmd-anchor-margin' : '';
    const slugAttr = cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '';
    // A placed sketch region's opener wears the SKETCH icon (click →
    // navigate to the group's widget); plain anchors keep the ⚓.
    if (cmd.kind === 'sketch') {
      const icon = window.WriteSysIcons && window.WriteSysIcons.goto ? window.WriteSysIcons.goto(11) : '↗';
      return `<span class="sentence cmd-anchor-glyph cmd-sketch-glyph${marginCls}${chCls}" data-sentence-id="${escapeHTML(id)}"${slugAttr}${titleAttr} aria-label="sketch">${icon}</span>`;
    }
    return `<span class="sentence cmd-anchor-glyph${marginCls}${chCls}" data-sentence-id="${escapeHTML(id)}"${slugAttr}${titleAttr} aria-label="anchor">⚓</span>`;
  },

  // zoneOnly(text): the parsed &zone when a fragment's text is nothing but
  // one zone command (after its leading marker), else null.
  zoneOnly(text) {
    const t = this.stripLeadingMarker(text).trim();
    const cmd = window.WriteSysCommand && window.WriteSysCommand.parse(t);
    return cmd && cmd.kind === 'zone' && cmd.raw === t ? cmd : null;
  },

  // zoneGlyphHTML: the zone's glyph (quality.js owns it) for eyes that can
  // see quality; for anyone else the invisible span every unknown command
  // gets.
  zoneGlyphHTML(cmd, o = {}) {
    const Q = window.WriteSysQuality;
    if (!Q || !this.canSeeZones()) {
      const args = cmd.args && cmd.args.length ? ` data-args="${escapeHTML(cmd.args.join(''))}"` : '';
      return `<span class="inline-cmd" data-kind="zone"${args} aria-hidden="true"></span>`;
    }
    return Q.glyphHTML(cmd, o);
  },

  // HTML escaping uses the shared escapeHTML from text-markers.js (loaded
  // before this file on every page that uses the renderer) — no private copy.

  // *text* and _text_ both italicize (markdown's two spellings). Underscore
  // emphasis never applies INTRAWORD (snake_case stays literal) — the
  // lookarounds require a non-word (or edge) character on the outside.
  // emphasize: the manuscript's Markdown subset — **bold** / __bold__ and
  // *italics* / _italics_ (underscores never intraword). Bold runs first so
  // `***x***` and `*it **bold** it*` nest. Bold is <b>, never <strong>:
  // in the diff renderer <strong> means "inserted text" (green).
  emphasize(escaped) {
    return escaped
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^\w])__([^_]+)__(?=[^\w]|$)/g, '$1<b>$2</b>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
  },

  applyInlineFormatting(text) {
    // Inline &-commands (&reference / &anchor) are rendered specially; the
    // rest of the text gets escape + *italics*. We find command ranges on the
    // RAW text (correct offsets), then process each non-command span normally.
    const cmds = (window.WriteSysCommand && window.WriteSysCommand.findInline)
      ? window.WriteSysCommand.findInline(text)
      : [];
    if (cmds.length === 0) {
      return this.emphasize(escapeHTML(text));
    }
    const chars = Array.from(text);
    let out = '';
    let pos = 0;
    for (const c of cmds) {
      const before = chars.slice(pos, c.start).join('');
      out += this.emphasize(escapeHTML(before));
      out += this.renderInlineCommand(c);
      pos = c.end;
    }
    out += this.emphasize(escapeHTML(chars.slice(pos).join('')));
    return out;
  },

  // renderInlineCommand renders a single inline &reference/&anchor. A
  // reference resolves against the slug map (from the outline); a resolvable
  // one is a link that scrolls to its target, a dangling one shows a broken
  // marker. An inline anchor is an invisible target span.
  // canSeeMarkers / canSeeCommandGlyphs: visibility gates (2026-09-09).
  // Markers need the see-markers action (author/editor bundles) AND the
  // user's display toggle (settings "Markers", off by default). General
  // command glyphs in diffs ride "editingness" — manage-suggestions —
  // because someone who reviews edits must know a command sits there.
  // The server stays the real gate for data; these hide affordances.
  canSeeMarkers() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'see-markers')
      && window.WriteSysMarkerSymbols && window.WriteSysMarkerSymbols.display);
  },
  // Zones are scored by the author; they show with the Quality view's gate,
  // which is Attention's.
  canSeeZones() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'see-attention'));
  },
  canSeeCommandGlyphs() {
    return !!(window.WriteSysActions
      && window.WriteSysActions.has(window.WriteSysActions.currentManuscriptId(), 'manage-suggestions'));
  },

  // opts.inline (2026-11-28): a surface with NO margin — the suggest-edit
  // modal's formatted panes, the history dialog — gets an anchor's ⚓ IN the
  // prose (cmd-anchor-inline); the page's default is the margin glyph.
  renderInlineCommand(c, opts = {}) {
    if (c.kind === 'marker' || c.kind === 'mark') {
      // &marker#slug / &mark#slug are DISPLAY commands: a committed marker
      // stays visible as its shape (settings "Markers") — but only for
      // eyes with see-markers AND the display toggle on; everyone else
      // gets the invisible span like any unknown.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const args = (c.args && c.args.length ? ` data-args="${escapeHTML(c.args.join(''))}"` : '')
        + markerWeightAttr(c.args);
      if (!this.canSeeMarkers()) {
        return `<span class="inline-cmd" data-kind="${escapeHTML(c.kind)}"${slug}${args} aria-hidden="true"></span>`;
      }
      const glyph = window.WriteSysMarkerSymbols
        ? window.WriteSysMarkerSymbols.svgFor(c.slug) : CMD_DIAMOND_SVG;
      return `<span class="cmd-diamond cmd-diamond-marker" data-kind="${escapeHTML(c.kind)}"${slug}${args}`
        + ` title="${escapeHTML(c.raw || '&' + c.kind)}">${glyph}</span>`;
    }
    if (c.kind === 'footnote') {
      // &footnote{text} (FOOTNOTES_PLAN.md): the body rides inline in the
      // host sentence's HTML; Paged.js floats it (float: footnote, book.css)
      // into the page's footnote area and leaves the call at this spot.
      // stampNoteHosts() gives it the host's sentence id — a footnote IS
      // its host sentence (§5). The Markdown subset applies inside (emphasize).
      const text = (c.args || []).join('');
      return `<span class="fn-body">${this.emphasize(escapeHTML(text))}</span>`;
    }
    if (c.kind === 'fix') {
      // &fix{…} is a DISPLAY command: its contents render exactly as the
      // unwrapped prose would (escape + *emphasis*), bold and purple — a
      // fix-me the author can SEE without hunting a note.
      const content = (c.args || []).join('');
      return `<span class="cmd-fix" title="fix">${this.emphasize(escapeHTML(content))}</span>`;
    }
    if (c.kind === 'zone') {
      // A zone opening mid-paragraph: its glyph rides the margin at its own
      // line (in the prose on a surface with no margin).
      return this.zoneGlyphHTML(c, { inline: !!opts.inline, changed: opts.diff === 'added' });
    }
    if (c.unknown) {
      // Unknown command (generic grammar, e.g. &marker{tag}): commands are
      // invisible by default — only display commands show. The kind/args
      // land in data attributes so future tooling (mark-frequency plots)
      // can read them straight off the DOM.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const args = c.args && c.args.length ? ` data-args="${escapeHTML(c.args.join(''))}"` : '';
      return `<span class="inline-cmd" data-kind="${escapeHTML(c.kind)}"${slug}${args} aria-hidden="true"></span>`;
    }
    if (c.kind === 'end') {
      // Invisible region terminator, same treatment as an inline anchor.
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      return `<span class="inline-end"${slug} aria-hidden="true"></span>`;
    }
    if (c.kind === 'placeholder') {
      const lib = window.WriteSysPlaceholder;
      const spec = window.WriteSysCommand && window.WriteSysCommand.placeholderSpec(c.args || []);
      if (!lib || !spec || !spec.valid || spec.unit !== 'sentences') {
        // Mis-syntax — including a paragraphs-form riding mid-line, which
        // must be alone on its line — prints as literal prose.
        return escapeHTML(c.raw || '');
      }
      return lib.inlineHTML(spec, c.slug);
    }
    if (c.kind === 'anchor' || c.kind === 'sketch') {
      const slug = c.slug ? ` data-slug="${escapeHTML(c.slug)}"` : '';
      const label = (c.args && c.args[0]) || c.slug || '';
      const titleAttr = label ? ` title="${escapeHTML(label)}"` : '';
      // The zero-width target stays inline (scroll anchor). The VISIBLE
      // marker of an inline ANCHOR rides the LEFT MARGIN at its own line
      // (cmd-anchor-margin + cmd-anchor-margin-inline: absolute, top auto —
      // the static y of where it sits in the prose; layoutMarginGlyphs pins
      // it into the gutter like a block anchor's), so the prose closes up
      // — Andrew, 2026-11-28: "like with block anchors rather than between
      // the sentences". A placed SKETCH region keeps its in-prose icon
      // (click → its widget) — 2026-08-22's inline start to an anchored
      // section.
      const isSketch = c.kind === 'sketch';
      const icon = isSketch && window.WriteSysIcons && window.WriteSysIcons.goto
        ? window.WriteSysIcons.goto(11) : (isSketch ? '↗' : '⚓');
      const cls = isSketch
        ? 'cmd-anchor-glyph cmd-anchor-inline cmd-sketch-glyph'
        : (opts.inline ? 'cmd-anchor-glyph cmd-anchor-inline' : 'cmd-anchor-glyph cmd-anchor-margin cmd-anchor-margin-inline');
      return `<span class="inline-anchor"${slug} aria-hidden="true"></span>`
        + `<span class="${cls}"${slug}${titleAttr} aria-label="${isSketch ? 'sketch' : 'anchor'}">${icon}</span>`;
    }
    // reference
    const slugMap = (window.WriteSysOutline && window.WriteSysOutline.slugMap) || {};
    const targetId = c.slug ? slugMap[c.slug] : undefined;
    const notes = c.notes ? escapeHTML(c.notes) : ('↪ ' + escapeHTML(c.slug || ''));
    if (targetId) {
      return `<a class="inline-ref" data-ref-target="${escapeHTML(targetId)}" title="${escapeHTML(c.slug)}">${notes}</a>`;
    }
    return `<span class="inline-ref broken" title="unresolved reference: ${escapeHTML(c.slug || '')}">${notes}</span>`;
  },

  // stampNoteHosts: every footnote body in a sentence's rendered HTML —
  // committed (renderInlineCommand) or diffed (suggestion-diff.js renderDiffHTML)
  // — becomes a fragment of the host sentence: same class, same
  // data-sentence-id, so hover / selection / notes pane / the edit modal
  // treat it as the sentence (FOOTNOTES_PLAN.md §5). data-fn-ordinal
  // numbers the LIVE notes in order (the modal's caret target); a note
  // struck by a suggestion (fn-removed) is not in the text being edited and
  // gets none.
  stampNoteHosts(html, id) {
    if (!html || html.indexOf('fn-body') < 0) return html;
    let k = 0;
    return html.replace(/<span class="fn-body( fn-removed| fn-added)?"/g, (m, mod) => {
      const ord = mod === ' fn-removed' ? '' : ` data-fn-ordinal="${k++}"`;
      return `<span class="sentence fn-body${mod || ''}" data-sentence-id="${escapeHTML(id)}"${ord}`;
    });
  },

  // renderInlineCommandsInHtml post-processes diff HTML (already escaped, so
  // '&' is '&amp;') to turn any surviving inline &reference/&anchor tokens
  // into links/markers. Used on a suggested prose fragment's diff output so a
  // reference in edited prose still renders as a link. Tokens that straddle a
  // <del>/<strong> boundary are left as-is (rare; they read as diff text).
  renderInlineCommandsInHtml(html, opts = {}) {
    // The diff stream wraps removals in <del> and additions in <strong>.
    // Split on those wrappers and process each piece EXACTLY once with its
    // diff context — an invisible command that was ADDED or REMOVED shows a
    // DIAMOND in the diff color (otherwise the reviewer can't tell anything
    // changed); unchanged ones stay invisible. One pass per piece also
    // guarantees generated markup (diamond tooltips carry the raw command)
    // is never re-scanned.
    const wrap = /(<del\b[^>]*>)([\s\S]*?)(<\/del>)|(<strong\b[^>]*>)([\s\S]*?)(<\/strong>)/g;
    let out = '';
    let pos = 0;
    let m;
    while ((m = wrap.exec(html)) !== null) {
      out += this.renderCmdTokensInHtml(html.slice(pos, m.index), '', opts);
      if (m[1]) out += m[1] + this.renderCmdTokensInHtml(m[2], 'removed', opts) + m[3];
      else out += m[4] + this.renderCmdTokensInHtml(m[5], 'added', opts) + m[6];
      pos = m.index + m[0].length;
    }
    out += this.renderCmdTokensInHtml(html.slice(pos), '', opts);
    return out;
  },

  // renderCmdTokensInHtml replaces command tokens in one escaped-HTML piece.
  // Find CANDIDATE tokens (&amp;word, optional #slug, any brace groups),
  // then let command.js parse() — the grammar's one owner — decide. This
  // retired the hand-duplicated keyword regex (CODE_REVIEW_AUG_2026.md
  // §3.1/#15): new keywords and the generic unknown-command grammar flow
  // through automatically. Only kinds the inline renderer actually handles
  // are replaced; anything else (a block command riding mid-prose, a parse
  // failure) stays literal, as before. diffState ('added'/'removed'/'')
  // turns an added/removed UNKNOWN command into a diff-colored ◆ (color
  // inherits from the surrounding del/strong; hover shows the raw command).
  // Known kinds keep their live rendering even while pending (glyphs,
  // links, hatches — 2026-09-09: considered diamonding these too, decided
  // against; the pending affordances are part of the product).
  renderCmdTokensInHtml(html, diffState, opts = {}) {
    const re = /&amp;[a-z]+(?:#[a-z0-9-]+)*(?:\{[^{}]*\})*/g;
    const unescape = (s) => String(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const INLINE_KINDS = { reference: true, anchor: true, placeholder: true, sketch: true, end: true, footnote: true };
    return html.replace(re, (m) => {
      const cmd = window.WriteSysCommand && window.WriteSysCommand.parse(unescape(m));
      if (!cmd || cmd.raw !== unescape(m)) return m; // not a command → literal
      if (!cmd.unknown && !INLINE_KINDS[cmd.kind]) return m; // block kind mid-prose → literal
      // &fix DISPLAYS, even in diffs; a suggested &zone shows as a zone.
      const displays = cmd.kind === 'fix' || (cmd.kind === 'zone' && diffState === 'added');
      if (cmd.unknown && diffState && !displays) {
        const isMarker = cmd.kind === 'marker' || cmd.kind === 'mark';
        // A SUGGESTED marker carries the same data-kind/data-slug/data-args
        // as a committed one, plus data-diff, so the attention envelope
        // (attention.js _harvest) follows the EFFECTIVE text the reader
        // sees: an added marker fires, a removed one is skipped. Without
        // these the diff diamond was invisible to the harvest — a suggested
        // #pressure→#twist shaped nothing (2026-09-10).
        const dataAttrs = isMarker
          ? ` data-kind="${escapeHTML(cmd.kind)}"`
            + (cmd.slug ? ` data-slug="${escapeHTML(cmd.slug)}"` : '')
            + (cmd.args && cmd.args.length ? ` data-args="${escapeHTML(cmd.args.join(''))}"` : '')
            + markerWeightAttr(cmd.args)
            + ` data-diff="${diffState}"`
          : '';
        // Editingness gates the glyph: without manage-suggestions the
        // command leaves no VISIBLE trace in the diff. A marker still keeps
        // its invisible data span — an alpha-reader's envelope must track
        // the suggested text they are shown.
        if (!this.canSeeCommandGlyphs()) {
          return isMarker ? `<span class="inline-cmd"${dataAttrs} aria-hidden="true"></span>` : '';
        }
        // A marker's custom shape rides into diffs too (color still says
        // which way); other unknowns wear the ※ reference mark.
        const glyph = window.WriteSysMarkerSymbols
          ? (isMarker ? window.WriteSysMarkerSymbols.svgFor(cmd.slug)
            : window.WriteSysMarkerSymbols.unknownSvg())
          : CMD_DIAMOND_SVG;
        return `<span class="cmd-diamond cmd-diamond-${diffState}"${dataAttrs} title="${escapeHTML(cmd.raw)}">`
          + glyph + '</span>';
      }
      return this.renderInlineCommand({
        kind: cmd.kind, slug: cmd.slug, slugs: cmd.slugs, notes: cmd.args[0] || '',
        args: cmd.args, raw: cmd.raw, unknown: !!cmd.unknown,
      }, diffState ? { ...opts, diff: diffState } : opts);
    });
  },
};

window.WriteSysRenderHTML = WriteSysRenderHTML;
