"""Summarize out/body/turns/report.json against the loops' own baseline: per size class and kind."""
import json, re, sys, collections
import numpy as np
sys.path.insert(0, "src")
from ompose import turns as T
from ompose.loops import SAMPLES_PER_COUNT as SPC
rep = json.load(open("out/body/turns/report.json"))
H = float(sys.argv[1]) if len(sys.argv) > 1 else 1.0
sfx = "" if H == 1.0 else f"-h{round(H*100):03d}"
def base_of(name):
    m = re.match(r"(place2?|cut2?|restep2?)_(.+?)__(.+?)(-h\d+)?$", name); return m.group(1).rstrip("2"), m.group(2), m.group(3)
def size_of(st):
    return int(re.search(r"(\d+)to5", st).group(1))
# baseline: each loop over one count, both counts
base = {}
for n in sorted({size_of(x) for x in ["4to5"]} | set(T.SIZES)):
    for g, yaw in T.STATES:
        f, tr = T.move(H, g, yaw, n)
        w = np.array([f[i % len(f)] + (i / SPC) * np.array([tr[0], 0, tr[1]]) for i in range(2 * SPC + 1)])
        base[T.state_name(g, yaw, n)] = T.legs(w)
rows = collections.defaultdict(list)
for name, r in rep.items():
    if not name.endswith(sfx) or (sfx == "" and "-h" in name): continue
    kind, a, b = base_of(name)
    ba, bb = base[a], base[b]
    cls = min(size_of(a), size_of(b)) if "back" not in a + b else size_of(a if "back" not in a else b)
    rows[(cls, kind)].append({**r, "name": name, "dk172": r["knee172"] - max(ba["knee172"], bb["knee172"]) / 2,
                              "djump": r["jump_cm"] / max(ba["jump_cm"], bb["jump_cm"])})
print(f"{'class':>5} {'kind':6} {'n':>4} {'slide max':>9} {'knee172 over loop/2 max':>24} {'jump/loop max':>13}  worst")
for (cls, kind), rs in sorted(rows.items(), key=lambda kv: (-kv[0][0], kv[0][1])):
    w = max(rs, key=lambda r: (r["slide_cm"] > 2) * 10 + r["dk172"] / 30 + r["djump"])
    print(f"{cls:>5} {kind:6} {len(rs):>4} {max(r['slide_cm'] for r in rs):>9.2f} {max(r['dk172'] for r in rs):>24.1f} {max(r['djump'] for r in rs):>13.2f}  {w['name']} {w['slide_cm']} k{w['knee172']} j{w['jump_cm']}")
