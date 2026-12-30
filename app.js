/* Minental map viewer — self-contained slippy map over the rendered
 * tile pyramid. World coords are Gothic cm (x east, z south) inside
 * the square rect from bounds.json. */
"use strict";

const MAP = document.getElementById("map");
const LAYER = document.getElementById("layer");
const UNDER = document.getElementById("under");
const HILL = document.getElementById("hill");
const PINS = document.getElementById("pins");
const COORDS = document.getElementById("coords");
const LIST = document.getElementById("list");
const POP = document.getElementById("pop");
const EMPTY = document.getElementById("empty");

const COLORS = ["#e8c33c", "#e06a5a", "#5ab0e0", "#7ed06a", "#c07ae0",
                "#e08a4a", "#4ad0c8", "#e05a9a", "#ff5470", "#ffd166",
                "#8ac926", "#3a86ff", "#ff8c42", "#b5179e", "#90be6d",
                "#f3722c", "#43aa8b", "#577590", "#f94144", "#f9c74f",
                "#90e0ef", "#caf0f8", "#ffb3c1", "#bde0fe", "#cdb4db",
                "#ffc8dd", "#fdffb6", "#a7c957"];
// Marker glyphs — `dot` keeps the classic white-center pin look.
const SHAPES = [
  { id: "dot",     sym: "" },
  { id: "star",    sym: "★" },
  { id: "flag",    sym: "⚑" },
  { id: "cross",   sym: "✚" },
  { id: "diamond", sym: "◆" },
  { id: "tri",     sym: "▲" },
  { id: "circle",  sym: "●" },
  { id: "square",  sym: "■" },
  { id: "heart",   sym: "♥" },
  { id: "bolt",    sym: "ϟ" },
  { id: "arrow",   sym: "➤" },
  { id: "x",       sym: "✖" },
  { id: "moon",    sym: "☾" },
  { id: "club",    sym: "♣" },
];
const SHAPE_SYM = Object.fromEntries(SHAPES.map(s => [s.id, s.sym]));
// Zoom 2 = whole 182 km world at ~1024 px — zooming further out
// just shows void margin, so the floor sits there.
const ZMIN = 2, ZMAX_FALLBACK = 6;
// Zooming past the deepest baked level just magnifies the L(max)
// tiles — +2 levels = 4× magnification, still readable detail.
const ZMAX_EXTRA = 2;

let B = null;          // bounds.json
let cam = { x: 0, z: 0, zoom: 3 };  // world-cm center + float zoom
let markers = [];      // {id,x,z,name,color,cat,shape,t}
let sel = null;        // selected marker id
let drag = null;       // {sx,sz,camx,camz,moved}
let tileLevel = -1;
// Tile <img> reuse: keyed by "L/x_y.webp" so pans/zooms within a
// level never recreate elements (no flicker, no refetch). `bad`
// remembers 404s — empty pyramid cells must not retry-loop.
const tileImgs = { cur: new Map(), under: new Map() };
const badTiles = new Set();
// Fallback layer state: after an integer-level change the PREVIOUS
// level keeps rendering underneath (scaled to the live zoom) until
// the new level's viewport tiles have all arrived — Leaflet-style,
// no visible reload.
let underLevel = -1, underUntil = 0;
// Hillshade overlay: same pyramid under `hill/`, current level
// only (no fallback — the base map's fallback keeps the view
// covered while relief tiles stream in).
let hillOn = false;
const hillImgs = new Map();
let rafPending = false;
// Bump on every tile rebake — appended to tile URLs so browsers and
// the in-memory img cache can never serve stale pyramid tiles.
const TILE_V = "20261230k";
// Sidebar UI state: collapsed category names, hidden categories,
// sort mode.
let ui = { collapsed: {}, hidden: {}, sort: "name" };

/* ---------- coords ---------- */

