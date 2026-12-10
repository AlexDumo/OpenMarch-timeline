# Vendored packages (draft only)

`openmarch-schema-0.6.0-next.3.tgz` is an unpublished build of `@openmarch/schema` from the
schema repository's `feat/props` branch (draft PR OpenMarch/schema#4, packed at `cb7c6a2`). It adds
props, Facing and Visible tracks, and `showStateAt`, which the `.om` export writes and tests
against. `package.json` points `@openmarch/schema` at it with a `file:` dependency. The phone
branch vendors the same file (same sha256).

**Replace it with the published version before this branch merges:** set `@openmarch/schema`
in `apps/desktop/package.json` to the published version, run `pnpm install`, and delete this
folder.
