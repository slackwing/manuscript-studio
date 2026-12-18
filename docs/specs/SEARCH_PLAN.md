# Search

A research helper: everything a writer kept about one thing — scattered
across sticky notes, pads, sketch variations and the manuscript — gathered
on one page, each piece where it lives.

## The rule

One phrase, matched **exactly**: word for word and in order, case ignored,
any run of whitespace in the query matching any run in the text (a phrase
may wrap a line), straight and curly quotes interchangeable. "harbor
road" finds "Harbor Road" and "harbor⏎road", never "harbor" or
"road" alone. The rule is `internal/search` (`Compile`, `Find`); the
browser's twin, `web/js/search-phrase.js`, exists only for what the server
can't do for it (the top bar's title match, a note copy re-finding its
occurrence after an edit). Both run `tests/fixtures/search-phrase-cases.json`.

No index: a search reads the caller's notes, pads, sketches and the latest
version of each manuscript they may see (`see-manuscript`) and matches in Go
— a few thousand rows. If that ever stops being instant, an index slots in
behind `search.Store`.

## The top bar

Typing suggests manuscripts and pads whose **title** holds the phrase (a
manuscript's display name or its slug). The first row is the search itself
and is selected: **Enter opens a new search tab**; arrowing down picks a
title instead. Every Enter is its own tab — several searches stay open.

## The search tab

A tab of type `search` (key `q<id>`, id = when it was asked), labelled with
the magnifier and the terms; its panel is `search.html?id=…&q=…`, and the
pin's name IS the query. `GET /api/search?q=` returns:

- **notes** — the caller's live notes (not completed, not hidden) whose own
  text holds the phrase, **once per occurrence**, newest created first. A
  blank note showing only its default (its sentence, its sketch) isn't
  searched: that text is found at its source. Each occurrence is THE note
  tile (`notes/note-tile.mjs`, the landing's) with the note's `find` option
  (`notes/note-find.mjs`): its text scrolls inside the note's square and
  the occurrence is marked. The copies are live and follow each other's
  edits, each re-finding its own occurrence.
- **cards** — one per occurrence in a pad's prose, a sketch variation or a
  manuscript, newest created first across kinds: a pad's or variation's
  creation, a sentence's first writing (the oldest row of its
  `previous_sentence_id` lineage). The match shows with up to 3 non-blank
  lines and 40 words on each side, an ellipsis where the text goes on.

Caps: 200 note occurrences, 300 cards (the newest are kept; the page says
so).

## Landing on a hit

A card is a link; the shell's router opens its tab, or focuses it and
forwards the hash.

- **Pad prose** — `pad.html?scratchpad_id=N#scratchpad=N&find=<match>&near=<block>.<offset>`:
  the hit's textblock as the server read the doc (`scratchpad.TextBlocks`),
  the offset in its text. `web/scratchpad/find.mjs` re-reads the block the
  same way, finds the match nearest that offset (the pad may have changed),
  scrolls it to the middle and flashes it.
- **A sketch** — the same, plus `&sketch=&variation=`, `near=<offset>.<text length>`:
  the widget's rendered preview is searched near the proportional spot.
  A sketch homed in no pad gets a card that doesn't open.
- **The manuscript** — `./?manuscript_id=N#at=<sentence>`: the book's own
  scroll-and-flash.

The flash is a CSS highlight (`::highlight(ms-find-flash)`), so nothing in
the document changes.
