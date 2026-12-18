"""Map icons from the realtimenext pictures (data/rtn/, see fetch-icons.py):
  web/public/icons/<id>.webp        the pictures in use, 160 px
  web/public/data/vehicles.json     {"series": {"91550630": {"model", "icon"}}, "evn": {"<EVN>": icon}}
                                    series = first 8 digits of the EVN; evn = vehicles with another picture than
                                    their series (special liveries)
"""
import collections
import json
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RTN = os.path.join(ROOT, "data", "rtn")
PUB = os.path.join(ROOT, "web", "public")
SIZE = 160
NO_PICTURE = {None, 1}          # 1 = null.webp (grey question mark)
EXTRA = {                       # series without a picture upstream -> same type elsewhere
    "91811293": ("Siemens Vectron", 145), "98430448": ("Ganz-MÁVAG DVM-2", 146), "94551435": ("Stadler Flirt", 141),
    "91430470": ("Siemens Taurus", 142), "92801232": ("DB BR 232 „Ludmilla“", 1001),
}

OWN = os.path.join(ROOT, "tools", "own-icons")      # pictures from Emil, <id>.webp with ids from 1001

files = {i["id"]: os.path.basename(i["url"]) for i in json.load(open(os.path.join(RTN, "icons.json"), encoding="utf-8"))}
live = [v for v in json.load(open(os.path.join(RTN, "live.json"), encoding="utf-8")) if v.get("is_rail_uic")]
count, models = collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
for v in live:
    s = v["rail_uic"][:8]
    if v.get("category") not in NO_PICTURE and v["category"] in files:
        count[s][v["category"]] += 1
    if v.get("vehicleModel"):
        models[s][v["vehicleModel"]] += 1
series = {}
for s in sorted(set(count) | set(models) | set(EXTRA)):
    model = models[s].most_common(1)[0][0] if models[s] else EXTRA.get(s, (None,))[0]
    icon = count[s].most_common(1)[0][0] if count[s] else EXTRA.get(s, (None, None))[1]
    series[s] = {"model": model, "icon": icon}
for s, (model, icon) in EXTRA.items():
    series[s]["icon"] = icon
evn = {v["rail_uic"]: v["category"] for v in live
       if v.get("category") not in NO_PICTURE and v["category"] in files and v["category"] != series[v["rail_uic"][:8]]["icon"]}
used = sorted({x["icon"] for x in series.values() if x["icon"]} | set(evn.values()))
os.makedirs(os.path.join(PUB, "icons"), exist_ok=True)
for i in used:
    im = Image.open(os.path.join(OWN, f"{i}.webp") if i > 1000 else os.path.join(RTN, "icons", files[i])).convert("RGBA")
    im.thumbnail((SIZE, SIZE), Image.LANCZOS)
    im.save(os.path.join(PUB, "icons", f"{i}.webp"), quality=88, method=6)
with open(os.path.join(PUB, "data", "vehicles.json"), "w", encoding="utf-8", newline="\n") as f:
    json.dump({"series": series, "evn": dict(sorted(evn.items()))}, f, ensure_ascii=False, indent=1)
print(len(used), "icons,", len(series), "series,", len(evn), "own pictures")
