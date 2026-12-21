# Live collaboration UX precedents for OpenMarch

Researched 2026-12-21 from primary sources: help centres, engineering blogs, manuals and source code. Drill-writing software was excluded on purpose. **[unverified]** marks a claim that rests only on a search-result excerpt, because the page blocked automated fetching (403) and I did not work around that, or that I could not confirm at all.

---

## 1. Design and whiteboard tools

### Figma

- **Presence:** "Users see the cursors and selections of all active participants." Avatars sit in the top-right toolbar, and clicking one makes you follow that person. https://www.figma.com/blog/multiplayer-editing-in-figma/
- **Follow and spotlight:** Following draws "a colored border … around your canvas, matching their avatar color", with a message at the top and a **Stop following** button. Spotlight ("Spotlight me") gives viewers "a few seconds to decline" before they switch to your view. The presenter's avatar gets a dashed border and a follower count. Someone can also send you an **Ask to spotlight** request. The presenter is not told when someone follows them. https://help.figma.com/hc/en-us/articles/360040322673
- **Cursor limits:** Figma shows at most 200 cursors and gives priority to people who can edit. Cursors of people being followed are always shown. There are at most 500 participants; anyone past that gets a static view-only file. https://help.figma.com/hc/en-us/articles/1500006775761
- **Cursor chat:** `/` to type; shown live, not stored, gone 5 s after you stop typing. https://help.figma.com/hc/en-us/articles/4403130802199
- **Conflicts:** Last writer wins per property ("we pick the latest change"), and the server has the final say. Deleted objects live on only in the deleter's undo buffer. https://www.figma.com/blog/how-figmas-multiplayer-technology-works/
- **Sharing:** **Share** (top right) offers an email invite and a copyable link, with _can view_ (which includes **follow** and comment) or _can edit_. https://help.figma.com/hc/en-us/articles/360040531773

### Sketch

- Up to **three** avatars show in the toolbar, and "The colored circles around avatars match the colors of their cursors."
- **Follow:** Following stops when you zoom or click the canvas, **or when the person you follow becomes inactive**. People can turn off "Allow Users to Follow you", and the Mac app tells someone when you follow them.
- **Editing and undo:** You see another person's edit only "after they complete an action". You "only … undo your own actions." If someone deleted an object you changed while offline, "we won't be able to apply changes to that object."
- Source for all of the above: https://www.sketch.com/docs/sharing-and-collaborating/real-time-collaboration/

### tldraw (SDK)

- **Presence** holds "cursor position, selected shapes, and viewport bounds", plus a name and a random colour. The server settles conflicts. https://tldraw.dev/sdk-features/collaboration
- **Follow:** Any canvas action, pan, zoom or manual page change ends following. Following goes along when the followed person changes page. If A follows B and B follows C, A follows C. The canvas border takes their colour. `zoomToUser` is a one-off jump without following. https://tldraw.dev/sdk-features/user-following
- **Timers:** A collaborator counts as idle after 3 s and inactive after 60 s, checked every 1.2 s. https://tldraw.dev/reference/editor/TldrawOptions
- **Off-screen cursors:** "a small directional arrow at the viewport edge pointing toward the collaborator", filled with their colour and kept the same size at any zoom. https://cdn.jsdelivr.net/npm/tldraw@5.1.1/src/lib/overlays/CollaboratorHintOverlayUtil.ts

### Excalidraw (source code)

- **Update rate:** Pointer and drag changes go out together every **33 ms** "so a cursor and what it moves arrive together", as timestamped `[t,x,y]` samples. Moving-pointer batches may be dropped when the connection is busy; a stop (40 ms without movement) or a button change never is. https://github.com/excalidraw/excalidraw/blob/master/packages/excalidraw/pointerBatcher.ts
- **Idle states:** A user becomes **idle** after 60 s without input and reports **active** every 3 s. A hidden tab marks the user **away**. https://github.com/excalidraw/excalidraw/blob/master/packages/common/src/constants.ts and `excalidraw-app/collab/Collab.tsx`

### Miro **[unverified]**

- "Bring everyone to me" turns on auto-follow for everyone on the board. Only paid plans have it, and owners and editors start it. Hiding cursors is a per-person setting. help.miro.com returned 403. https://help.miro.com/hc/articles/360013358479

### Google Slides (a sequence of pages, the closest match to OpenMarch pages)

