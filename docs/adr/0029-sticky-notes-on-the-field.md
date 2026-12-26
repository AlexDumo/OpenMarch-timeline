# 0029: Sticky notes sit on the field for a count, a run of pages or the whole show

- Status: accepted
- Date: 2026-12-26

## Context

Designers want to write short notes on the field itself, beside each page's notes in the inspector:
who leads a form, what to watch for on one count. Many of these are about a single moment, and a
note that covered the drill while it played would be in the way.

## Decision

- **A table of its own, `sticky_notes`.** A note belongs to the field and the show, not to
  performers, so it isn't a cue. It has a box, HTML text, a text size, a paper color and when it
  shows.
- **When a note shows is one of three.** `beat_id`: only while paused on that count. `first_page_id`
  and `last_page_id`: on those pages and the ones between, moving into them too, paused or playing.
  None of them: always. A check keeps the two kinds apart.
- **The box is kept in steps, by its middle.** `x` is steps right of the center line and `y` steps
  behind the front sideline. The text stays upright when the view turns, and a note keeps covering
  the same part of the field from either side. The height is the text's, measured in the app when
  the text, size or width changes, so other apps can place the note without laying out the text.
- **Notes draw over everything on the field**, performers included, on opaque paper.
- **Page and count edits carry notes in the same undo step.** Deleting a page shortens a run and
  removes a note that was only there. Splitting a page keeps the note on both halves. A deleted
  count's notes go to the next count. Importing music puts them on the count at the same place.
- **The first note marks the file as version 27.** An older app would show the show without its
  notes and lose their places as pages change, so it says the file needs a newer version instead.
  Files without notes keep their version. Version 26 is kept for shapes at a count.
- **The timeline shows them on a Sticky notes lane**, there while the show has notes: a bar over a
  run of pages, a mark on one count.

## Consequences

- Printed charts, exported video and the phone app don't show the notes yet.
- The lane isn't a cue lane: it has no cue type, and "Add a lane" doesn't list it.
