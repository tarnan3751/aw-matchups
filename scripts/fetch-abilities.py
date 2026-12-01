#!/usr/bin/env python3
"""Download each champion's ability text from mcoc.gg into raw/abilities/.

    python3 scripts/fetch-abilities.py [raw/mcoc-gg-data-YYYY-MM-DD.json] [--force] [--if-site-changed]

mcoc.gg keeps every champion's full kit (sections such as "Passive",
"Special Attack 1", "Signature Ability", each a list of paragraphs) in
json/champions/<image>.json. scripts/build-data.mjs links each ability,
immunity and counter tag to the paragraphs that grant it.
Downloads one file at a time with a short pause; skips files it already has.
"""
import json, sys, time, glob, os, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
args = [a for a in sys.argv[1:] if not a.startswith("--")]
force = "--force" in sys.argv
raw_path = args[0] if args else sorted(glob.glob(os.path.join(ROOT, "raw", "mcoc-gg-data-*.json")))[-1]
raw = json.load(open(raw_path))
version = raw.get("site_version", "")
out_dir = os.path.join(ROOT, "raw", "abilities")
os.makedirs(out_dir, exist_ok=True)
# Kits change when mcoc.gg updates (its site version changes): download them all again then.
stamp = os.path.join(out_dir, ".site-version")
if "--if-site-changed" in sys.argv and (not os.path.exists(stamp) or open(stamp).read().strip() != str(version)):
    force = True
done = skipped = failed = 0
for c in raw["data_champions"]:
    img = c.get("image")
    if not img:
        continue
    dest = os.path.join(out_dir, f"{img}.json")
    if os.path.exists(dest) and not force:
        skipped += 1
        continue
    try:
        req = urllib.request.Request(f"https://mcoc.gg/json/champions/{img}.json?v={version}", headers={"User-Agent": "aw-matchups ability sync"})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = r.read()
        json.loads(data)
        open(dest, "wb").write(data)
        done += 1
    except Exception as e:
        failed += 1
        print(f"  failed {img}: {e}", file=sys.stderr)
    time.sleep(0.15)
if not failed:
    open(stamp, "w").write(str(version))
print(f"ability text: {done} downloaded, {skipped} already there, {failed} failed")
