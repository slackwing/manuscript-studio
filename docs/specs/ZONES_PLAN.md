# Zones and the Quality view

A **zone** is a stretch of the book the author scores. Zones are independent
of the outline (parts, chapters, anchors): they are numbered on their own
(Zone 1, Zone 2, …) and never appear in the outline.

## The command

```
&zone{<n>,<n>,<n>}[{<notes>}]
```

- The first group is a comma list of whole numbers — the scores. The author's
  scale is two criteria from 0 to 3 (0 failed, 1 present but lacking or
  unclear, 2 mostly there, 3 absolutely there) plus a 0/1 bonus, but the view
  only reads their **total**; any count of numbers works.
- The optional second group is free text — notes on the zone. They show in
  the glyph's tooltip.
- Anything else (a word among the scores, a fraction, a third group) is an
  **unscored** zone: its glyph shows, faded, and it draws no band.
- To the server `&zone` is a generic command (`internal/sentence`
  `ParseCommand`, unknown kind): segman makes it its own sentence when it
  stands on its own line or between sentences, it counts no words, and a push
  writes it back byte for byte (`internal/sentence/zone_test.go`).

## Extent

A zone runs from its command to the next `&zone`, `&chapter`, `&part` or
`&title` — through paragraphs and past anchors. A zone written just before a
heading starts after it (its glyph rides onto the next paragraph, like an
anchor's). Text before the first zone, or after a heading and before the next
zone, is in no zone.

## The glyph

A small solid square with a wavy left edge in the left
margin where anchors go. A zone
that is its own sentence is routed exactly like an anchor
(`render-html.js` — `zoneOnly`, the anchor family's pending margin glyphs);
a zone inside a sentence rides the margin at its own line. Beside an anchor
on the same line the two stack side by side (`renderer.layoutMarginGlyphs`,
which stacks by measured width). Because an out-of-flow glyph can sit at the
end of the previous line when the sentence before it fills its line,
`WriteSysQuality.pinGlyphTop` centres a zone's glyph on the first character
after it — the line its band starts on.

A zone opening on a placeholder (2026-12-06) — `&zone{…}` as the sentence
before `&placeholder{paragraphs}…`, or on the same line
(`&zone{0,0,0} &placeholder{paragraphs}{xxl}`) — puts its glyph on the lorem
ipsum's first line: pending margin glyphs (zones and anchors alike) open a
placeholder's first paragraph, which stands in for the prose they introduce,
and `segmentFragments` splits glyphs-then-a-paragraphs-placeholder off a
line as their own-line twins (`WriteSysCommand.glyphsOnPlaceholder`; a
paragraphs placeholder can't ride mid-line). The push leaves the line as
typed; segman stores the zone and the placeholder as two sentences.

Grey at rest; while the Quality view is on it wears its tier's ink. The
tooltip reads `Zone 3 · 2 + 3 + 1 = 6` with the notes below.

## The Quality view

The chrome's third row: markers · attention · **quality** · footnotes.
Quality pins the bands on; Attention and Quality are exclusive (pinning one
releases the other; both may be off). Holding Tab still peeks at attention,
over the bands. A pinned view survives a re-render. The button is ready as
soon as the first build finishes, zones or not: with none it pins an empty
view, and the first zone written shows at once.

Each zone draws one band per page it covers, from the sheet's **right** edge
inward (attention grows from the left):

| total | reaches |
|---|---|
| 0 | the middle of the right margin — thin, still visible |
| 5 (the target) | the middle of the left margin |
| between | linear |
| 6, 7 | further, off the sheet into the gutter |

`edgeX(total) = x0 + (x5 − x0) · total / 5`, with `x0 = W − mR/2` and
`x5 = mL/2` measured per page.

Vertically a band covers its zone's lines on that page, from the sentence its
glyph opens. A zone typed inside a sentence's own text (a suggested edit:
`&zone{…} He walked…`) renders its glyph inside that sentence's span, which
the reading-order walk meets first — so such a sentence is measured in
pieces: up to the glyph for the zone before, from the glyph on for its own
(before this, the band began after that sentence, or on the next page when
it ran across a break). A zone meets the
zone that closed it at the middle of the gap between them (a line both share
belongs to the later one, where its glyph is). Across a page break a band
connects: a zone that runs on to the next page — or meets the next zone
there — runs off the bottom of its sheet and in from the top of the next,
each filling half the grey gap between them, so the shading reads as one
band. A zone closed by a heading ends at its own last line.

The band's inner edge is a mild sine wave (amplitude 2.5px, wavelength 36px)
— decoration only. Its phase runs down the whole book, so the wave stays in
step between zones and across page breaks.

Colour by tier — red (0–1), orange (2), yellow (3–4 — no yellow-green), green
(5–7). Green and red are Attention's own fills (`WriteSysAttention.FILLS`,
held equal by `test-zone-units`); the steps between are at the same
translucency. A glyph's ink is its tier's hue, solid. Width carries the
exact total, so colour is a second cue: pale tints behind text cannot be
told apart reliably on their own, and the tooltip has the numbers.

## The Zones tab

The margin's pane tabs: Outline · **Zones** · Statistics · People. Zones is
the outline by zone instead of by anchor — parts and chapters as in the
Outline, and under them "Zone 1", "Zone 2"… in reading order, filed the way
their glyphs are (a zone written just before a heading lists under it). A
zone row shows the page its glyph is on (no page count: a zone can end
mid-page); its tooltip is the glyph's, and its text wears the glyph's ink
(its tier's colour; an unscored zone stays grey). Clicking a row scrolls to the glyph;
the reading-position caret follows the scroll like the Outline's.

One implementation: `WriteSysZoneIndex` is an instance of `WriteSysOutline`
(`outline.js`) with `leaf: 'zone'` and its own element (`#zones-margin`)
and state. Gated like the glyphs (`see-attention`).

## Gate

The same as Attention: `see-attention`. Without it the zone renders as the
invisible data span every unknown command gets — no glyph, no bands, no
Quality button. As with markers, the server sends the text; the gate hides
the affordance.

## Code and tests

- `web/js/quality.js` — the parse (`spec`), tiers, geometry (`edgeX`,
  `bands`, `bandPath`), the glyph, the post-pagination harvest and overlays,
  the toggle. Built from `WriteSysPostPagination` after attention.
- `web/js/render-html.js` — routes zones like anchors; `canSeeZones`.
- `web/js/layer-toggles.js` — the Quality button; `web/js/icons.js` `quality`.
- `web/js/outline.js` — the Zones tab (`buildOutline(…, 'zone')`,
  `WriteSysZoneIndex`); `stats.js` `setPane` switches the panes.
- `tests/test-zone-units.js` (Node), `tests/test-outline-units.js` (the
  zone outline), `tests/test-quality.js` (page), the golden render
  corpus's zone cases, `internal/sentence/zone_test.go`.