- **Follow:** Click someone's avatar to "jump to whatever slide they are on". Following ends when they refresh or leave, or when **you** edit, comment, select another slide or start a slideshow. The post builds "upon the existing feature to see what slide your colleague is on." https://support.google.com/docs/answer/12815819 and https://workspaceupdates.googleblog.com/2022/12/follow-collaborator-google-slides.html
- **Live pointers** (2023) are **off by default**. View > Live pointers has separate switches for showing your pointer and for showing others'. https://workspaceupdates.googleblog.com/2023/09/collaborate-more-seamlessly-with-live-pointers-google-slides.html
- **Google Docs history:** Version history gives each editor a colour and shows their edits in it. "Show editors" lists who last changed a passage. https://workspaceupdates.googleblog.com/2021/05/view-more-context-on-google-docs-edits-with-show-editors.html

---

## 2. Time-based tools (DAWs, video, review)

### Descript: the most direct precedent

- Cursor Presence shows teammates' cursors in the editor. "The composition selector shows who's currently working where."
- **The time problem, in Descript's own words:** "make sure you're at the same playhead position … if you're at different timestamps, their edits may not be visible to you."
- Labs feature, Business/Enterprise only; turning it off affects only your view.
- https://help.descript.com/collaboration/cursor-presence

### Soundation (browser DAW)

- "see your co-creators' cursors and every action as if they're sitting at the same computer", and "Every move you make is 100% synced in real-time." To start: create a project, click Share, invite. The page says nothing about shared playheads or playback. https://soundation.com/studio-tools/collaborate

### Soundtrap

- Live Collab lets several people "make and see changes to a tune in real time". It launched in 2022 as an opt-in beta. https://www.engadget.com/spotify-soundtrap-live-collaboration-144749614.html
- Comments sit "right on the timeline". https://blog.soundtrap.com/collaboration/
- **[unverified]** An education page says "presence indicators" show who is working on a project.

### BandLab **[unverified]**

- Live Sessions are described only by third-party guides, which disagree with each other. The official help centre returned 403. I could not confirm live cursors or a shared playhead.

### openDAW

- Collaborators appear by name, and "a small coloured dot at the panel headers" shows where each person is working. The post says this is "without the distraction of live cursors cluttering your view." https://buttondown.com/opendaw/archive/live-collaboration-is-here-u1f30f/

### Ableton Link (tempo and phase only)

- Link shares **tempo, beat phase and (optionally) start/stop**. It does not share song position or edits. It has no leader: any peer can change the tempo and the others adopt it. A peer that joins takes on the session's tempo and phase, while peers already in the session aren't disturbed. https://ableton.github.io/link
- In Live, the Link toggle "will display the number of peers". If you press play while others are already playing, Live shows a progress bar and **waits for the next quantum before starting** so you land in phase. https://www.ableton.com/en/live-manual/12/synchronizing-with-link-tempo-follower-and-midi/

### Avid Pro Tools Cloud Collaboration (not live)

- You upload and download by hand. Per-track arrows turn **green** when there are changes to send or fetch, and **blue** once the track is in the cloud. Artist Chat is built in. https://www.soundonsound.com/techniques/part-2-cloud-collaboration-pro-tools-125
- **[unverified]** An "ownership indicator" stops two people from changing the same track. avid.com returned 403.

### DaVinci Resolve (multi-user)

- "Automatic bin and timeline locking let multiple people work without overwriting each others work." Collaborators "see and accept" changes in the viewer, and the changes apply only when they accept them. Resolve can compare and merge timeline versions and has built-in chat. https://www.blackmagicdesign.com/products/davinciresolve/collaboration
- **[unverified, older manuals]** Whoever opens a bin first locks it, and a badge shows who holds the lock. Clips with changes waiting are highlighted, and refresh badges appear on the Edit and Fusion pages.

### Adobe Premiere Pro (Productions / project locking)

- A project opened for writing shows as "in use by another user". Other people can open it read-only, where they can copy elements and play sequences but not edit. https://community.adobe.com/t5/premiere-pro/faq-what-is-project-locking-and-how-do-i-use-it/m-p/9431268
- **[unverified]** The Project Locked dialog names who has write access. helpx.adobe.com returned 403.

### Frame.io (review)

- Comments are pinned to a timecode and appear as bubbles under the play bar. **Range comments** are a bubble "with a long tail" from point A to point B. You set the range with I/O or by dragging brackets, and previewing a range comment plays only that range. https://help.frame.io/en/articles/9105251-commenting-on-your-media
- Frame.io's Presence feature (2018) gives "a real-time indication when a teammate is viewing the same asset as you." https://blog.frame.io/?p=5734

