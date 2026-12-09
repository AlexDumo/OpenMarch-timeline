# 3D View web preview (temporary, fork only)

> **Remove this before the 3D View goes upstream.** This folder, the demo
> `.dots` files and the `view3d-web:*` scripts in `apps/desktop/package.json`
> exist only so other developers can try the 3D View in a browser while it is
> in development. They may live on the fork (`AlexDumo/OpenMarch-timeline`),
> including its `main` branch, but must never reach `OpenMarch/OpenMarch`.
> Before any PR to `OpenMarch/OpenMarch` that carries the 3D View, delete:
>
> - `apps/desktop/view3d-web/` (including `public/demos/`, which holds real shows,
>   and `bench/`, the GPU benchmark)
> - the `view3d-web:dev`, `view3d-web:build`, `view3d-web:build-embed`,
>   `view3d-web:deploy` and `view3d-bench` scripts in `apps/desktop/package.json`,
>   and `view3d-web/dist-embed` in `apps/desktop/.gitignore`
>
> The embed (below) is what OpenMarch Community's show pages frame, so before
> deleting this folder, move the embed somewhere that stays.

A static site that runs the 3D View window in a browser, with no Electron. It
shows a demo show, or any `.dots` file the viewer opens or drops on the page.
Viewing only: playback, cameras and the venue settings work. Settings changes
last until the page reloads, and nothing is ever saved to a file.

## Commands

From `apps/desktop`:

```bash
pnpm run view3d-web:dev      # local server with hot reload
pnpm run view3d-web:build    # static site in view3d-web/dist (demo and embed)
pnpm run view3d-web:build-embed  # the embed alone, in view3d-web/dist-embed
pnpm run view3d-web:deploy   # build, then upload to Cloudflare Pages
pnpm run view3d-bench        # GPU benchmark and captures (bench/README.md)
```

## How it works

The 3D View window reaches the rest of the app only through `window.view3d`
(`electron/preload/view3d.ts`). This folder supplies a stand-in for it, and
nothing in `src/` changes:

| `window.view3d`      | In the app                       | Here (`host.ts`)                                                         |
| -------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| `sqlRead`            | Main reads the open show         | sql.js reads the show in memory, after applying any pending migrations   |
| `on`, `hello`        | The editor sends clock/selection | The host sends its own clock and selected page                           |
| `requestPlayback`    | The editor's playback actions    | The same rules: play from the selected page, step pages, stop at the end |
| `requestVenueChange` | The editor saves it with undo    | Written to the in-memory copy only                                       |

The host also plays the show's music with Web Audio, applying the show's audio
offset as the editor does. A build alias in `vite.config.mts` replaces the
window's `TitleBar` with `WebTitleBar.tsx`: the demo picker, Open .dots, and
mute. A dropped or opened file is read in the browser and never uploaded.

## Demo shows

`public/demos/` holds the demo `.dots` files, listed in `demos.ts`. To add one,
copy the file there and add an entry. Cloudflare Pages rejects files over
25 MiB, which includes a show's embedded music.

## Embed

`embed.html` is a viewer for one show that another site frames: OpenMarch
Community's show pages put it in an `<iframe>`. It shows the 3D View's scene
and camera with its own small controls (play or pause, a scrubber with the
set and count, fullscreen) in place of the editor's title bar and overlay.
It never plays music, has no settings, and writes nothing.

### URL

```text
<viewer base>/embed.html?src=<url-encoded absolute URL of a .dots file>[&autoplay=1][&camera=<id>][&thumbnail=1]
<viewer base>/embed.html?src=parent[&...]
```

- `src` (required): an `http` or `https` URL. The viewer fetches it with a
  CORS request without cookies (`credentials: "omit"`), so **the server
  hosting the `.dots` must send `Access-Control-Allow-Origin`** for the
  viewer's origin (or `*`). A refused CORS request looks like a network
  error to the page.
- `src=parent`: the framing page sends the file instead (see "Opening a
  file the page has" below). For a show that isn't uploaded yet.
- `autoplay=1` (or `true`): start playing once the first frame is drawn.
- `camera=<id>`: open on one of the venue's listed cameras (`pressBox`,
  `frontRow`, `endZone`, `topDown`, the gym's `geJudge`, ... or a camera the
  show saved)
  instead of the embed's own opening view. An id the venue doesn't list is
  ignored: the embed opens on its own view.
- `thumbnail=1` (or `true`): a thumbnail picker. The same viewer and
  controls (scrubbing is how people pick a moment), but its opening view is
  centered in the whole frame rather than above the controls, because a
  capture (below) is the whole frame without them.

