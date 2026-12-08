---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: camera-lane
title: A camera lane that cuts between 3D View cameras
summary: Preview's timeline has a new Cameras lane, so camera work happens in Preview, where the drill is locked. Each cut on it switches the 3D View to one of the venue's cameras at a count, and "Play Cameras lane" in the 3D View plays those cuts as the show plays.
status: open
questions:
  - Was it clear how to add a cut, move it and change its camera?
  - When you played the show with Play Cameras lane on, did the 3D View switch cameras on the counts you expected?
  - After you changed a tempo or deleted counts, were the cuts still where you wanted them?
  - Was it clear what happened when you removed a camera a cut uses?
  - Was clicking cameras on the field, paused or playing, easier than the Cut to camera menu?
---

Open a show with a few pages, then open the **3D View**. Keep the editor and
the 3D View side by side.

**What to try**

- Switch the editor to **Preview** (the Editor / Preview switch, or Alt+P). The
  **Cameras** lane is under the pages in Preview's timeline. It isn't in the
  Editor.
- Move the playhead to a count. In the Cameras lane, click **Cut to camera**
  and choose a camera. Add two more cuts at other counts, to other cameras.
- Preview also draws every camera on the field, where it stands, with a wedge
  over what it sees. Click one to cut to it at the playhead. The camera showing
  at that moment is lit.
- With **Play Cameras lane** on in the 3D View (below), press Play and click
  cameras on the field as the show runs: each click cuts to that camera on the
  count playing, like a live TV switcher. Play it again to watch your cuts.
- Drag a cut sideways to another count. It snaps to page lines and measures.
  Hold Alt to drag it freely.
- Right-click a cut (or press and hold it on a tablet). Try **Change camera**
  and **Delete cut**. Undo (Ctrl+Z, ⌘Z on a Mac) takes back each change. In
  Preview, Undo only takes back camera cuts: once they're all undone it greys
  out and says why, and your drill edits stay.
- In the 3D View, open the camera menu at the top left and choose **Play Cameras
  lane**. Press Play in Preview: the 3D View cuts to each camera on its
  count. Scrub the playhead too.
- Drag in the 3D View, or choose a camera from its menu: Play Cameras lane turns
  off and the view stays where it was.
- Change a tempo, or delete a few counts before a cut. Check the cuts stay on
  their counts.
- In the 3D View, choose **Edit cameras…**. Cameras the lane uses have a small
  badge with how many cuts. Remove one: it asks first. The cut then reads
  **Missing camera** on the lane, and the 3D View shows a wide shot there.

Fades between cameras come in a later step. Each cut is instant for now.