// world cm -> screen px. World X is mirrored vs. the tile bake
// (the ZEN's left-handed axes read flipped on a north-up map):
// screen x decreases as world x increases. Tile fetch mirrors
// the column index and flips each tile image to match.
function w2s(wx, wz) {
  const s = (B.tile_px * Math.pow(2, cam.zoom)) / B.size;
  const r = MAP.getBoundingClientRect();
  return [r.width / 2 - (wx - cam.x) * s,
          (wz - cam.z) * s + r.height / 2];
}
function s2w(sx, sy) {
  const s = (B.tile_px * Math.pow(2, cam.zoom)) / B.size;
  const r = MAP.getBoundingClientRect();
  return [cam.x - (sx - r.width / 2) / s,
          cam.z + (sy - r.height / 2) / s];
}
// level-L tile pixel space -> world cm
function tileOrigin(tx, ty, L) {
  const n = Math.pow(2, L);
  return [B.min_x + (tx / n) * B.size,
          B.min_z + (ty / n) * B.size];
}

/* ---------- tiles ---------- */

function tileGeom() {
  // pick integer level nearest current zoom; scale its 256px tiles
  const L = Math.max(0, Math.min(B.max_level, Math.round(cam.zoom)));
  const sc = Math.pow(2, cam.zoom - L);           // screen px per tile px
  return { L, sc, tilePx: B.tile_px * sc };
}

// Render one pyramid level into `layer`, reusing cached <img>s.
// `prefix` selects the tile set ("" = color map, "hill/" = relief
// overlay). Returns the number of viewport tiles still loading.
function renderLevel(layer, cache, L, prefix, badSet) {
  // This level's own scale — the fallback renders at ITS level,
  // not the rounded current one.
  const sc = Math.pow(2, cam.zoom - L);
  const tilePx = B.tile_px * sc;
  const r = MAP.getBoundingClientRect();
  const n = Math.pow(2, L);
  // world->level-L pixel space: px = (w - min)/size * tile_px * 2^L
  const k = (B.tile_px * Math.pow(2, L)) / B.size;
  // Mirrored X: camera position in tile space is measured from
  // max_x (display-x of world-min edge), and each slot shows the
  // horizontally flipped tile from the mirrored column.
  const px = (B.max_x - cam.x) * k, pz = (cam.z - B.min_z) * k;
  const cx = r.width / 2 - px * sc, cy = r.height / 2 - pz * sc;
  const x0 = Math.max(0, Math.floor(-cx / tilePx) - 1);
  const y0 = Math.max(0, Math.floor(-cy / tilePx) - 1);
  const x1 = Math.min(n - 1, Math.ceil((r.width - cx) / tilePx) + 1);
  const y1 = Math.min(n - 1, Math.ceil((r.height - cy) / tilePx) + 1);
  const want = new Set();
  let pending = 0;
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const src = `${prefix}${L}/${n - 1 - tx}_${ty}.webp?v=${TILE_V}`;
      if (badSet.has(src)) continue;
      want.add(src);
      let img = cache.get(src);
      if (!img) {
        img = document.createElement("img");
        img.className = "tile";
        img.draggable = false;
        img.src = src;
        img.style.transform = "scaleX(-1)";
        img.onload = () => { img.dataset.ok = "1"; };
        img.onerror = () => {
          img.remove();
          cache.delete(src);
          badSet.add(src);
        };
        cache.set(src, img);
      }
      if (img.parentNode !== layer) layer.appendChild(img); // demoted fallback imgs move UNDER
      img.style.left = (cx + tx * tilePx) + "px";
      img.style.top = (cy + ty * tilePx) + "px";
      img.style.width = tilePx + "px";
      img.style.height = tilePx + "px";
      if (!img.complete || !img.dataset.ok) pending++;
    }
  }
  for (const [src, img] of cache) {
    if (!want.has(src)) {
      img.remove();
      cache.delete(src);
    }
  }
  return pending;
}

function renderTiles() {
  const { L } = tileGeom();
  const levelChanged = L !== tileLevel;
  if (levelChanged) {
    // Demote the current level to the fallback layer — its <img>s
    // stay in the DOM (browser-cached) and keep covering the view
    // at the new zoom until the new level finishes loading.
    if (tileLevel >= 0) {
      UNDER.innerHTML = "";
      tileImgs.under = tileImgs.cur;
      tileImgs.cur = new Map();
      underLevel = tileLevel;
      underUntil = performance.now() + 1500;
    }
    tileLevel = L;
  }
  const pending = renderLevel(LAYER, tileImgs.cur, L, "", badTiles);
  if (hillOn) renderLevel(HILL, hillImgs, L, "hill/", badTiles);
  const keepUnder =
    underLevel >= 0 &&
    underLevel <= B.max_level &&
    (performance.now() < underUntil || pending > 0);
  if (keepUnder) {
    renderLevel(UNDER, tileImgs.under, underLevel, "", badTiles);
  } else {
    UNDER.innerHTML = "";
    tileImgs.under.clear();
    underLevel = -1;
  }
  EMPTY.style.display = "none";
  prefetchTiles();
}

