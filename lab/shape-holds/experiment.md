---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: shape-holds
title: "Changing a shape with held marchers: A or B?"
summary: "A shape whose marchers are partly or wholly held can now be changed on any page, never refused. The build has two versions of what that does to the held marchers. A: the change moves their whole hold, so the earlier page changes too. B: the change starts on the page you're on, the held marchers walk there like everyone else, and the rest of the hold goes on from the new spot. Switch between them at the bottom left and try both."
status: open
mode: basic
variants:
  - id: hold-moves
    label: A
    description: "The hold moves: changing a held marcher changes every page of its hold, the earlier ones too"
  - id: walks
    label: B
    description: "Walks: a change starts on this page; held marchers walk here and stay held from the new spot"
questions:
  - "Hold 3 of a box's marchers from page 4 through page 5, then turn the box on page 5. Go back to page 4. In A and in B, was page 4 what you expected?"
  - "Hold a whole box over pages 4 to 6 and nudge it on page 5. A moves it on every page; B makes a short walk on page 5 and holds the new spot on page 6. Which did you mean when you nudged it?"
  - "In B, moving a whole hold means changing it on the hold's first page. In A, making held marchers walk means ending the hold first. Which way round felt more natural?"
  - "Drag one held marcher on its own, then change the whole box. Did both do the same thing to it, in each version?"
  - "Which version would you keep, A or B, and why?"
---

The **Version** switch at the bottom left picks **A** or **B**. Switching keeps the
show and your changes, so you can undo, switch and try the same thing again.

**What to try** (Basic)

1. Select 8 marchers and place a box on page 4 (Shapes tab in the inspector).
2. Select 3 of them, right-click page 5's box on the timeline and choose
   **Hold from last keyframe**.
3. On page 5, click the box to select all of it and turn or drag it. Watch which
   hold bars light up while you drag.
4. Go back to page 4 and look at the box there. Then **Undo**: it all goes back
   in one step.
5. Switch the version and do steps 3 and 4 again.

**Also try**

- Hold the whole box through pages 5 and 6 (pick a hold style in the
  inspector, such as Mark time), then nudge it on page 5. Look at pages 4 and 6.
- Drag just one held marcher on page 5, undo, then change the whole box.
- In Expert, put the start flag partway into page 5 and change the box.

**What each version does**

- **A, the hold moves.** Changing a held marcher moves its whole hold, so it
  stands on its new spot on the earlier pages too. In a partly held box, those
  marchers are still listed in page 4's box but stand off their spots there
  (open rings). If every member is held, the box changes on every page of the
  hold and nobody walks.
- **B, walks.** A change never changes anything at or before the page's start.
  Held marchers walk to their new spots on this page like everyone else, and
  the rest of the hold (with its hold style) goes on from the new spot. To move
  a whole hold, change it on the hold's first page.
