# IP and licensing for built-in and imported artwork and models

Research for wayfinder ticket `14-ip-licensing` (3D customization map).
Researched 2026-10-11. Terms follow `CONTEXT.md` (Library, Library item,
Version, Artwork, Artwork slot, Uniform). Builds on the closed ticket
`06-library-asset-identity`: a show embeds copies of every Library item it
uses, built-ins included, in `library_blobs` plus a show item table.

**This is not legal advice.** It is a reading of license texts and terms of
service by an engineer. The questions in the last section need a lawyer before
anything ships. In particular, OpenMarch LLC should have counsel confirm the
licensing it chooses for built-in assets.

## How to read this

- **Primary** means the claim was read in the license text, the repo, or the
  vendor's own terms or help center.
- **Secondary** means the vendor's own page refused automated fetches, so the
  claim comes from the vendor's help pages or a search engine's copy. Treat it
  as likely, not confirmed.

## 1. What the repo already says and ships

| Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Source                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Root `LICENSE` is AGPL-3.0. `apps/desktop/package.json`, `packages/core`, `packages/ui` and `packages/config` declare `"license": "AGPL-3.0"`. `packages/metronome` and `packages/musicxml-parser` are Apache-2.0.                                                                                                                                                                                                                                                                                                            | Primary: repo files                                                    |
| `apps/desktop/LICENSE`, `apps/website/LICENSE` and `packages/ui/LICENSE` contain the **GPL-3.0** text, not AGPL. That contradicts their `package.json` and the website Terms.                                                                                                                                                                                                                                                                                                                                                 | Primary: repo files. Worth fixing on its own.                          |
| `LICENSE-internal.md` lets OpenMarch LLC itself use the AGPL code in closed products. It gives third parties nothing.                                                                                                                                                                                                                                                                                                                                                                                                         | Primary                                                                |
| `CONTRIBUTOR_LICENSE_AGREEMENT.md` takes a broad license from contributors and, under "Third-Party Materials", makes them identify third-party material and give "complete and accurate attribution and licensing information". It covers any "work of authorship", so it covers contributed models and artwork.                                                                                                                                                                                                              | Primary                                                                |
| `TRADEMARK.md`: "OpenMarch" and the logo are unregistered trademarks.                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Primary                                                                |
| Website Terms (`apps/website/src/content/terms/index.md`) §6: the Desktop App is under AGPL, which controls on conflict. §9.1: everything "available through the Services" other than Your Content is "OpenMarch Content", under a limited, non-sublicensable, no-distribution license. §9.2: users own Your Content and warrant they have the rights to it, and OpenMarch may remove infringing content. There is no copyright agent, takedown procedure or repeat-infringer policy.                                         | Primary                                                                |
| Shipped 3D assets: seven body GLBs and five clip GLBs in `apps/desktop/src/view3d/assets/om-pose/`, plus three vendored JS modules in `apps/desktop/src/view3d/vendor/om-pose/`. `SOURCE.json` and the vendor README say "om-pose is OpenMarch's own repository; these files ship under the app's license". No textures or images are embedded in the GLBs.                                                                                                                                                                   | Primary: repo files and GLB headers                                    |
| om-pose (private, `OpenMarch/om-pose` at `87cc16e`) has **no LICENSE file**. Its `docs/openmarch-3d.md` "Open" list still includes "A licence for om-pose's clips and stylised bodies before they ship in the app".                                                                                                                                                                                                                                                                                                           | Primary: om-pose repo, read through `gh`                               |
| Body provenance: the shipped `body-v4u` bodies are stylized copies of OpenMarch's own v4 body family (OpenMarch branch `3d/figures`), made with `blender/stylize_v4.py`. om-pose's `body-v5` uses MPFB (MakeHuman for Blender, CC0 assets), but v5 is not shipped.                                                                                                                                                                                                                                                            | Primary: om-pose `docs/openmarch-3d.md` "Provenance", `docs/bodies.md` |
| Clip provenance: the clips are generated from pose landmarks that MediaPipe extracted from third-party videos: "2019 Cadets - Hornline - 8.8.8.4 / Box Drill - Front view" and a downloaded "Marching and Movement" playlist. The videos are not in git, but the extracted landmarks (`data/raw/`) are committed to om-pose. om-pose's claim that "no third-party media is included in any shipped file" holds for pixels. Whether motion data derived from someone else's footage is free to ship is a lawyer question (§7). | Primary: om-pose `README.md`                                           |
| `docs/3d/fidelity.md` already plans CC0 turf and HDRI textures from ambientCG and Poly Haven.                                                                                                                                                                                                                                                                                                                                                                                                                                 | Primary                                                                |

