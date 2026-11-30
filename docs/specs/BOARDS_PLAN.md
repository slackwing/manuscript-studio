# Boards (2026-11-25) — as built

Andrew's ask: *"new concept alongside manuscripts, scratchpads, and notes:
boards. should appear below scratchpads, above notes in the home page. a
board opens in a new tab and is a collection of notes just like daily
tasks … the top of the board should show the same exact component used to
configure daily tasks in settings, except show it on the board itself. the
user can configure what notes they'd like to see here … so i can look at
all notes tagged X or all 'would hone' notes … and save that view as a
board. one additional need unique to board is a manuscript picker:
multiple manuscripts can be picked, or none (meaning all are eligible).
build this into the component so that a boolean toggles this off in the
manuscript settings where it's not needed."*

## Model

- `board` (059): `board_id, user_id, name, manuscript_ids int[] (empty =
  all), created_at, updated_at, deleted_at` — soft-deleted like pads.
- Rules reuse `daily_rule` with a nullable `board_id`: NULL = the user's
  daily-task rules (unchanged); set = that board's rules. Same selectors
  (`task_type, priority, impact, color, blocked, tags`) and the same cap
  column `max_per_day` (a board reads it as "at most N notes through this
  rule", -1 = unlimited, the board default). `daily_rule_tag` unchanged.
- A board's notes (`ListBoardNotes` → `ApplyBoardRules`): the viewer's live,
  uncompleted notes whose manuscript (stamped `manuscript_id`, else the book
  of the primary sentence placement) is in `manuscript_ids` (or any, when
  empty); no rules → all of them; else a note shows when ANY rule matches
  it (a rule ANDs its selectors, as on the daily board) and that rule has
  quota. Newest-updated first. No pins, no date seeding, no 16 cap.

## Sort (060, 2026-11-25)

Applied AFTER the rules; saved per board (`board.sort`), chosen with a chip
in the board head:

- **recent** (default): the viewer's last-touched notes first (newest touch
  first — `note_touch` holds at most 3), then newest-updated — the ↗
  picker's order.
- **manuscript**: notes placed on a sentence first — by manuscript (the
  board's picked order, else id), the current text before older versions,
  then sentence order — then everything else in *recent* order. A note
  merely linked to a manuscript (no sentence) counts as "everything else".

The rule cap is a chip dropdown — `∞` or `≤ N` — never a bare -1.

## API

`GET/POST /api/boards`, `GET/PUT/DELETE /api/boards/{id}`,
`GET/POST /api/boards/{id}/rules`, `DELETE /api/boards/{id}/rules/{rule_id}`
(`api/handlers/boards.go`). `GET /api/boards/{id}` returns `{board, rules,
notes, manuscripts}` — the page's one fetch; `manuscripts` is the picker's
list (the viewer's manuscripts). `GET /api/home` carries `boards` (with
`note_count`) for the landing section.

## UI

- **Shared editor** `web/notes/rules-editor.js` (`WriteSysRulesEditor.mount`):
  the criteria chip-row (note-widget.js `buildCriteriaRow`) + cap + Add,
  the saved rules as chip rows with ×, an optional **manuscript picker**
  (toggle chips; none on = all). `forDaily()` binds it to `api/daily-rules`
  (settings page, picker off); `forBoard(id)` to the board's rules (picker
  on, default cap ∞).
- **Board page** = a landing VIEW, `home.html?view=board&board_id=N`
  (home.js): the name (an input, saves on change, renames the tab), Delete,
  the editor, then the notes grid (the same cards as the landing — free
  notes editable in place). Opened as a **tab** (tabs.js type `board`, key
  `b<id>`, like a pad's named tab); standalone links route to the shell.
- **Landing**: a Boards section between Scratchpads and Notes — a card per
  board (the title the user set on the board page, defaulting to
  "Untitled M/D" like a pad; the note count; ×) and a ghost "+" that
  creates a board and opens its tab.

## Later

- Daily tasks as a special per-manuscript board (Andrew's hunch): the
  model already allows it — a board with `manuscript_ids = [m]`, the daily
  rules as its rules, plus the pins/seed/16 policy as a board *kind*.

## System boards (061, 2026-11-29)

A plug-in can own a board the system creates and removes with the feature
(`board.system`, one live row per user per kind — partial unique index).
First: **Mantras** (MANTRAS_PLAN.md). A system board keeps its name and
scope (PUT with name/manuscript_ids → 409), cannot be deleted (409 — it goes
with the feature), takes no rules (409) and picks its notes in code
(`BoardNotes` branches on `b.System`); its sort is still the user's. The
landing card has no delete and the page a plain heading, no Delete, no rules
editor (`home.js`, `.board-system`). `EnsureSystemBoard` / `DeleteSystemBoard`
in boards.go; `SystemBoardNames` maps kind → name.

## Criteria — one vocabulary, both directions (2026-11-29)

`internal/database/criteria.go`. What a board asks of a note is a
**Criteria** (task type, priority, impact, colour, blocked, tags-all-of,
manuscript scope; nil = any). A rule is Criteria (`RuleCriteria`), the
board's manuscript scope is Criteria, a system board's pick is Criteria
(`MantrasCriteria`); `And` conjoins them (the rule inside the scope). Two
dual operations, with a tested law (`criteria_test.go`):

- `Matches(note)` — the filter. `ruleMatches` (daily board, boards) and the
  Mantras pick go through it; tag names compare case-insensitively.
- `Prescribe()` — the smallest patch that makes a FRESH note satisfy it:
  each set selector becomes the note's value, every tag is added, a scoped
  board stamps its first manuscript. **A note built from `Prescribe()`
  satisfies `Matches`.**

Add a selector in criteria.go (both operations) and every board, the daily
board and the "+" learn it together — never in a handler or on the client.

**Notes born on a board.** `BoardCriteria(board, rules)` is the board's
disjunction in board order; `BoardPick(board, rules, current)` is the member
the "+" satisfies — the first rule with quota left (a capped rule admits the
NEWEST matches, so a newcomer can displace an older note; the handler
re-reads the board to report `shown` truthfully). `GET /api/boards/{id}`
carries `prescription` (what a newcomer would wear — the new-note card
previews it); `POST /api/boards/{id}/notes {color?}` makes the note that way
(dims, colour, blocked, tags, manuscript stamp) → `201 {note_id,
prescription, shown}`. The board page's "+" calls it and opens the note.