function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderAll(); });
}

/* ---------- markers ---------- */

function renderMarkers() {
  document.querySelectorAll(".pin").forEach(p => p.remove());
  for (const m of markers) {
    if (ui.hidden[catOf(m)]) continue;
    const [sx, sy] = w2s(m.x, m.z);
    const el = document.createElement("div");
    el.className = "pin sh-" + (m.shape || "dot") + (m.id === sel ? " sel" : "");
    el.style.left = sx + "px"; el.style.top = sy + "px";
    el.style.background = m.color;
    el.dataset.id = m.id;
    const gl = document.createElement("span");
    gl.className = "glyph";
    gl.textContent = SHAPE_SYM[m.shape || "dot"] || "";
    el.appendChild(gl);
    const lb = document.createElement("div");
    lb.className = "pin-label"; lb.textContent = m.name || "(unbenannt)";
    el.appendChild(lb);
    el.addEventListener("click", ev => { ev.stopPropagation(); select(m.id); });
    PINS.appendChild(el);
  }
}

const CAT_NONE = "(ohne Kategorie)";

function catOf(m) { return (m.cat || "").trim() || CAT_NONE; }

function sortMarks(list) {
  const by = ui.sort;
  const name = (a, b) => (a.name || "(unbenannt)").localeCompare(b.name || "(unbenannt)", "de");
  if (by === "new") return list.sort((a, b) => (b.t || 0) - (a.t || 0) || name(a, b));
  if (by === "old") return list.sort((a, b) => (a.t || 0) - (b.t || 0) || name(a, b));
  return list.sort(name);
}

function toggleCat(cat) {
  if (ui.collapsed[cat]) delete ui.collapsed[cat];
  else ui.collapsed[cat] = true;
  persistUi(); renderList();
}

function toggleCatVis(cat) {
  if (ui.hidden[cat]) delete ui.hidden[cat];
  else ui.hidden[cat] = true;
  persistUi(); refresh();
}

function renderList() {
  LIST.innerHTML = "";
  if (markers.length === 0) {
    const e = document.createElement("div");
    e.style.cssText = "padding:14px;color:var(--dim);font-size:14px";
    e.textContent = "Noch keine Markierungen. Klick auf die Karte, um eine zu setzen.";
    LIST.appendChild(e);
    return;
  }
  // Group by category; uncategorized sorts last.
  const groups = new Map();
  for (const m of markers) {
    const c = catOf(m);
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(m);
  }
  const cats = [...groups.keys()].sort((a, b) =>
    a === CAT_NONE ? 1 : b === CAT_NONE ? -1 : a.localeCompare(b, "de"));
  for (const cat of cats) {
    const items = sortMarks(groups.get(cat));
    const closed = !!ui.collapsed[cat];
    const hid = !!ui.hidden[cat];
    const head = document.createElement("div");
    head.className = "cat-head" + (closed ? " closed" : "") + (hid ? " hid" : "");
    head.innerHTML = `<span class="tw">▾</span><span class="cn"></span><span class="cc"></span>
      <button class="eye" title="${hid ? "Kategorie wieder anzeigen" : "Kategorie auf der Karte ausblenden"}">${hid ? "🚫" : "👁"}</button>`;
    head.querySelector(".cn").textContent = cat;
    head.querySelector(".cc").textContent = items.length;
    head.querySelector(".eye").addEventListener("click", ev => {
      ev.stopPropagation(); toggleCatVis(cat);
    });
    head.addEventListener("click", () => toggleCat(cat));
    LIST.appendChild(head);
    const body = document.createElement("div");
    body.className = "cat-body" + (closed ? " closed" : "");
    for (const m of items) {
      const d = document.createElement("div");
      d.className = "mark";
      const sym = SHAPE_SYM[m.shape || "dot"];
      const glyph = sym ? `<span class="glyph-inline">${sym}</span>` : "";
      d.innerHTML = `<span class="dot" style="background:${m.color}">${glyph}</span>
        <span class="nm"></span><span class="xy"></span>
        <button title="Dorthin fliegen">◎</button><button title="Löschen">✕</button>`;
      d.querySelector(".nm").textContent = m.name || "(unbenannt)";
      d.querySelector(".xy").textContent =
        `${Math.round(m.x)}, ${Math.round(m.z)}`;
      d.addEventListener("click", ev => {
        if (ev.target.tagName === "BUTTON") return;
        select(m.id);
      });
      d.querySelectorAll("button")[0].addEventListener("click", () => flyTo(m));
      d.querySelectorAll("button")[1].addEventListener("click", () => del(m.id));
      body.appendChild(d);
    }
    LIST.appendChild(body);
  }
}