So today every shipped 3D asset is OpenMarch-authored and goes out under the
app license (AGPL-3.0, or GPL-3.0 if you go by the `LICENSE` file in
`apps/desktop`). Nothing yet needs third-party attribution.

## 2. Candidate licenses for built-in Library items

### Under the app's own license (AGPL-3.0)

- The GPL FAQ says output is generally not covered by the program's license,
  "the exception would be when the program displays a full screen of text
  and/or art that comes from the program", and "if the art/music is under the
  GPL, then the GPL applies when you copy it no matter how you copy it"
  (<https://www.gnu.org/licenses/gpl-faq.html#WhatCaseIsOutputGPL>). It also
  says GPL can apply to non-software only if "it is clear what constitutes the
  'source code' for the work" (`#GPLOtherThanSoftware`).
- **Why it fits badly:** ticket 06 copies built-ins into every `.dots`. If a
  built-in model or artwork is AGPL, every shared show carries AGPL material.
  The sharer then arguably owes a license notice and the "Corresponding
  Source" for it: the `.blend` or layered source files, not the normalized
  GLB or the display texture. Band directors would not expect that, and
  OpenMarch would have to publish those sources. Website Terms §9.1 adds more
  doubt, because built-ins could also be read as "OpenMarch Content", which
  users may not distribute at all. Either reading conflicts with the plan that
  shows are self-contained and freely shareable.

### CC0 1.0

- The affirmer "waives, abandons, and surrenders" copyright, with a
  royalty-free fallback license where a waiver is invalid (§§2–3). §4(a):
  trademark and patent rights are not waived. §4(c): the affirmer "disclaims
  responsibility for clearing rights of other persons"
  (<https://creativecommons.org/publicdomain/zero/1.0/legalcode.en>).
- No attribution obligation, so an embedded copy needs no notice. Trademarks
  are not waived, so the OpenMarch logo can stay out of CC0 artwork or be
  excluded explicitly.
- CC0 sources that fit OpenMarch's needs (all primary, read on each source's
  own license page):

  | Source                                                                                   | Content                       | License                                                                                              | Attribution                                                                                                                               |
  | ---------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
  | Poly Haven <https://polyhaven.com/license>                                               | HDRIs, textures, 3D models    | CC0 ("All assets ... HDRIs, textures and 3D models")                                                 | Not required                                                                                                                              |
  | ambientCG <https://docs.ambientcg.com/license/>                                          | PBR materials                 | CC0 1.0                                                                                              | Not required                                                                                                                              |
  | Kenney <https://kenney.nl/support>                                                       | Game assets (low-poly props)  | CC0                                                                                                  | Not required ("mentioning Kenney" if you choose to)                                                                                       |
  | Blender Studio "Human Base Meshes" v1.4.1 <https://www.blender.org/download/demo-files/> | Human base meshes             | CC0                                                                                                  | Not required                                                                                                                              |
  | Blender Studio "Ellie Pose Library" (same page)                                          | Poses                         | **CC-BY**                                                                                            | Required                                                                                                                                  |
  | MakeHuman / MPFB <https://static.makehumancommunity.org/about/license.html>              | Core assets (bodies, targets) | CC0 ("free to do as you see fit with the asset or derivates"); MPFB code is GPL, MakeHuman code AGPL | Not required. The page doesn't name base meshes or targets as "core assets", or address exports. Confirm before relying on it for body-v5 |

### CC BY 4.0

- §3(a)(1): keep the creator's identification and any copyright, license and
  disclaimer notices supplied, and "a URI or hyperlink to the Licensed Material
  to the extent reasonably practicable"; "indicate if You modified the Licensed
  Material"; "indicate the Licensed Material is licensed under this Public
  License". §3(a)(2): any "reasonable manner based on the medium, means, and
  context", for example "a URI or hyperlink to a resource that includes the
  required information". §2(a)(5)(B): no additional terms or technological
  measures that restrict recipients
  (<https://creativecommons.org/licenses/by/4.0/legalcode.en>).
- **Usable with metadata.** If the show item table carries the attribution
  record, every shared `.dots` carries its own notice. A blob is never
  separated from its item row, because shows reference `(item id, version)`.
  Recoloring, resizing or retexturing counts as modification and must be
  flagged.
- The CC FAQ says "All Creative Commons licenses ... allow licensed material to
  be included in collections" (<https://creativecommons.org/faq/>). A show that
  uses an unmodified CC-BY or CC-BY-SA model alongside other material is a
  collection, not an adaptation.

### Avoid for built-ins

- **CC BY-SA:** acceptable unmodified. But Artwork applied to an Artwork slot,
  or a resized or recolored model, may count as an adaptation, which must then
  be shared under BY-SA. Too subtle for a default catalog.
- **NC and ND variants:** NC limits paid shows and clinics, and ND forbids the
  recoloring and resizing the Sizing and fit contract relies on.
- **Store licenses** (Sketchfab Standard/Editorial, Unity/Unreal marketplaces,
  TurboSquid): Sketchfab's Standard license forbids distributing the asset "as
  a standalone file" or letting others download it that way, and forbids
  sublicensing or transfer (<https://sketchfab.com/licenses>). An embedded blob
  can be pulled out of a SQLite `.dots`, so shipping such a model as a built-in
  means every user redistributes it.

### Blender starter kit

- Blender's license page: "What you create with Blender is your sole
  property", and `.blend` files and other files Blender writes are "free for
  you to use as you like" (<https://www.blender.org/about/license/>). Blender
  imposes nothing on exported models.
- The kit has two parts with different licensing needs:
  - **Template `.blend` files, reference meshes, and the v4 rest-pose
    skeleton:** OpenMarch-authored. License them CC0 so a director's uniform,
    which starts as a copy of the template, carries no obligations.
  - **Any add-on or Python script** (an exporter that writes `OM_grip_*`
    empties and `extras.openmarch`): the Blender Extensions platform "only
    offers GNU GPL compliant software" (<https://extensions.blender.org/about/>).
    GPL-3.0-or-later is the safe choice and matches the app family.
- If the kit bundles a CC0 human from Blender's Human Base Meshes or MPFB for
  garment fitting, keep it CC0. Avoid the CC-BY Ellie Pose Library unless the
  kit carries its attribution.

### Recommendation (for the owner to confirm with counsel)

1. License all OpenMarch-authored built-in Library items, artwork templates
   and the starter-kit templates **CC0 1.0**, separately from the app's AGPL
   code. Ship an `ASSETS-LICENSE` (or a `LICENSE` in each asset folder)
   saying so, and correct `SOURCE.json` and the vendor README. That needs a
   decision from OpenMarch LLC as copyright holder, and a LICENSE in om-pose.
   CC-BY 4.0 is the fallback if OpenMarch wants credit. It costs an
   attribution record per item.
2. Third-party built-ins: **CC0 only by default; CC-BY 4.0 allowed** when the
   attribution record is filled. Nothing BY-SA, NC, ND or store-licensed.
3. Website Terms §9.1 should carve out built-in Library items ("licensed under
   their stated license, not this section"), so the two documents can't be
   read against each other.

## 3. What a `.dots` show would need to carry

Ticket 06 already gives each item free-text **author** and **license**, empty
by default, with built-ins filled from day one. To meet CC-BY §3(a), and to
let a recipient know what they can do with an embedded copy, the item metadata
needs a little more structure:

| Field             | Purpose                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `license`         | SPDX identifier when known (`CC0-1.0`, `CC-BY-4.0`, `AGPL-3.0-only`), else `LicenseRef-Proprietary` or `LicenseRef-Unknown`; free text alongside |
| `author`          | Creator credit as the licensor asks for it                                                                                                       |
| `sourceUrl`       | The "URI or hyperlink" CC-BY asks for                                                                                                            |
| `attribution`     | Optional exact credit string, for when the licensor supplies one                                                                                 |
| `modified`        | Set automatically when a Version is `derivedFrom` another item, or when the user edits or recolors it. CC-BY requires saying so                  |
| `redistributable` | Derived from the license: false for `LicenseRef-Proprietary` and store licenses, unknown for `LicenseRef-Unknown`                                |

- These ride with the item row into every show and are copied by "Add to my
  Library", so attribution survives a show passed from hand to hand. A
  `derivedFrom` copy inherits the parent's license and attribution and sets
  `modified`.
- **Credits view:** a per-show list of items that need attribution. Exports
  where CC-BY material is visible (PDF drill charts with artwork, rendered
  video) should get an optional credits page or end card. Per CC-BY
  §3(a)(2), a link or a credits page is a "reasonable manner".
- CC0 items need nothing, but recording `CC0-1.0` still tells a recipient they
  can reuse the item.

## 4. User-imported artwork and models

Local-only, OpenMarch distributes nothing: the user imports a file into their
own Library and embeds it in their own show. The rights questions are the
user's. OpenMarch only needs to avoid making them worse:

- At import, offer (never require) author, license and source URL, with a
  short line: "Only import artwork you have the rights to use." This matches
  the map's rule that checks are quiet notes. School logos and mascots are the
  common case, and they are usually the school's to use.
- **Sharing is when licenses matter.** Exporting or sending a `.dots`
  redistributes every embedded copy. When a show contains items whose license
  is proprietary or unknown, a quiet note on export or share is enough:
  "This show includes 3 items you may not have the right to share", with a
  list. This matters for store-bought models, whose licenses (e.g. Sketchfab
  Standard) forbid exactly this.
- Images found on the web, and commercial fonts outlined into SVG or PDF
  artwork, are the likely problems. Keeping the original as imported (ticket 06) also keeps the evidence of what was used.

## 5. How comparable tools handle it

| Tool                                    | User content ownership                                                                                                                                 | Rights warranty                                                                                                        | Shared or community content                                                                                                                                                                                                                         | Takedown                                                                                                 | Source                                                                                                                                                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Figma                                   | "Customer retains all right, title, and interest in Customer Content" (§2.8); Figma may use it "for the sole purpose of providing the Services" (§2.5) | The ToS visible to us showed none; §6.1 is a customer indemnity for Customer Content                                   | Free Community files are **CC BY 4.0**, "not a public domain license", and users "need to give credit to the original creator"; paid files under a Community Paid Resource License forbid resale and redistribution                                 | ToS links a separate Copyright & IP Policy (not read); for attribution problems, "contact Figma Support" | Primary: <https://www.figma.com/legal/tos/>, <https://help.figma.com/hc/en-us/articles/360042296374>                                                                                                                                                                                            |
| Canva                                   | Users own their designs; Canva content is licensed, not owned                                                                                          | (not read)                                                                                                             | Canva content can't be sold "on a standalone basis"; templates with Pro content may be sold only as Canva template links; designs can't be registered as trademarks; Canva grants no rights in trademarks, people or artworks shown in Free content | (not read)                                                                                               | **Secondary**: the Content License Agreement page returned HTTP 403, so this comes from Canva's help center and learn pages, <https://www.canva.com/help/licenses-copyright-legal-commercial-use/>, <https://www.canva.com/learn/content-licensing-agreement-explained-stock-images-copyright/> |
| Pyware 3D (direct competitor)           | Not addressed: "The only right granted the customer is the right to install and run this software"                                                     | n/a                                                                                                                    | Program contents "may not be reproduced in any medium, for any other application, without prior written permission" except for personal use; nothing on drill files, bundled props or uniforms                                                      | none                                                                                                     | Primary: Pyware 3D User License Agreement v11, 6/1/2021, <https://www.pyware.com/?p=9916>                                                                                                                                                                                                       |
| Blender                                 | "What you create with Blender is your sole property"                                                                                                   | n/a                                                                                                                    | Studio asset bundles carry per-bundle CC0 or CC-BY; the Extensions platform takes GPL software only                                                                                                                                                 | (Extensions ToS not read)                                                                                | Primary: <https://www.blender.org/about/license/>, <https://www.blender.org/download/demo-files/>, <https://extensions.blender.org/about/>                                                                                                                                                      |
| Steam Workshop (game mods)              | Users grant Valve a worldwide, non-exclusive license to "use, reproduce, modify" uploaded content; Valve owns derivatives it makes                     | "You represent and warrant ... you have sufficient rights", and Workshop items were "originally created by you" (§6.D) | Valve may remove Workshop items "for any reason" (§6.B)                                                                                                                                                                                             | Not in the agreement text read; Valve runs a separate DMCA process                                       | Primary: <https://store.steampowered.com/subscriber_agreement/>                                                                                                                                                                                                                                 |
| Sketchfab (where users will buy models) | n/a                                                                                                                                                    | n/a                                                                                                                    | Standard license: no standalone redistribution, no sublicensing, keep embedded copyright notices                                                                                                                                                    | n/a                                                                                                      | Primary: <https://sketchfab.com/licenses>                                                                                                                                                                                                                                                       |

The pattern: the user owns what they make and warrants they have the rights.
The platform takes only the license it needs to operate. A public sharing
space gets one stated default license (Figma: CC BY 4.0), and takedown only
matters once the vendor hosts files. Pyware says nothing about any of this.

## 6. What changes when shows are shared through OpenMarch

Out of scope for now. Note for later:

- Local file sharing (email, USB, Drive) is user-to-user distribution.
  OpenMarch is not a party, and the attribution fields plus the share note
  cover it.
- Once OpenMarch **hosts** shows or a cloud Library (the mobile app's
  ensemble sync may already store show data), OpenMarch is a service provider
  storing material "at the direction of a user". DMCA safe harbor under
  17 U.S.C. §512(c) then needs a designated agent registered with the
  Copyright Office, "expeditious" removal on notice, and, under §512(i), a
  reasonably implemented policy for terminating repeat infringers
  (<https://www.law.cornell.edu/uscode/text/17/512>). The website Terms have
  the rights warranty and removal right (§9.2) but none of the DMCA pieces.
- A public library or gallery would also need a default license for shared
  items (Figma uses CC BY 4.0), and a way to block items marked
  non-redistributable from being published.

## 7. Questions for a lawyer

1. Can OpenMarch LLC license OpenMarch-authored art and models (built-ins, the
   v4 bodies, templates) under CC0 while the app code stays AGPL? Does any
   contributor's CLA grant cover relicensing their contributed assets to CC0?
   CLA §1 allows "license terms of OpenMarch LLC's choosing for Commercial
   Products", which is not obviously the Desktop App.
2. Is AGPL art embedded in a user's `.dots` a covered work the sharer must
   provide "Corresponding Source" for? This only matters if option 1 is
   rejected.
3. om-pose clips are derived from pose landmarks extracted from DCI/Cadets 2019
   footage and a third-party instructional playlist. Is shipping motion data
   derived this way clean, given copyright in the footage, any choreography,
   and the platforms' terms for downloading? This applies to the app today.
4. Should the `LICENSE` files in `apps/desktop`, `apps/website` and
   `packages/ui` (GPL-3.0 text) be replaced with AGPL-3.0 to match
   `package.json` and the Terms, or is the difference intended?
5. Does website Terms §9.1 ("OpenMarch Content", no distribution) reach the
   Desktop App's built-in Library, and should it carve built-ins out?
6. Is an optional, unenforced license field plus a share-time note enough
   diligence for user imports while sharing is local only?
7. Before any hosted sharing: register a DMCA agent, write a repeat-infringer
   policy, choose a default license for publicly shared items.
