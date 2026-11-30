"""Per segment, per marcher (size, height 1.0): the events at each change, tagged fade / stopgo / steps.
usage: summarize.py plan.json show.probe.json [--h 1.0] [--all-heights]"""
import json, sys, re, collections
plan, show = json.load(open(sys.argv[1])), json.load(open(sys.argv[2]))
segs = show["segments"]
K = len(show["holds"])
ends = [s["count"] for s in segs[1:]] + [K + 1]
def tag(e):
    if e["kind"] == "crossfade": return "FADE"
    c = e["clip"]
    if re.match(r"(stop|hold|go)2?_", c) or (e.get("clip2") or "").startswith("go"): return "STOPGO"
    if c.startswith("live"): return "LIVE"
    if e["kind"] == "transition": return re.sub(r"_?-h\d+$", "", c.split("__")[0])
    return None
H = float(sys.argv[sys.argv.index("--h") + 1]) if "--h" in sys.argv else 1.0
tot = collections.Counter()
for s, end in zip(segs, ends):
    print(f"\n== {s['id']}: {s['title']}  (show counts {s['count']}-{end - 1})")
    for p in plan:
        if p["h"] != H: continue
        evs = [e for e in p["events"] if s["count"] - 1 <= e["c"] < end - 1]
        tags = []
        for e in evs:
            t = tag(e)
            if t and not t.startswith(("stepoff", "halt")):
                tags.append(f"{e['c'] - s['count'] + 2}:{t}")
                tot[(p["section"], t if t in ("FADE", "STOPGO", "LIVE") else "steps")] += 1
        print(f"  {p['section']:7} {p['size']:>2}to5: " + " ".join(dict.fromkeys(tags)))
print("\ntotals (events)", dict(tot))
