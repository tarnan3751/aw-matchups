#!/usr/bin/env python3
"""Download a season's Alliance War post from Kabam and the MCOC wiki's node list into raw/.

    python3 scripts/fetch-season.py alliance-war-season-71
    node scripts/build-season.mjs raw/kabam-aw-season-71.json raw/wiki-node.json

The post comes from playcontestofchampions.com's WordPress API; the node
descriptions from marvel-contestofchampions.fandom.com's Node page.
"""
import sys, os, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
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
