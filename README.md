# signalk-espos-charts

Chart tiles and AIS targets for espOS panels.

An ESP32-P4 panel cannot draw vector charts itself. This Signal K plugin has
the boat's charts drawn on the server, by MapLibre Native in a container,
and serves them as small 256 px tiles the panel only has to inflate and
paste. It also serves the AIS targets around the boat with their CPA and
TCPA, so a panel draws them without following every vessel's deltas.

## What it needs

- [signalk-container](https://github.com/dirkwa/signalk-container), which
  runs the render container (Docker or Podman).
- Charts the server already serves through the resources API, for example
  vector charts from [Open Data Charts](https://github.com/dirkwa/open-data-charts)
  or ENCs converted by charts-provider-simple, or raster charts.

The plugin turns itself on with working defaults. On first start it pulls
the render image (`ghcr.io/signalk-espos/signalk-espos-charts`) that matches
the plugin version.

## Endpoints

All under `/plugins/signalk-espos-charts`, readable with read-only access.

| Route                               | Answer                                                                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET /charts`                       | The charts the server offers, as the renderer sees them                                                                             |
| `GET /tiles/:chart/:theme/:z/:x/:y` | One 256 px tile. `:chart` is a chart id or `auto` (all vector charts, else all raster charts); `:theme` is `day`, `dark` or `night` |
| `GET /targets?range=<m>&limit=<n>`  | AIS targets around the own vessel, most dangerous first                                                                             |
| `GET /api/status`                   | Renderer state, image tag, cache use                                                                                                |

### Tiles

The default tile format is `rgb565z`: 256 × 256 pixels of RGB565
little-endian, compressed with zlib (`X-Tile-Format: rgb565le-zlib`). A
tile is 2 to 9 KB, lossless, and a panel needs nothing but `inflate` to
show it. `?fmt=jpeg` returns a JPEG instead.

Tiles are drawn four at a time (a 512 px metatile with a margin, so labels
do not break at tile edges) and kept in a disk cache, 500 MB by default.
A tile carries an `ETag`; a repeat request answers `304`. While the render
container is starting, tiles answer `503` with `Retry-After`.

The renderer fetches chart tiles from this server with the caller's own
credentials, so a panel sees only the charts its token may read.

### Themes

`day` for sunlight, `dark` for a dim cabin, `night` red on black so the
chart keeps night vision. Raster charts have no night palette of their
own and are drawn faint over black.

### AIS targets

Each target has its position, COG, SOG, heading, ship type, range and
bearing, CPA and TCPA, its age, and a danger level: `alarm`, `warn` or
`none`. The level is computed from the plugin settings (by default a warn
inside 1 nm within 20 minutes, an alarm inside 0.25 nm within 10 minutes),
and a `notifications.navigation.closestApproach` notification from another
plugin raises it. A target not heard for 6 minutes is marked lost, after
20 minutes it is left out.

## Settings

| Setting          | Default          |                                                         |
| ---------------- | ---------------- | ------------------------------------------------------- |
| Image tag        | `auto`           | `auto` runs the image released with this plugin version |
| Tile cache       | 500 MB           | Disk budget for drawn tiles                             |
| AIS range        | 6 nm             | Default range of `/targets`                             |
| CPA / TCPA warn  | 1 nm / 20 min    |                                                         |
| CPA / TCPA alarm | 0.25 nm / 10 min |                                                         |

Advanced: render port (5016, loopback only), the server URL the renderer
uses, the container's memory limit (768 MB) and restart policy.

## Development

```sh
npm install
npm run format
npm run build
npm test
npm run ci-lint
scripts/build-image.sh   # local render image, tagged dev and the version
```

The render server is `container/server.mjs`. It needs an X display;
the image runs it under `xvfb-run`.

## Licence

Apache-2.0. MapLibre Native is BSD-2-Clause; the Noto Sans glyphs come from
the OpenMapTiles fonts (OFL).
