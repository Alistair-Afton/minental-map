"""Prune redundant pyramid tiles before deploy.

Two rules, both safe because missing tiles simply fall back to the
coarser parent level in the viewer (badTiles -> skip, UNDER layer):

1. CLEAR    - >=99% of pixels are within tolerance of the bake's
              clear color. Void tiles with a handful of edge hits;
              the parent level shows the same void cheaper.
2. SAMEAS   - >=98% of pixels match the corresponding quadrant of
              the parent tile (resampled) within +-3 per channel.
              The child adds no information the parent lacks.

All image math runs through PIL C paths (resize + ImageChops +
histogram) — no per-pixel Python loops.

Writes pruned.txt (manifest) and deletes both .webp and .png of
pruned tiles. Reversible: re-run the bake / towebp.py.

Run:  python prune.py            (dry-run report)
      python prune.py --apply    (actually delete)
"""
import os
import sys
from PIL import Image, ImageChops

ROOT = os.path.dirname(os.path.abspath(__file__))
LEVELS = [str(i) for i in range(9)]
CLEAR = (22, 26, 20)          # bake clear color (RGB)
SMALL = 64                    # analysis resolution — plenty for a
                              # 99%/98% threshold, ~16x faster
CLEAR_TOL = 8                 # webp q90 noise around the clear color
SAME_TOL = 3
CLEAR_FRAC = 0.99
SAME_FRAC = 0.98
MANIFEST = os.path.join(ROOT, "pruned.txt")


def load_small(path):
    try:
        return Image.open(path).convert("RGB").resize(
            (SMALL, SMALL), Image.BILINEAR)
    except Exception:
        return None


def frac_close(im_a, im_b, tol):
    """Fraction of pixels whose max channel diff <= tol."""
    d = ImageChops.difference(im_a, im_b)
    r, g, b = d.split()
    mx = ImageChops.lighter(ImageChops.lighter(r, g), b)
    hist = mx.point(lambda v: 255 if v <= tol else 0).histogram()
    return hist[255] / (SMALL * SMALL)


def frac_within(im, ref_rgb, tol):
    return frac_close(im, Image.new("RGB", im.size, ref_rgb), tol)


def child_tx_ty(fn, n):
    """Filename is `<mirrored_tx>_<ty>.webp`; recover display tx,ty."""
    base = fn.rsplit(".", 1)[0]
    mx, ty = base.split("_")
    return n - 1 - int(mx), int(ty)


def parent_quadrant(parent_im, tx, ty):
    """The 2x2 quadrant of the parent tile covering child (tx,ty),
    resampled to SMALL x SMALL. parent_im is already SMALL."""
    h = parent_im.size[1]
    x0 = (tx % 2) * h // 2
    y0 = (ty % 2) * h // 2
    q = parent_im.crop((x0, y0, x0 + h // 2, y0 + h // 2))
    return q.resize((SMALL, SMALL), Image.BILINEAR)


def main():
    apply = "--apply" in sys.argv
    pruned = []

    # Pass 1: clear-color prune (L0 has no parent — skip it).
    for lv in LEVELS[1:]:
        d = os.path.join(ROOT, lv)
        if not os.path.isdir(d):
            continue
        for fn in os.listdir(d):
            if not fn.endswith(".webp"):
                continue
            im = load_small(os.path.join(d, fn))
            if im is not None and frac_within(im, CLEAR, CLEAR_TOL) >= CLEAR_FRAC:
                pruned.append((lv, fn))
        print(f"L{lv}: clear pass done ({len(pruned)} total)", flush=True)

    # Pass 2: identical-to-parent-quadrant.
    already = set(pruned)
    parent_cache = {}
    for lv_i in range(1, len(LEVELS)):
        lv = LEVELS[lv_i]
        d = os.path.join(ROOT, lv)
        if not os.path.isdir(d):
            continue
        n_child = 1 << int(lv)
        n_par = n_child // 2
        plv = LEVELS[lv_i - 1]
        for fn in os.listdir(d):
            if not fn.endswith(".webp") or (lv, fn) in already:
                continue
            tx, ty = child_tx_ty(fn, n_child)
            pmx = n_par - 1 - (tx // 2)
            pfn = f"{pmx}_{ty // 2}.webp"
            pkey = (plv, pfn)
            if pkey not in parent_cache:
                parent_cache[pkey] = load_small(os.path.join(ROOT, plv, pfn))
            par = parent_cache[pkey]
            if par is None:
                continue
            child = load_small(os.path.join(d, fn))
            if child is None:
                continue
            ref = parent_quadrant(par, tx, ty)
            if frac_close(child, ref, SAME_TOL) >= SAME_FRAC:
                pruned.append((lv, fn))
                already.add((lv, fn))
        print(f"L{lv}: parent-compare done (+{len(pruned)})", flush=True)

    total_bytes = 0
    for lv, fn in pruned:
        for ext in (".webp", ".png"):
            p = os.path.join(ROOT, lv, fn.rsplit(".", 1)[0] + ext)
            if os.path.exists(p):
                total_bytes += os.path.getsize(p)
    print(f"\nprune candidates: {len(pruned)} ~{total_bytes/1e6:.1f} MB")
    if not apply:
        print("dry-run — pass --apply to delete")
        return
    with open(MANIFEST, "w") as mf:
        for lv, fn in pruned:
            mf.write(f"{lv}/{fn}\n")
            for ext in (".webp", ".png"):
                p = os.path.join(ROOT, lv, fn.rsplit(".", 1)[0] + ext)
                if os.path.exists(p):
                    os.remove(p)
    print(f"deleted {len(pruned)} tiles, manifest -> {MANIFEST}")


if __name__ == "__main__":
    main()