function renderCoords() {
  const r = MAP.getBoundingClientRect();
  const [wx, wz] = s2w(r.width / 2, r.height / 2);
  COORDS.textContent =
    `Mitte: ${Math.round(wx)}, ${Math.round(wz)} cm · Zoom ${cam.zoom.toFixed(1)} · ${markers.length} Markierung${markers.length===1?"":"en"}`;
}

function renderAll() {
  MAP.classList.toggle("zoomed", cam.zoom >= 4);
  renderTiles(); renderMarkers(); renderCoords();
}

/* ---------- camera ---------- */

function clampCam() {
  cam.zoom = Math.max(ZMIN, Math.min(B.max_level + ZMAX_EXTRA, cam.zoom));
  const h = B.size / 2;
  cam.x = Math.max(B.min_x - h, Math.min(B.max_x + h, cam.x));
  cam.z = Math.max(B.min_z - h, Math.min(B.max_z + h, cam.z));
}

MAP.addEventListener("wheel", ev => {
  ev.preventDefault();
  const r = MAP.getBoundingClientRect();
  const [wx, wz] = s2w(ev.clientX - r.left, ev.clientY - r.top);
  const z0 = cam.zoom;
  cam.zoom = Math.max(ZMIN, Math.min(B.max_level + ZMAX_EXTRA, cam.zoom - ev.deltaY * 0.0015));
  // keep world point under cursor fixed (x is mirrored — see w2s)
  const s0 = (B.tile_px * Math.pow(2, z0)) / B.size;
  const s1 = (B.tile_px * Math.pow(2, cam.zoom)) / B.size;
  cam.x = wx + (ev.clientX - r.left - r.width / 2) / s1;
  cam.z = wz - (ev.clientY - r.top - r.height / 2) / s1;
  clampCam(); scheduleRender();
}, { passive: false });

MAP.addEventListener("mousedown", ev => {
  if (ev.button !== 0) return;
  const r = MAP.getBoundingClientRect();
  drag = { sx: ev.clientX - r.left, sy: ev.clientY - r.top,
           cx: cam.x, cz: cam.z, moved: false };
  MAP.classList.add("dragging");
});
window.addEventListener("mousemove", ev => {
  if (!drag) return;
  const r = MAP.getBoundingClientRect();
  const dx = ev.clientX - r.left - drag.sx, dy = ev.clientY - r.top - drag.sy;
  if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
  const s = (B.tile_px * Math.pow(2, cam.zoom)) / B.size;
  cam.x = drag.cx + dx / s;   // mirrored X: drag-right pulls world-left
  cam.z = drag.cz - dy / s;
  clampCam(); scheduleRender();
});
window.addEventListener("mouseup", ev => {
  const emptyHit = ev.target === MAP || ["under", "layer", "hill", "pins"].includes(ev.target.id);
  if (drag && !drag.moved && emptyHit) {
    const r = MAP.getBoundingClientRect();
    const [wx, wz] = s2w(ev.clientX - r.left, ev.clientY - r.top);
    addMarker(wx, wz);
  }
  drag = null; MAP.classList.remove("dragging");
});