Frame it with `allow="fullscreen"`, or the fullscreen button hides itself:

```html
<iframe
  src="https://viewer.example/embed.html?src=https%3A%2F%2Fcommunity.example%2Fshows%2Fabc%2Ffile.dots"
  allow="fullscreen"
  style="width: 100%; aspect-ratio: 16 / 9; border: 0"
></iframe>
```

### Messages to the framing page

The viewer posts to `window.parent` (target origin `"*"`; they carry
nothing private):

- `{ type: "om-viewer:loading" }` first, as soon as its script runs. A
  framing page that hears nothing after the frame's `load` event has
  something else in the frame (an error page, a 404, a script that didn't
  load);
- `{ type: "om-viewer:ready" }` once the first frame with the venue and the
  performers is drawn;
- `{ type: "om-viewer:error", message }` when it can't show the show. The
  frame shows the same plain message: no `src`, a bad URL, a download or
  CORS failure, a 404, a file that isn't a show, a show from a newer
  OpenMarch, no WebGL, or a WebGL context the browser took back (iOS does
  it to pages in the background) and didn't restore within 5 seconds of the
  page being visible. A context that comes back is drawn again
  (`embed/contextLoss.ts`);
- `{ type: "om-viewer:awaiting-file" }` with `src=parent`, when it is ready
  for the file.

`<html data-viewer-state="loading|ready|error">` says the same for tests.

### Messages from the framing page

The scene draws only when something changes. It draws a fresh frame when
the frame scrolls into or out of view (an IntersectionObserver, every 5%),
is resized, or gets focus or visibility back. The framing page can also ask
for one with `{ type: "om-viewer:redraw" }`, posted to the frame's window;
the viewer only takes it from its parent.

The viewer takes every message below only from `window.parent`, and
answers with `postMessage(answer, event.origin)` to the page that asked
(`"*"` for a page without an origin of its own, such as a sandboxed one).
`embed/params.ts` reads and checks them (`parseParentRequest`).

#### Opening a file the page has

With `src=parent` the viewer posts `{ type: "om-viewer:awaiting-file" }`
and waits for

```js
frame.contentWindow.postMessage(
  { type: "om-viewer:load", bytes /* ArrayBuffer */, fileName /* optional */ },
  viewerOrigin,
  [bytes], // transferred
);
```

then opens it as it would a download (`ready` or `error`). `fileName`
(`.dots` dropped) names the venue's video boards when the show sets no
name. It takes the first file only: to show another, reload the frame. The
viewer listens from its first script, so the page may also send the file
on the frame's `load` event.

#### Thumbnails

Once `ready` (before that, a capture gets `capture-error` and a set request
is ignored):

- `{ type: "om-viewer:show-set", set: "random" | <index> }` pauses at a
  set: `index` counts the show's sets from 0 in order, a number past the
  last is the last, and `"random"` is any set with the same chance except
  the one shown now (when there are two or more). It shows the set where
  its performers stand at it (its last count, "Set 2A · count 16 of 16").
  Once that is drawn it answers
  `{ type: "om-viewer:set-shown", index, name }`, `name` as the readout
  shows it ("2A").
- `{ type: "om-viewer:capture", id, width, height }` draws the view as it
  is now (the viewer's camera, the show's time) at `width` by `height`
  pixels and answers `{ type: "om-viewer:capture-result", id, png }`, `png`
  an `ArrayBuffer` (transferred) holding a PNG, or
  `{ type: "om-viewer:capture-error", id, message }`. Only the 3D picture:
  none of the controls. Sizes are rounded to whole pixels; a size over
  1920 by 1080 is scaled down to fit, keeping its shape. A request without
  a string `id` gets no answer. The frame on screen doesn't change: the
  picture is drawn, copied and put back in one task. Requests are answered
  in the order they come.

For example, a random set's picture for a 1200 by 630 card:

```js
const ask = (message, answer) =>
  new Promise((resolve) => {
    const onMessage = (event) => {
      if (event.source !== frame.contentWindow) return;
      if (answer(event.data)) {
        removeEventListener("message", onMessage);
        resolve(event.data);
      }
    };
    addEventListener("message", onMessage);
    frame.contentWindow.postMessage(message, viewerOrigin);
  });
await ask(
  { type: "om-viewer:show-set", set: "random" },
  (d) => d.type === "om-viewer:set-shown",
);
const id = crypto.randomUUID();
const reply = await ask(
  { type: "om-viewer:capture", id, width: 1200, height: 630 },
  (d) => d.id === id && d.type.startsWith("om-viewer:capture-"),
);
if (reply.png) upload(new Blob([reply.png], { type: "image/png" }));
```

