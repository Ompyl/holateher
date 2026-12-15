"""One-time download of the vehicle pictures of realtimenext.hu (allowed by its maintainer), into data/rtn/ (not in git).

  python tools/fetch-icons.py            # icon list, live list (which vehicle has which picture), pictures
Files that are already there are not requested again. tools/build-icons.py makes the map icons out of them.
"""
import json
import os
import time
import urllib.request

API = "https://api.realtimenext.hu/api/"
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "rtn")


def get(path, name):
    f = os.path.join(OUT, name)
    if os.path.exists(f) and os.path.getsize(f):
        return f
    with urllib.request.urlopen(urllib.request.Request(API + path, headers={"User-Agent": "holateher icon fetch"}), timeout=60) as r:
        body = r.read()
    with open(f, "wb") as fh:
        fh.write(body)
    time.sleep(0.5)
    return f


os.makedirs(os.path.join(OUT, "icons"), exist_ok=True)
icons = json.load(open(get("admin/icons/bkv", "icons.json"), encoding="utf-8"))
live = json.load(open(get("bkv/vehicles/online/map", "live.json"), encoding="utf-8"))
failed = 0
for ic in icons:
    try:
        get(ic["url"], "icons/" + os.path.basename(ic["url"]))
    except Exception as e:
        failed += 1
        print("failed:", ic["id"], e)
print(len(icons), "icons listed,", len(os.listdir(os.path.join(OUT, "icons"))), "files,", failed, "failed,", len(live), "live vehicles")