MAP.addEventListener("click", ev => {
  // clicks on pins stopPropagation; empty-map clicks land here via mouseup
  if (ev.target !== MAP && ev.target.id !== "layer") return;
});

function flyTo(m) {
  cam.x = m.x; cam.z = m.z;
  cam.zoom = Math.max(cam.zoom, Math.min(B.max_level, 4));
  select(m.id); scheduleRender();
}

/* ---------- marker popup ---------- */

let popFor = null, popColor = COLORS[0], popShape = "dot";

function buildColorRow() {
  const row = document.getElementById("popcolors");
  row.innerHTML = "";
  COLORS.forEach(c => {
    const s = document.createElement("div");
    s.className = "sw" + (c === popColor ? " on" : "");
    s.style.background = c;
    s.addEventListener("click", () => {
      popColor = c;
      row.querySelectorAll(".sw").forEach(x => x.classList.remove("on"));
      s.classList.add("on");
    });
    row.appendChild(s);
  });
}

function buildShapeRow() {
  const row = document.getElementById("popshapes");
  row.innerHTML = "";
  for (const s of SHAPES) {
    const b = document.createElement("button");
    b.className = "shp" + (s.id === popShape ? " on" : "");
    b.textContent = s.sym || "●";
    b.title = s.id;
    b.addEventListener("click", () => {
      popShape = s.id;
      row.querySelectorAll(".shp").forEach(x => x.classList.remove("on"));
      b.classList.add("on");
    });
    row.appendChild(b);
  }
}

function buildCatList() {
  const dl = document.getElementById("popcats");
  dl.innerHTML = "";
  const cats = [...new Set(markers.map(catOf).filter(c => c !== CAT_NONE))].sort();
  for (const c of cats) {
    const o = document.createElement("option");
    o.value = c;
    dl.appendChild(o);
  }
}

function openPop(m, sx, sy) {
  popFor = m;
  document.getElementById("poptitle").textContent =
    m.id ? "Markierung bearbeiten" : "Neue Markierung";
  document.getElementById("popname").value = m.name || "";
  document.getElementById("popcat").value = m.cat || "";
  document.getElementById("popdel").style.display = m.id ? "" : "none";
  popColor = m.color || COLORS[markers.length % COLORS.length];
  popShape = m.shape || "dot";
  buildColorRow(); buildShapeRow(); buildCatList();
  POP.style.display = "block";
  // Keep the whole popup inside the viewport — the delete row
  // sits at the bottom and was getting clipped near screen edges.
  const pw = POP.offsetWidth, ph = POP.offsetHeight;
  let left = sx + 12;
  if (left + pw > window.innerWidth - 8) left = sx - pw - 12;
  if (left < 8) left = 8;
  let top = sy - 20;
  if (top + ph > window.innerHeight - 8) top = window.innerHeight - ph - 8;
  if (top < 8) top = 8;
  POP.style.left = left + "px";
  POP.style.top = top + "px";
  setTimeout(() => document.getElementById("popname").focus(), 0);
}
function closePop() { POP.style.display = "none"; popFor = null; }

document.getElementById("popsave").addEventListener("click", () => {
  if (!popFor) return;
  popFor.name = document.getElementById("popname").value.trim() || "(unbenannt)";
  popFor.cat = document.getElementById("popcat").value.trim();
  popFor.color = popColor;
  popFor.shape = popShape;
  popFor.t = Date.now();   // last-write-wins merge key — bump on every save
  if (!popFor.id) {
    popFor.id = "m" + Date.now().toString(36);
    markers.push(popFor);
  }
  persist(); closePop(); refresh();
});
document.getElementById("popcancel").addEventListener("click", closePop);
document.getElementById("popdel").addEventListener("click", () => {
  if (popFor && popFor.id) { del(popFor.id); closePop(); }
});
document.getElementById("popcat").addEventListener("keydown", ev => {
  if (ev.key === "Enter") document.getElementById("popsave").click();
});
document.getElementById("popname").addEventListener("keydown", ev => {
  if (ev.key === "Enter") document.getElementById("popcat").focus();
  if (ev.key === "Escape") closePop();
});

