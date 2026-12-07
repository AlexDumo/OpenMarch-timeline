---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: tap-along
title: Tap along to a live recording to line the counts up
summary: In Edit music, play the music and tap T on every count. Stop the music to review the take, choose how closely the counts follow your taps, and Keep it. Works for the whole piece or one section, with holds for fermatas and applause.
status: open
questions:
  - Tap the whole piece once, then fix one section by tapping it again. Did both feel like the same gesture? Anything confusing about where a take starts and ends?
  - Which "Follow my taps" setting did you keep (One tempo, Loosely, Closely), and for what kind of music?
  - Did H for a hold (a fermata, applause) work the way you expected? Was the "No taps for … s" question in the review clear?
  - After Keep, did the "≈ 112" labels read better than exact numbers? Did anything you expected to see go missing?
  - Were the review lines about how the take joins the counts before and after it clear and right?
---

Open the demo show, then press **Edit music** (Shift+T). Use **Import > Audio
file…** in the Edit music bar to bring in a live recording of your own (a
rubato ballad, a piece with a fermata or applause, or one with a sudden tempo
change works best).

**What to try**

- Put the playhead at the very start, press Space, and tap **T** on every
  count from the first note. Your first tap becomes count 1 and the music
  slides to meet it. Press Space to stop: the review opens and the lanes show
  the take.
- Switch **Follow my taps** between One tempo, Loosely and Closely and watch
  the tempo lane redraw. Press **Enter** (or Keep) to keep it, **Esc** to
  discard. Undo takes it back in one step.
- At a fermata or applause, press **H** and stop tapping until the music
  moves on. If you just stop tapping, the review asks whether the silence is a
  hold or counts you didn't tap.
- Tap one section again: click in the music a little before it, press Space,
  and tap through it. Or drag along the measures lane to select counts first:
  the take then covers exactly those counts.
- If all your taps feel a little late (Bluetooth headphones), use
  **Tap timing: Earlier** in the review. It's remembered on this computer.
- With the music stopped, T still finds a tempo the old way.

**Not in this build:** listening to a take with clicks before you Keep it
(Keep, listen with the metronome, and Undo if it's wrong), the tempo shown in
video exports, and setting a time signature after tapping without moving the
counts (#1558).
