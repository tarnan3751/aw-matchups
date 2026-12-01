#!/usr/bin/env python3
"""Download a season's Alliance War post from Kabam and the MCOC wiki's node list into raw/.

    python3 scripts/fetch-season.py alliance-war-season-71
    python3 scripts/fetch-season.py --latest     # the newest season post (or the current one again, for newer wiki text)
    node scripts/build-season.mjs raw/kabam-aw-season-71.json raw/wiki-node.json

The post comes from playcontestofchampions.com's WordPress API; the node
descriptions from marvel-contestofchampions.fandom.com's Node page.
"""
import sys, os, re, json, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UA = {"User-Agent": "aw-matchups season sync"}

def latest_slug():
    """The newest "alliance-war-season-N" post on Kabam's site."""
    url = "https://playcontestofchampions.com/wp-json/wp/v2/posts?search=alliance%20war%20season&per_page=20&_fields=slug"
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        posts = json.load(r)
    nums = [int(m.group(1)) for p in posts for m in [re.match(r"^alliance-war-season-(\d+)$", p["slug"])] if m]
    return f"alliance-war-season-{max(nums)}" if nums else None

if "--latest" in sys.argv:
    # Only download when Kabam has posted a newer season than data/season.json.
    slug = latest_slug()
    try:
        current = json.load(open(os.path.join(ROOT, "data", "season.json")))["season"]
    except Exception:
        current = 0
    if not slug or int(slug.rsplit("-", 1)[1]) <= int(current):
        # Same season: download it again anyway, for the wiki's newer node descriptions.
        slug = f"alliance-war-season-{current}"
        print(f"Season {current} is still the latest; refreshing its post and the wiki's node list.")
    else:
        print(f"New season post: {slug}")
else:
    slug = sys.argv[1] if len(sys.argv) > 1 else "alliance-war-season-71"
num = "".join(ch for ch in slug if ch.isdigit()) or "x"
jobs = [
    (f"https://playcontestofchampions.com/wp-json/wp/v2/posts?slug={slug}&_fields=id,date,title,link,content", f"kabam-aw-season-{num}.json"),
    ("https://marvel-contestofchampions.fandom.com/api.php?action=parse&page=Node&prop=text&format=json", "wiki-node.json"),
]
os.makedirs(os.path.join(ROOT, "raw"), exist_ok=True)
for url, name in jobs:
    req = urllib.request.Request(url, headers={"User-Agent": "aw-matchups season sync"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    open(os.path.join(ROOT, "raw", name), "wb").write(data)
    print(f"raw/{name}: {len(data)} bytes")
