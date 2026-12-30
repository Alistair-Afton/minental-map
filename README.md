# Minental map — Minenkolonie / Strafkolonie / Minental (Gothic Online UC2)

Top-down interactive map of the `MINENTAL.ZEN` world from
**Gothic Online Untold Chapters 2** (`C:\Games\Gothic Online Untold Chapters 2`).
Rendered from the real ZenGin assets by `gothic2-rs`'s `maptopdown`
example — no hand-drawn art.

## Run

Any static file server from this folder:

```
python -m http.server 8741
# → http://localhost:8741
```

(`file://` won't work — `bounds.json` is fetched.)

## Deploy (free, link-only)

Upload this whole folder to any static host and share the link:

- **Cloudflare Pages / Netlify Drop** — drag the folder, get a `*.pages.dev` URL
- **GitHub Pages** — push to a repo, enable Pages (repo must be private
  or accept that the link is unlisted; Pages sites on free plans are
  public-by-URL anyway — "unlisted" = hard-to-guess URL)
- **itch.io** — HTML project, set "This file will be played in the browser"

Size note: the pyramid lives in `0/`–`7/` at the folder root (~727 MB
across ~12,676 PNGs; empty tiles are skipped). If the host has a
size/file cap, re-render at lower zoom (`--target-cm-per-px 40` or
`--max-level 6` → ~4× smaller).

## Controls

- **Drag** to pan, **scroll** to zoom (levels -1..7, ~5.5 cm/px at max)
- **Click empty map** to drop a marker → name, category, shape
  (★ ⚑ ✚ ◆ ▲ ● ■ ♥ ϟ ➤ ✖ ☾ ♣), color → Save
- **Sidebar** groups markers by category — click a group header to
  collapse/expand, the 👁 button hides/shows that category's pins
  on the map; sort by name or date
- **Click a marker** to edit / fly to / delete
- **Markers are shared** — they live in a free kvdb.io bucket, so
  every visitor sees the same set (last write wins; localStorage is
  the offline cache). Sidebar collapse/visibility/sort and the camera
  position stay per-browser.
- **Daily backup** — once a day the markers are also snapshotted to a
  dated `b-YYYY-MM-DD` key in the same bucket.

## Regenerating the tiles

```
cd C:\Users\Alistair Afton\devin-projects\gothic2-rs
G2_DIR="C:\Games\Gothic Online Untold Chapters 2" ^
G2RS_NOSIM=1 G2RS_WORLD=MINENTAL.ZEN ^
G2RS_EXTRA_VOLUME_DIR="C:\Games\Gothic Online Untold Chapters 2\Multiplayer\Store\23.88.63.38_28961" ^
cargo run -p g2-render --example maptopdown -- --out <this folder> --ss 3 --lift 1.0 --max-level 7
```

`--ss 3` = 3×3 supersampling (smooths grain on thin geometry);
`--lift 1.0` = no extra exposure — `mat.color` is NOT multiplied for
textured polys (retail binds TEXTUREFACTOR only on rgbGen=FACTOR
stages, `zRenderManager.cpp:SetRGBA`), so the bake is already at
retail daylight brightness; raise `--lift` only if a future change
makes the map read too dark.

Debug forensics (no tiles written): `--stats-only`, `--matdump`,
`--texdump`, `--tilemat <level>/<x>/<y>` (per-tile material census),
`--tiledump <level>/<x>/<y>` (per-tri pixel coverage + debug PNG).

After every bake run `python towebp.py` here — the site serves
`.webp` tiles (q90, ~8x smaller than the baked PNGs); it re-encodes
only tiles whose PNG is newer. The `.png` files are kept as bake
output and can be deleted once the WebP set is verified.

## Serving

`python serve.py` (port 8741, 0.0.0.0) — HTTP/1.1 keep-alive,
`/`, `/index` → `/index.html` redirects, immutable caching for
tiles, no directory listing. `python -m http.server` is NOT
equivalent: it 404s extensionless paths and opens a TCP connection
per tile.

`G2RS_EXTRA_VOLUME_DIR` mounts the G2O store `.vdf`s (worlds + meshes +
textures); `G2RS_NOSIM=1` skips the Daedalus boot — geometry only.

## Coordinates

Marker coordinates are Gothic world cm (`x`, `z`) inside the square
rect in `bounds.json`. World Y is up; the map is a top-down ortho bake
with height-buffer occlusion — what you see is what a bird sees.

## Hillshade relief overlay

`hill/` holds a second pyramid baked with `--hillshade`: each pixel
is a Lambert shade of the interpolated vertex normal (flat terrain =
neutral grey, slopes toward/away modulate), alpha = coverage. The
viewer toggles it with the **Relief** button or **H** — it renders
as a `soft-light` layer above the color tiles. Bake command mirrors
the color bake with `--hillshade --out <site>/hill`, then
`towebp.py` picks the `hill/` tree up automatically.

## Marker sync

Markers sync through a kvdb.io bucket as `{markers, tombs}` docs.
Merge is per-marker last-write-wins on `t` (bumped on every save)
plus tombstones for deletes — concurrent editors can't wipe each
other. `localStorage` keeps `{markers, tombs}` as the offline cache.
A service worker (`sw.js`) caches the app shell + versioned tiles
(cache-first, immutable per `TILE_V`) and never caches kvdb.io.

## Housekeeping

`python prune.py` (dry-run) / `--apply` deletes tiles that are
>=99% clear-color or >=98% identical to the parent quadrant —
missing tiles fall back to the coarser level automatically.
`pruned.txt` is the manifest.
