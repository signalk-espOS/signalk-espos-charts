# Agent guidance

Signal K plugin that draws the boat's charts into small tiles for espOS
panels and serves the AIS targets around the boat. The drawing runs in a
container (MapLibre Native under Xvfb, `container/server.mjs`) managed
through signalk-container via signalk-container-helper. The consumer is the
`chart` widget of the espos-p4-cockpit firmware.

## Layout

- `src/index.ts`: plugin, routes (`/charts`, `/tiles`, `/targets`, `/api/status`).
- `src/config.ts`: settings, `applyDefaults`, `buildContainerConfig`.
- `src/service.ts`: container lifecycle, readiness and health loop.
- `src/tiles.ts`: one tile: cache, else render its metatile, cache all four.
- `src/style.ts`: the MapLibre style per theme (S-57 layers as GDAL exports them).
- `src/charts.ts`: chart list from the resources API, `auto` selection, fingerprint.
- `src/cache.ts`: disk cache with an LRU byte budget.
- `src/renderer.ts`: the render server's wire format.
- `src/targets.ts`, `src/cpa.ts`: AIS targets, CPA/TCPA and danger levels.
- `container/`: render server, its image (`Containerfile`).

## Rules

- **ESM only, strict TypeScript.** NodeNext with `.js` extensions; no `any`,
  no non-null assertions.
- **signalk-container is a runtime peer**, declared in
  `"signalk": { "requires": [...] }`, never a dependency.
- **Host networking.** The container listens on loopback only and fetches
  source tiles from the server on loopback. Never add `ports` or
  `signalkAccessiblePorts`; readiness is `waitForHttpReady` on `/health`.
- **`buildContainerConfig` stays pure and stable**: every field always
  present, or signalk-container sees drift and recreates the container.
- **Persist the requested tag** (`auto`), never the resolved version.
- **The renderer reads charts as the caller.** Credentials go only to the
  server's own origin, never to a remote tile URL.
- **The tile wire format is the firmware's contract.** `rgb565z` (RGB565 LE,
  zlib, 256 × 256) and the cache key change only in lockstep with the
  cockpit widget. Anything that changes the drawn result bumps
  `STYLE_VERSION`, so cached tiles are redrawn.
- **The plugin and its render image move together.** A style names things
  only a matching image provides (the `local://sprite/` sheet, the glyph
  path), so `imageTag: "auto"` is the supported setting.
- **Night stays red.** No colour in the night palette may have more green
  or blue than red.
- **Bounded memory and disk.** The render server keeps at most `--max-maps`
  maps; the cache keeps to its budget.
- `start()` never throws (work runs under `startSafely`); Signal K calls it
  with `{}` until the settings are saved, which `applyDefaults` fills.

## Commands

- `npm run format` first, then `npm run build`, `npm test`, `npm run ci-lint`.
- `scripts/build-image.sh` builds the render image locally.

## Workflow

- Conventional Commits; the PR title is the release-notes line.
  Squash-merge.
- release-please owns the version: never bump `package.json` or tag by hand.
  Merging `chore: release x.y.z` pushes the image first, then publishes npm.
- No AI attribution in commits, PRs or code.
