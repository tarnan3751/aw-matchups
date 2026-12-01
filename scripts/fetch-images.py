#!/usr/bin/env python3
"""Copy champion portraits and icons from mcoc.gg into assets/.

Images are Kabam's game art as served by mcoc.gg; they're credited on the
page and in the README. Run after refreshing the data export:

    python3 scripts/fetch-images.py [raw/mcoc-gg-data-YYYY-MM-DD.json] [--force]

Needs Pillow (pip install pillow) to shrink portraits to 128x128 WebP.
Downloads one file at a time with a short pause, and skips files it already
has unless --force is given.
"""
import json, sys, time, glob, os, io, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = "https://mcoc.gg/images"
args = [a for a in sys.argv[1:] if not a.startswith("--")]
force = "--force" in sys.argv
raw_path = args[0] if args else sorted(glob.glob(os.path.join(ROOT, "raw", "mcoc-gg-data-*.json")))[-1]
raw = json.load(open(raw_path))
version = raw.get("site_version", "")

def get(url):
    req = urllib.request.Request(f"{url}?v={version}", headers={"User-Agent": "aw-matchups image sync"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()

def save(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)

def sync(items, label):
    done = skipped = failed = 0
    for url, dest, transform in items:
        # Heavy SVG icons are replaced by PNGs (scripts/shrink-icons.mjs); don't fetch those again.
        have = os.path.exists(dest) or (dest.endswith(".svg") and os.path.exists(dest[:-4] + ".png"))
        if have and not force:
            skipped += 1
            continue
        try:
            data = get(url)
            save(dest, transform(data) if transform else data)
            done += 1
        except Exception as e:  # keep going; report at the end
            failed += 1
            print(f"  failed {url}: {e}", file=sys.stderr)
        time.sleep(0.15)
    print(f"{label}: {done} downloaded, {skipped} already there, {failed} failed")

def shrink(data):
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert("RGBA").resize((128, 128), Image.LANCZOS)
    out = io.BytesIO()
    im.save(out, "WEBP", quality=82, method=6)
    return out.getvalue()

A = os.path.join(ROOT, "assets")
sync([(f"{BASE}/portraits/{c['image']}.webp", os.path.join(A, "portraits", f"{c['image']}.webp"), shrink)
      for c in raw["data_champions"] if c.get("image")], "portraits")
sync([(f"{BASE}/icons/{k}.svg", os.path.join(A, "icons", f"{k}.svg"), None)
      for k in sorted({a["class"] for a in raw["data_ability"] if a.get("class")})], "effect icons")
sync([(f"{BASE}/icons/{c['name'].lower()}-color.svg", os.path.join(A, "icons", "class", f"{c['name'].lower()}.svg"), None)
      for c in raw["data_class"]], "class icons")
