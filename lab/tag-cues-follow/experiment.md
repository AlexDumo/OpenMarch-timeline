---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: tag-cues-follow
title: Cues that follow a tag or section
summary: With every member of a tag or section selected, the field's right-click menu offers "Soloists tag ▸" or "Trumpet section ▸". Cues made there follow the group, so a marcher added to it later gets them too.
status: open
questions:
  - Did you find "… tag ▸" and "… section ▸" in the field's right-click menu when you expected to? Was it clear why they appear only when the whole tag or section is selected?
  - After adding a marcher to the tag, did they pick up the tag's cues the way you expected?
  - When a marcher had their own cue on the same count as the tag's, did their own cue winning make sense?
---

Open a demo show, switch to **Expert** (top right), and go to the timeline.

**What to try**

- Select two or three marchers. In the inspector, press **New tag** and name it
  "Soloists".
- Keep them selected, pause the playhead on a count, and right-click one of them on
  the field. Pick **Soloists tag ▸ Facing ▸ Back**. They turn to the back.
- Select one more marcher and add them to the tag (**Add to tag** in the
  inspector). They turn to the back too, from the same count: the cue follows the
  tag.
- Select only some of the Soloists and right-click: there is no "Soloists tag"
  entry, only the usual cues for the selection.
- Select a whole section (Select ▸ Section) and right-click: **… section ▸** works
  the same way for the section.
- Give one Soloist their own cue on the same count (plain **Facing ▸ Front**): their
  own cue wins over the tag's.

**Good to know**

- A cue made the usual way after selecting by tag still stays with the marchers
  who were selected; only the "… tag ▸" entries follow the tag.
- Deleting a tag deletes its cues for now. Asking first comes in a later step.
- Colors and shapes (Dot style) come in the next step.
