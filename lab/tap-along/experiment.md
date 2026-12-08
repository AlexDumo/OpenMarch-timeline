---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: tap-along
title: Tap along to a live recording to line the counts up
summary: In Edit music, open Tap tempo, pick Tap along, press Play and tap T on every count. Stop the music to review the take, choose how closely the counts follow your taps, and Keep it. Works for the whole piece or one section, with holds for fermatas and applause.
status: open
questions:
  - Tap the whole piece once, then fix one section by tapping it again. Did both feel like the same gesture? Anything confusing about where a take starts and ends?
  - Which "Follow my taps" setting did you keep (One tempo, Loosely, Closely), and for what kind of music?
  - Pressing Play while armed is "A count" or "A hold". Which did you use, and did the start of the take land where you expected?
  - Before Keep, did playing the take sound and look like what Keep gave you (holds included)?
  - Did Calibrate's result match how your taps felt? Did takes line up better after it?
  - Did any T press not count? If the panel said why ("too soon after the one before", "the music hadn't started"), what was it?
  - Did H for a hold (a fermata, applause) work the way you expected? Was the "No taps for … s" question in the review clear?
  - After Keep, did the "≈ 112" labels read better than exact numbers? Did anything you expected to see go missing?
  - Were the review lines about how the take joins the counts before and after it clear and right?
---

Open the demo show, then press **Edit music** (Shift+T). Use **Import > Audio
file…** in the Edit music bar to bring in a live recording of your own (a
rubato ballad, a piece with a fermata or applause, or one with a sudden tempo
change works best).

**What to try**

- Click **Tap tempo** in the Edit music bar. It opens on the **Tap along**
  tab, armed (red). Under **Pressing Play is**, choose **A count** (where the
  music starts is a count, so your first tap is the next one) or **A hold**
  (that count is held until your first tap: an intro, applause).
- Put the playhead where you want to start and press Space. Tap **T** on
  every count after that. Press Space to stop: the review opens and the lanes
  show the take. If a press doesn't count, the panel says why.
- While the review is open, press Space to hear the take: the music, the
  metronome and the field all follow it, holds included, before you Keep.
- Switch **Follow my taps** between One tempo, Loosely and Closely and watch
  the tempo lane redraw. Press **Enter** (or Keep) to keep it, **Esc** (or
  Discard) to drop it and try again. Undo takes back a kept take in one step.
  A long review scrolls; many guesses fold behind **Show**.
- At a fermata or applause, press **H** and stop tapping until the music
  moves on. If you just stop tapping, the review asks whether the silence is a
  hold or counts you didn't tap.
- Tap one section again: put the playhead on its first count, press Space,
  and tap through it. Or drag along the measures lane to select counts first:
  the take then covers exactly those counts.
- Press **Calibrate** at the bottom of the Tap along tab and tap along to the
  clicks. It measures how late your taps land (Bluetooth headphones too) and
  corrects every take from then on. It's remembered on this computer.
- The **Find a tempo** tab is tap tempo the old way. The panel opens on the
  tab you left it on.

**Not in this build:** the tempo shown in video exports, and setting a time
signature after tapping without moving the counts (#1558).