### Nuke Studio / Hiero Sync Review

- One person hosts. Viewer state, timeline edits and "playback controls" are synced. "Each participant has a named and color-coded cursor", with a name and colour each person chooses. A manual push (Ctrl/Cmd+P) fixes drift. https://learn.foundry.com/nuke/Content/timeline_environment/syncreview/sync_review.html

### SyncSketch and cineSync (synced review) **[unverified, 403]**

- In SyncSketch, anyone can **Start Presenting**. The presenter controls playback, timeline and zoom/pan, and attendees can **Leave Sync** and **Join Sync**. In cineSync you can take control of a session. https://support.syncsketch.com/hc/en-us/articles/32393989404564

### Apple SharePlay (AVPlaybackCoordinator): the best-documented "play together" model

- "if the user pauses, everyone else should pause, too." A **suspension** separates one person from the group, for example an alarm, a stall or **scrubbing** ("to keep random video frames from flashing in front of everybody during scrubbing"). When the suspension ends, that person rejoins the group's current time, and can optionally propose a new time. Coordinators wait until everyone is ready, then all start together. https://developer.apple.com/videos/play/wwdc2021/10225/

### Not researched or nothing found

Logic Pro, GarageBand: no live co-editing found. Loom: not researched.

---

## 3. Presence plumbing

- **Update rate:** Liveblocks throttles to 100 ms by default; its tutorial lowers that to 16 ms for 60 fps. https://liveblocks.io/docs/tutorial/react/getting-started/live-cursors
  - Excalidraw sends every 33 ms with timestamped samples (see above).
- **Interpolation:** Liveblocks compares three approaches. https://liveblocks.io/blog/how-to-animate-multiplayer-cursors
  - CSS transitions: use `linear`, not ease.
  - Springs: "far smoother", with low latency.
  - Splines (perfect-cursors): the most accurate path, but slightly delayed.
- **Timeouts:**
  - Yjs marks a client offline after **30 s** without updates. https://docs.yjs.dev/api/about-awareness
  - tldraw: idle after 3 s, inactive after 60 s.
  - Excalidraw: idle after 60 s; a hidden tab means away.
- **Colours:** Each person gets one colour, used everywhere: cursor, avatar ring, follow border (Sketch, Figma, tldraw). tldraw assigns it at random; Nuke lets the user choose.

---

## 4. Patterns most tools agree on

1. **The facepile is the control centre:** avatars ringed in the person's colour, and a click follows them (Figma, Sketch, Slides, tldraw).
2. **One colour per person** for cursor, selection, avatar ring and follow border.
3. **Following is easy to leave:** your own pan, zoom, edit or page change ends it. A coloured frame and a Stop bar show it is on.
4. **Leading is opt-in for followers:** spotlight with seconds to decline (Figma), leave/rejoin sync (SyncSketch).
5. **Sequence presence beats cursors:** "what slide your colleague is on" came before live pointers (Slides). openDAW and Descript skip or limit cursors.
6. **Time breaks plain cursors** (Descript). No tool I found shows several playheads at once, so this is ours to design.
7. **Shared playback is a separate mode** (Link, SharePlay, SyncSketch, Nuke). Inside it, local scrubbing is a private suspension (SharePlay).
8. **Last writer wins per property, undo only your own actions** (Figma, Sketch). Only heavy pro tools lock (Resolve, Premiere, Pro Tools), and they show who holds the lock.
9. **Hiding cursors is a personal setting** (Slides, Descript, Miro). Chat is ephemeral, and history is a separate colour-coded surface.

---

## 5. Recommendations for OpenMarch

**Who is here**