Frame the viewer at the picture's shape (here 1200:630) so the person sees
what the picture will show.

### What it opens

Any `.dots` the app opens: a page-era show from OpenMarch 0.1 (converted to
timelines in memory), a fork build's show (repaired), or a current one. A
file that needs more than plain migrations goes through the app's own open
steps in a worker (`embed/prepare.worker.ts`, on the web editor's SQLite
stand-ins in `web/worker/`); nothing is uploaded or saved.

It never shows a performer's name, year or notes: they're blanked in the
open copy before anything draws (`embed/privacy.ts`), since a framing page
can send a file that still has them (Community's thumbnail picker sends the
publisher's own file). Drill numbers stay.

### Opening view and controls

Unless the show saved its own cameras (then it opens on its first, as the 3D
View does) or the link names one, it opens on `embed/openingView.ts`'s view:
the field between the sidelines, from side to side only as wide as the
performers go over the show plus 4 yards each side (never narrower than 40
yards), seen from the press box side at about a raised press box's angle,
above the controls. Narrower frames look down more steeply; a frame held
upright frames the middle 80% of that. It refits when the frame changes
shape until the viewer moves the camera. Drag orbits, right-drag pans, the
wheel or a pinch zooms, as in the 3D View. Space plays or pauses and F
toggles fullscreen.

The controls are one row: play or pause, a scrubber with a tick where each
set ends, the set and count ("Set 2A · count 5 of 16"; the first set reads
"Set 0 · start"), and fullscreen. Below 560 px wide the row is about 40 px
tall and the readout shortens to "2A · 5/16"; the buttons keep 44 px touch
areas.

### Build and serve it locally

```bash
# once per checkout, from the repository root
pnpm exec turbo run build --filter="./packages/*"
# from apps/desktop
VIEW3D_EMBED_ALLOWED_ORIGINS=http://localhost:4174 \
  pnpm run view3d-web:build-embed        # -> view3d-web/dist-embed
npx serve -l 4173 view3d-web/dist-embed  # or: python3 -m http.server 4173 -d view3d-web/dist-embed
```

Then open
`http://localhost:4173/embed.html?src=<encoded URL of a .dots>`. The show
must come from a server that sends CORS headers, for example:

```bash
npx serve -l 4174 --cors path/to/folder/with/shows
# http://localhost:4173/embed.html?src=http%3A%2F%2Flocalhost%3A4174%2Fmy-show.dots
```

`pnpm run view3d-web:dev` serves it with hot reload at `/embed.html` too
(without the policy below). The output is static files with relative paths:
any static host serves it from any folder.

### Hosting the embed

The build locks the viewer to its own files and the sites that use it
(`embed/release.ts`). `VIEW3D_EMBED_ALLOWED_ORIGINS` names those sites:
origins separated by commas or spaces, such as
`https://community.openmarch.com`. They're the only places it fetches a
show from (`connect-src`) and, where the host sends headers, the only pages
that may frame it (`frame-ancestors`). A 3D model in a show can name an
outside URL for a texture or buffer; the browser refuses that fetch, so
the model can't tell another server who watched the show or change after
it was checked. Unset, the viewer fetches from no other site (`src=parent`
still works) and the build warns.

The build writes:

- the Content Security Policy as a `<meta>` in `embed.html`, for any host;
- `_headers` at the top of `dist-embed`, Cloudflare Pages' format: the same
  policy plus `frame-ancestors` (a `<meta>` can't set it) on every path,
  workers included;
- `version.json` next to `embed.html`: `maxUserVersion` and
  `minUserVersion` (the `.dots` file versions it opens,
  `electron/database/fileVersion.ts`), `unsupported` (lab versions in
  between that it refuses), `builtAt` and `commit`. A framing site uses it
  to skip the viewer for files it can't open.

`VIEW3D_EMBED_VERSIONED=1` builds into `dist-embed/v/<commit>/` instead
(from a clean checkout only), leaving the versions already there, so one
site can serve several builds at fixed paths and a framing site pins one.
`VIEW3D_EMBED_COMMIT` overrides the commit name.

Under the policy, Chromium reports one blocked `eval` per script that
bundles zod: zod checks whether it may compile code (`Function("")`) and
falls back when it can't. Nothing else is blocked.

### Size

The first view downloads about 50 MB (about 16 MB gzipped), almost all of it
the 3D View's own performer models and animation (`om-pose` clips and their
manifest), plus SQLite's WebAssembly. A page-era or fork file also loads the
web editor's SQLite build (0.9 MB) for the conversion.
