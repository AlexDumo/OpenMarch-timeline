---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: stage-cameras
title: Stage cameras saved in the show (Director step 1)
summary: The 3D View's Cameras panel has a new Stage cameras section. Stage cameras are saved in the show, kept per venue, and are what camera sequences will cut between. Each change is one step of the editor's Undo.
status: open
questions:
  - Was it clear how stage cameras differ from the views listed above them?
  - Did "New stage camera from this view" keep what you framed (position, zoom, roll, lens, focus)?
  - Did looking through a camera, moving freely, then "Update camera to this view" behave as you expected?
  - Did Undo in the editor step back through your stage camera changes, one at a time?
  - Did "Copy cameras from another venue…" give you what you wanted after switching venue?
---

Open a show, then open the **3D View**. In the camera menu at the top left,
choose **Edit cameras…**. The **Stage cameras** section is below the views.

**What to try**

- Move the view somewhere you like (try a roll, the Human eye lens or focus in
  a view's Camera settings first), then click **New stage camera from this
  view**. Type a name and press Enter.
- Open **Starting points** and add **Press box** and **End zone**.
- Click the camera button at the start of a row to **look through** it. Move
  the view around: the camera doesn't change. Look through it again to check.
- Move the view, then choose **Update camera to this view** in the row's ⋯
  menu. Look through another camera and back: it's at the new spot now.
- Rename a camera (type in its name, or **Rename** in its ⋯ menu), and
  **Delete** one.
- In the editor window, press Undo (Ctrl+Z, ⌘Z on a Mac) a few times. Each
  press takes back one stage camera change. Redo puts them back.
- Save and reopen the show: the stage cameras are still there.
- In **3D View settings → Venue**, pick another venue. Its list is empty. Use
  **Copy cameras from another venue…** to copy them over, then look through
  one. Switch back: the first venue still has its own.

Stage cameras aren't used by anything yet. The camera lane that cuts between
them comes in a later step.