1. **Facepile at the top right of the window.** Show up to 3 avatars ringed in each person's colour, then "+N" (Sketch shows three; Figma's avatars sit in the toolbar). Clicking an avatar means **Follow**. A hover menu offers **Go to** (a one-off jump to their page and view, like tldraw's `zoomToUser`), **Follow** and, for yourself, **Present**.
2. **One colour per person per show**, chosen when they join and never reused while they are connected. Use it for the cursor, selection halo, playhead, range band and avatar ring (Sketch, tldraw). The palette should avoid the colours marchers' section colours use, because remote selection is drawn as a **halo around dots**, never as a fill.
3. **Away states:**
   - Ring dimmed after 60 s without input (Excalidraw and tldraw both use 60 s).
   - "Away" when the window is hidden or minimized (Excalidraw).
   - Dropped from the facepile after 30 s without a heartbeat (Yjs).
   - A heartbeat every 3 s while active (Excalidraw).

**On the field**

4. **Live cursors on the field:** an arrow plus a name label in the person's colour. Send position at **~30 Hz** (every 33 ms), batched with timestamps, and send the cursor together with whatever it is dragging (Excalidraw). Animate with a spring (Liveblocks), hide it when the pointer leaves the field, and fade the label after 3 s without movement (tldraw's idle timer).
5. **Cursors at a different time are shown as ghosts.** If a collaborator's playhead is on another page or count, draw their cursor at 40% opacity with a small "p.12" badge. Descript warns that at different timestamps their edits "may not be visible to you", and the badge says why the dots don't match.
6. **Remote selection:** a halo in the person's colour around each selected dot or shape (Figma shows "cursors and selections"), plus a small name tag at the selection's corner.
7. **Off-screen arrow:** when a collaborator's cursor is outside your field view, draw a small arrow in their colour at the field edge pointing toward it (tldraw's hint overlay).

**On the timeline (the new part)**

8. **Other people's playheads:** a thin 1 px line in their colour with an **initials flag on the ruler**. It stays in the ruler and page strip, not across every lane, so several stay readable. Off-screen playheads get a chevron at the ruler edge. No direct precedent; this extends Descript's composition selector and Slides' "which slide".
9. **Page presence dots:** a small coloured dot per person on the page they are on in the page strip, so it reads well even at low zoom (openDAW's header dots, Slides' "what slide your colleague is on").
10. **Remote ranges and loops:** a translucent band in their colour **in the ruler only**, with the same bubble-and-tail shape Frame.io uses for range comments. It never shades the lanes.
11. **Remote playback:** don't stream playhead positions. Send **play, pause and seek events** with the start count, wall-clock time and tempo, and let each client animate the remote playhead itself. A correction heartbeat at ~2 Hz keeps it in line. Show a ▶ badge on their avatar while they play. Link and SharePlay likewise share transport state, not positions.

**Following and presenting**

12. **Follow means view plus time.** Following matches their field camera **and** their playhead and page, including while they play. While you follow, draw a 2 px frame in their colour around the window and a bar reading "Following Sam · Stop" (Figma, tldraw). Following ends when you pan, zoom, scrub, select or edit, or when they go inactive or leave (tldraw, Slides, Sketch).
13. **Present** (Figma's spotlight, Miro's "bring everyone"): followers get **3 s to decline**, then follow automatically (Figma). The presenter's play and pause drive everyone. A follower who scrubs is **suspended**, and the scrub isn't shared. **Rejoin** snaps back to the presenter's current time (SharePlay, SyncSketch Leave/Join Sync). Show the follower count on the presenter's avatar (Figma).
14. **Play together:** when you join a session that is already playing, start at the **next count boundary** rather than mid-count (Ableton Link's quantized start). When the presenter presses play, wait until every follower has the audio loaded (SharePlay waits for everyone to be ready).

**Editing and conflicts**

15. **Free editing, last writer wins per property, no hard locks in the first pass** (Figma, Sketch). Undo covers only your own changes (Sketch; Figma's undo principle).
16. **Soft claim instead of a lock:** when you start dragging dots that someone else has selected, show their halo plus an inline note "Sam has these selected". Nothing is blocked; a lighter version of Resolve's badge and Premiere's "in use".
17. **Changes from others:**
    - Flash the changed dots or page in the author's colour for about 1 s, like Resolve's "changes available" highlights. **[proposal; thin precedent]**
    - If something you are dragging is deleted under you, cancel your drag and show an inline note at the spot, "Sam deleted 3 marchers". Sketch can't apply changes to deleted objects either.
    - Colour-code history by author, as in Google Docs version history and Show editors.

**Joining and sharing**

18. **Share button** at the top right: invite by email plus **Copy link** with **can view / can edit** (Figma). Viewers can follow and see presence; editors' cursors take priority if a cap is needed (Figma).
19. **What a joiner sees first:** the show opens at the inviter's **current page**, as a one-off "Go to" without following, with the facepile visible. A one-time hint reads "Click an avatar to follow." During a presentation, recommendation 13 applies instead.
20. **Personal switches:** View > Show collaborator cursors, and Show collaborator playheads. Both affect only your own view (Slides, Descript, Miro). Cursor chat with `/`, fading 5 s after you stop typing (Figma), can come in a later pass.
