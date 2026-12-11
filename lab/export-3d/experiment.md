---
# The lab reads this file when this branch's test build is published.
# Keep `id` stable: feedback is filed under it.
id: export-3d
title: Export the 3D View to video
summary: The Export video dialog can film the show in the 3D View, following the Director cameras cuts or one camera throughout. This first build draws it as the live 3D View looks (Draft).
status: open
questions:
  - Did the video follow your Director cameras cuts and transitions the way the 3D View plays them?
  - How long did the export take, for how long a show, at which size and frame rate?
  - Was anything in the video wrong or missing compared with the 3D View (performers, props, crowd, venue)?
  - Was it clear what Picture does in the Export video dialog?
---

Open a show with music and a few pages.

**What to try**

- In Preview, turn on **Director Mode** and make a few cuts between cameras. Give one a
  **Crossfade** or a **Smooth move** (right-click the cut, **Transition**).
- Open **Export** and the **Video** tab. Set **Picture** to **Director cameras**, pick a
  size and frame rate, and export. The progress line says **Loading the 3D View…** while
  the venue, crowd and performers load, then draws each frame.
- Export again with **Picture** set to one camera, such as **Front row**: the whole show from
  that camera.
- Watch the video next to the 3D View playing the same cuts.

This build draws the picture as the live 3D View does (Draft). A Full quality that draws
everything at full detail comes next. On Linux the file is WebM for now.
