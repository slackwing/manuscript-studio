// THE note component — every place a note shows (book margin, pad float and
// block, modal, landing / board / daily tiles, mantras veil) mounts it. The
// parts are modules:
//   note-model.mjs       colours, dimensions, task types, predicates (no DOM)
//   note-controls.mjs    two-click, ★ scorer, not-saved mark, recency, dims sync
//   note-chips.mjs       dimension dropdowns, colour circle / dot, eye, square
//   note-tags.mjs        the tag row, the manuscript chip, tag autocomplete
//   note-element.mjs     buildNoteElement — the note itself
//   note-controller.mjs  createNoteController (one behaviour, every surface),
//                        mountLiveNote, settled()
//   note-events.mjs      subscribe — what happened to a note, for every
//                        surface in the document that shows it
//   note-uncreated.mjs   buildUncreatedNote — the card a note is born from
//   note-criteria.mjs    the criteria row and matcher (rules, filters)
//   note-find.mjs        the `find` option: a found range, marked + scrolled to
//   note-tile.mjs        buildNoteTile — a note in a grid, with its caption
// Modules import what they need; classic scripts reach the same API as
// window.WriteSysNoteWidget until they become modules too.
import { COLORS, typeColor, squareCols } from './note-model.mjs';
import { buildDimChip, buildColorDot, buildNoteSquare } from './note-chips.mjs';
import { buildNoteElement } from './note-element.mjs';
import { createNoteController, mountLiveNote, settled } from './note-controller.mjs';
import { buildUncreatedNote } from './note-uncreated.mjs';
import { subscribe } from './note-events.mjs';
import { buildCriteriaRow, criteriaMatches } from './note-criteria.mjs';
import { buildNoteTile, tileRecord, followNoteChange } from './note-tile.mjs';

export const WriteSysNoteWidget = Object.freeze({
  COLORS,
  typeColor,
  squareCols,
  buildNoteElement,
  createNoteController,
  mountLiveNote,
  settled,
  subscribe,
  buildUncreatedNote,
  buildNoteSquare,
  buildDimChip,
  buildColorDot,
  buildCriteriaRow,
  criteriaMatches,
  buildNoteTile,
  tileRecord,
  followNoteChange,
});
window.WriteSysNoteWidget = WriteSysNoteWidget;
