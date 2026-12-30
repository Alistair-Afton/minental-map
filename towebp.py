"""Transcode all pyramid tiles PNG -> WebP (q90) in parallel.

PNGs of photographic-ish renders are ~3x larger than lossy WebP q90
at visually identical quality. Keeps the .png files (reproducible
bake output) — delete them manually once the .webp site is verified.

Run:  python towebp.py   (from the site root)
"""
import concurrent.futures as cf
import os
import sys
import time
from PIL import Image

ROOT = os.path.dirname(os.path.abspath(__file__))
LEVELS = [str(i) for i in range(9)]
# Extra tile sets beyond the root pyramid (e.g. hillshade overlay).
EXTRA_DIRS = ["hill"]
QUALITY = 90


def job(path):
    dst = os.path.splitext(path)[0] + ".webp"
    # Skip only if the .webp is at least as new as the .png — a rebake
    # rewrites the PNG, so stale WebPs must be re-encoded.
    if os.path.exists(dst) and os.path.getmtime(dst) >= os.path.getmtime(path):
        return dst, 0
    try:
        im = Image.open(path).convert("RGB")
        im.save(dst, "WEBP", quality=QUALITY, method=6)
        return dst, os.path.getsize(path) - os.path.getsize(dst)
    except Exception as e:  # noqa: BLE001 - report and continue
        print(f"FAIL {path}: {e}", file=sys.stderr)
        return dst, 0


def main():
    jobs = []
    dirs = [os.path.join(ROOT, lv) for lv in LEVELS]
    dirs += [os.path.join(ROOT, ex, lv) for ex in EXTRA_DIRS for lv in LEVELS]
    for d in dirs:
        if not os.path.isdir(d):
            continue
        jobs += [os.path.join(d, fn) for fn in os.listdir(d) if fn.endswith(".png")]
    print(f"{len(jobs)} tiles to transcode (q{QUALITY})")
    t0 = time.time()
    saved = 0
    done = 0
    with cf.ProcessPoolExecutor(max_workers=os.cpu_count() or 8) as ex:
        for dst, delta in ex.map(job, jobs, chunksize=64):
            saved += delta
            done += 1
            if done % 2000 == 0:
                print(f"  {done}/{len(jobs)}  saved={saved/1e9:.2f} GB  {time.time()-t0:.0f}s")
    print(f"done: {done} tiles in {time.time()-t0:.0f}s, saved {saved/1e9:.2f} GB")


if __name__ == "__main__":
    main()
