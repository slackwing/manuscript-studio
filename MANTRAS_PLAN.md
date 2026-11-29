# MANTRAS — a plug-in (2026-11-29)

Andrew: *"a piece of advice I want to keep remembering especially whenever
I'm discouraged … a board of such advice, written on notes, appear before
me whenever I hold a key down like Shift."*

## What it is

- **A plug-in feature**, off by default, switched on in settings → Plug-ins
  (`#pl-mantras`). Stored per user as `user_pref` `feature.mantras = "1"`;
  `GET /api/features` → `{"mantras": bool, "mantras_board_id": n}`,
  `PUT /api/features/{name} {"on"}` (api/handlers/features.go). The
  landing payload (`api/home`) carries the same `features` map.
- **A system board** (061 `board.system = 'mantras'`): created when the
  feature goes on (`EnsureSystemBoard`, idempotent, one per user per kind),
  soft-deleted when it goes off. Named "Mantras"; un-renamable,
  un-deletable, rescoping refused, no rules of its own (409s in
  handlers/boards.go); its notes are picked in code — `MantraNotes`: the
  user's live, uncompleted notes tagged `mantra` (any case). The sort
  (060) stays the user's. The landing's Boards section shows it as a card
  without a delete; its page shows a plain heading, no Delete, no rules
  editor (home.js `board-system`).
- **The veil** (web/js/mantras.js, styles in chrome.css): HOLD Shift
  (either) for `HOLD_MS` = 600 ms → the whole screen — every pane of a
  split, the tab strip too — fades to the Mantras board's notes, read-only
  at the standard sticky-note width, centred in a forming square
  (`WriteSysNoteWidget.squareCols(n)` = ⌈√n⌉, the note modal's tiling:
  1, 1×2, 2+1, 2×2, 3+2, 3×2, 3×2+1 …). Release → fades away.

## Design notes

- **Containment**: the veil is the one deliberate exception to AGENTS.md
  N16 — a glance over the whole screen is the point. So it lives in the
  SHELL document only; every panel iframe runs the same key logic and
  reports to `window.top.WriteSysMantras` (`show` / `hide`). The shell
  reads `api/features` once at load and again on `refresh()` (the
  settings toggle calls it, and `WriteSysHome.reload()` for the board).
- **A tap is typing**: capitals, shift-click, shift-arrows all press Shift
  briefly. Only a HOLD counts — 600 ms with no other key, pointer or wheel
  in between; any of those cancels until Shift is released; a Shift that
  arrives with Ctrl/Alt/Meta is ignored. The veil takes no pointer events.
- Mobile has no Shift; the board is the way in there.

## Tests

- Go: `TestSystemBoardMantras` (ensure idempotent, listed with its kind,
  notes by tag any case, completed excluded, goes with the feature).
- JS: `tests/test-mantras.js` — toggle via the settings panel; board card
  and page; API refusals; Shift hold from inside a panel; tap / Shift+key /
  Shift+click show nothing; split pane coverage; off again.