function addMarker(wx, wz) {
  const m = { id: null, x: Math.round(wx), z: Math.round(wz),
              name: "", cat: "", color: COLORS[markers.length % COLORS.length],
              shape: "dot", t: Date.now() };
  const [sx, sy] = w2s(wx, wz);
  const r = MAP.getBoundingClientRect();
  openPop(m, sx, sy);
}

function select(id) {
  sel = (sel === id) ? null : id;
  const m = markers.find(m => m.id === sel);
  if (m) {
    const [sx, sy] = w2s(m.x, m.z);
    openPop(m, sx, sy);
  } else closePop();
  refresh();
}

function del(id) {
  markers = markers.filter(m => m.id !== id);
  tombs[id] = Date.now();              // deletion propagates via tombstone
  pruneTombs();
  if (sel === id) sel = null;
  persist(); refresh();
}

/* ---------- persistence / sharing ---------- */

// Markers are SHARED: the canonical store is a free kvdb.io bucket
// (no account needed, CORS-open). localStorage is only the offline
// cache — when the remote answers, it wins wholesale. View position
// and sidebar UI stay per-browser (localStorage).
const BUCKET = "https://kvdb.io/WZmAxdwi5YWiqTJjJrKtmU";
const REMOTE = BUCKET + "/markers";
const LS_KEY = "minental-marks-v1";
const LS_VIEW = "minental-view-v1";
const LS_UI = "minental-ui-v1";
let remoteRev = 0;
// Tombstones: id -> delete timestamp. A marker survives the merge
// only if its own `t` is newer than the tombstone for its id — so
// two editors deleting/editing concurrently can't resurrect or
// silently drop each other's work (last-writer per marker wins).
let tombs = {};
const TOMB_CAP = 500;
function pruneTombs() {
  const ids = Object.keys(tombs);
  if (ids.length <= TOMB_CAP) return;
  ids.sort((a, b) => tombs[a] - tombs[b]);
  for (const id of ids.slice(0, ids.length - TOMB_CAP)) delete tombs[id];
}

// Three-way-free merge of two docs {markers, tombs}: union by id,
// newest `t` wins per marker, tombstones suppress older copies.
function mergeDocs(a, b) {
  const t = {};
  for (const src of [a.tombs, b.tombs]) {
    if (!src) continue;
    const entries = Array.isArray(src) ? src.map(e => [e.id, e.t]) : Object.entries(src);
    for (const [id, ts] of entries) if ((t[id] || 0) < ts) t[id] = ts;
  }
  const byId = new Map();
  for (const m of [...(a.markers || []), ...(b.markers || [])]) {
    const cur = byId.get(m.id);
    if (!cur || (m.t || 0) >= (cur.t || 0)) byId.set(m.id, m);
  }
  const markers = [...byId.values()].filter(m => (m.t || 0) > (t[m.id] || 0));
  const tombs = {};
  for (const [id, ts] of Object.entries(t)) {
    if (!byId.has(id) || (byId.get(id).t || 0) <= ts) tombs[id] = ts;
  }
  return { markers, tombs };
}

function persistUi() {
  try {
    localStorage.setItem(LS_UI, JSON.stringify({
      collapsed: ui.collapsed, hidden: ui.hidden, sort: ui.sort,
    }));
  } catch {}
}
function loadUi() {
  try {
    const u = JSON.parse(localStorage.getItem(LS_UI) || "null");
    if (u) {
      if (u.collapsed && typeof u.collapsed === "object") ui.collapsed = u.collapsed;
      if (u.hidden && typeof u.hidden === "object") ui.hidden = u.hidden;
      if (["name", "new", "old"].includes(u.sort)) ui.sort = u.sort;
    }
  } catch {}
  document.getElementById("sortsel").value = ui.sort;
}
document.getElementById("sortsel").addEventListener("change", ev => {
  ui.sort = ev.target.value; persistUi(); renderList();
});
document.getElementById("colall").addEventListener("click", () => {
  for (const m of markers) ui.collapsed[catOf(m)] = true;
  persistUi(); renderList();
});
document.getElementById("expall").addEventListener("click", () => {
  ui.collapsed = {};
  persistUi(); renderList();
});

let pushTimer = null;
function pushRemote() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    fetch(REMOTE, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markers, tombs, rev: ++remoteRev }),
    }).catch(() => {});
  }, 800);
}

async function fetchRemote() {
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(REMOTE, { signal: ctl.signal, cache: "no-store" });
    clearTimeout(to);
    if (!r.ok) return null;
    const d = await r.json();
    if (d && Array.isArray(d.markers)) {
      remoteRev = d.rev | 0;
      return { markers: d.markers, tombs: d.tombs || {} };
    }
  } catch {}
  return null;
}

let lastEditAt = 0;
function persist() {
  lastEditAt = Date.now();
  try { localStorage.setItem(LS_KEY, JSON.stringify({ markers, tombs })); } catch {}
  localStorage.setItem(LS_VIEW, JSON.stringify({ x: cam.x, z: cam.z, zoom: cam.zoom }));
  pushRemote();
}

function loadLocalDoc() {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (d && Array.isArray(d.markers)) return { markers: d.markers, tombs: d.tombs || {} };
    if (Array.isArray(d)) return { markers: d, tombs: {} };   // pre-merge format
  } catch {}
  return { markers: [], tombs: {} };
}

async function loadMarkers() {
  const remote = await fetchRemote();
  if (remote === null) {
    const d = loadLocalDoc();        // offline → local cache
    markers = d.markers; tombs = d.tombs;
    return;
  }
  const local = loadLocalDoc();
  if (remote.markers.length === 0 && Object.keys(remote.tombs).length === 0 && local.markers.length > 0) {
    // First migration: local marks predate the shared store.
    markers = local.markers; tombs = local.tombs;
    pushRemote();
    return;
  }
  const merged = mergeDocs(local, remote);
  markers = merged.markers; tombs = merged.tombs;
  // If our side knew something the remote didn't (offline edits,
  // deletes), push the merged doc back up.
  if (JSON.stringify(merged.markers) !== JSON.stringify(remote.markers) ||
      JSON.stringify(merged.tombs) !== JSON.stringify(remote.tombs)) {
    pushRemote();
  }
}

// Once per day per browser: snapshot the shared markers into a
// dated backup key inside the same bucket — silent, no downloads.
async function dailyBackup() {
  const today = new Date().toISOString().slice(0, 10);
  if (localStorage.getItem("minental-backup-day") === today) return;
  localStorage.setItem("minental-backup-day", today);
  try {
    await fetch(`${BUCKET}/b-${today}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: today, markers, rev: remoteRev }),
    });
  } catch {}
}

// Live-ish sync for viewers: poll the shared store every 15 s and
// adopt remote markers when they differ. Skips while a local push
// is still debouncing (pushTimer) or within 2 s of a local edit, so
// a poll can't momentarily revert a just-added marker before its
// PUT lands. Tab-visible refocus polls immediately.
async function pollRemote() {
  if (document.hidden || pushTimer || Date.now() - lastEditAt < 2000) return;
  const remote = await fetchRemote();
  if (remote === null) return;
  const merged = mergeDocs({ markers, tombs }, remote);
  if (JSON.stringify(merged.markers) !== JSON.stringify(markers) ||
      JSON.stringify(merged.tombs) !== JSON.stringify(tombs)) {
    markers = merged.markers; tombs = merged.tombs;
    refresh();
  }
  // Our merged state is newer than what the store holds → publish it.
  if (JSON.stringify(merged.markers) !== JSON.stringify(remote.markers) ||
      JSON.stringify(merged.tombs) !== JSON.stringify(remote.tombs)) {
    pushRemote();
  }
}

function loadView() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_VIEW) || "null");
    if (v && isFinite(v.x) && isFinite(v.z) && isFinite(v.zoom)) {
      cam.x = v.x; cam.z = v.z; cam.zoom = v.zoom;
      return;
    }
  } catch {}
  cam.x = (B.min_x + B.max_x) / 2; cam.z = (B.min_z + B.max_z) / 2;
  cam.zoom = 3;
}

document.getElementById("zin").onclick = () => { cam.zoom = Math.min(B.max_level + ZMAX_EXTRA, cam.zoom + 1); scheduleRender(); };
document.getElementById("zout").onclick = () => { cam.zoom = Math.max(ZMIN, cam.zoom - 1); scheduleRender(); };
document.getElementById("zfit").onclick = () => {
  cam.x = (B.min_x + B.max_x) / 2; cam.z = (B.min_z + B.max_z) / 2;
  // Fit the whole world rect into the map viewport: world width
  // on screen = tile_px * 2^zoom px.
  const r = MAP.getBoundingClientRect();
  const fit = Math.min(r.width, r.height) * 0.92 / B.tile_px;
  cam.zoom = Math.max(ZMIN, Math.min(B.max_level + ZMAX_EXTRA, Math.log2(fit)));
  scheduleRender();
};
document.getElementById("hillbtn").onclick = toggleHill;

// Service worker: repeat visits + offline read access. Registered
// last so a SW bug can never block the app.
if ("serviceWorker" in navigator) {
  addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
// Warm the browser cache with the tile ring just outside the
// viewport — the next pan/zoom then paints from memory.
let prefetchTimer = null;
function prefetchTiles() {
  if (prefetchTimer) return;
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    const L = tileLevel;
    if (L < 0) return;
    const sc = Math.pow(2, cam.zoom - L);
    const tilePx = B.tile_px * sc;
    const r = MAP.getBoundingClientRect();
    const n = Math.pow(2, L);
    const k = (B.tile_px * Math.pow(2, L)) / B.size;
    const px = (B.max_x - cam.x) * k, pz = (cam.z - B.min_z) * k;
    const cx = r.width / 2 - px * sc, cy = r.height / 2 - pz * sc;
    const x0 = Math.max(0, Math.floor(-cx / tilePx) - 2);
    const y0 = Math.max(0, Math.floor(-cy / tilePx) - 2);
    const x1 = Math.min(n - 1, Math.ceil((r.width - cx) / tilePx) + 2);
    const y1 = Math.min(n - 1, Math.ceil((r.height - cy) / tilePx) + 2);
    for (const [prefix, cache] of [["", tileImgs.cur], ["hill/", hillImgs]]) {
      if (prefix === "hill/" && !hillOn) continue;
      for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
        const src = `${prefix}${L}/${n - 1 - tx}_${ty}.webp?v=${TILE_V}`;
        if (badTiles.has(src) || cache.has(src)) continue;
        const im = new Image();
        im.src = src;
      }
    }
  }, 600);
}

function toggleHill() {
  hillOn = !hillOn;
  HILL.classList.toggle("on", hillOn);
  document.getElementById("hillbtn").classList.toggle("on", hillOn);
  scheduleRender();
}

window.addEventListener("keydown", ev => {
  const tag = ev.target && ev.target.tagName;
  if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
  if (ev.key === "Escape") { closePop(); sel = null; refresh(); return; }
  if (ev.key === "+" || ev.key === "=") { cam.zoom = Math.min(B.max_level + ZMAX_EXTRA, cam.zoom + 1); scheduleRender(); }
  else if (ev.key === "-" || ev.key === "_") { cam.zoom = Math.max(ZMIN, cam.zoom - 1); scheduleRender(); }
  else if (ev.key === "0") { document.getElementById("zfit").click(); }
  else if (ev.key === "h" || ev.key === "H") { toggleHill(); }
  else if (ev.key.startsWith("Arrow")) {
    const step = (B.size * Math.pow(2, cam.zoom)) / B.tile_px / 8;
    if (ev.key === "ArrowLeft") cam.x += step;
    else if (ev.key === "ArrowRight") cam.x -= step; // mirrored X
    else if (ev.key === "ArrowUp") cam.z -= step;
    else cam.z += step;
    clampCam(); scheduleRender();
    ev.preventDefault();
  }
});
window.addEventListener("resize", scheduleRender);

function refresh() { renderMarkers(); renderList(); renderCoords(); }

/* ---------- boot ---------- */

fetch("bounds.json").then(r => r.json()).then(async b => {
  B = b; B.max_level = b.max_level ?? ZMAX_FALLBACK;
  loadUi(); loadView();
  await loadMarkers();
  clampCam(); renderAll(); refresh();
  dailyBackup();
  setInterval(pollRemote, 15000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pollRemote();
  });
}).catch(() => {
  EMPTY.textContent = "Karte konnte nicht geladen werden (bounds.json fehlt).";
});
