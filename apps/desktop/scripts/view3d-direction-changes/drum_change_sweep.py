"""Prototype: a one-count body.change between drum moves (crab loops, plain march), stitched between the loops,
with metrics against the loops' own. usage: proto.py out.jsonl [--sizes 8 6 ...] [--heights 1.0] [--pairs all|...]"""
import sys, json, argparse, functools
import numpy as np
sys.path.insert(0, "/mnt/ssd/worktrees/claude/om-pose/crab-smooth-reversal/src")
from ompose import body, crab_reverse as cr, turns as T
from ompose.body import J
from ompose.loops import SAMPLES_PER_COUNT as SPC

UP = cr._upper()

@functools.lru_cache(None)
def mv(h, n, m):
    """A drum move by name: 'F', 'B' (plain march), 'L045', 'R090' ... (crab). Frames, travel (x, z) body units."""
    if m in ("F", "B"):
        return T.move(h, m, 0, n)
    f, tr, _, _ = cr.crab_loop(UP, h, m[0], n, int(m[1:]))
    return f, tr

def ang(A, B, C):
    u = A - B; v = C - B
    return np.degrees(np.arccos(np.clip((u * v).sum(-1) / np.linalg.norm(u, axis=-1) / np.linalg.norm(v, axis=-1), -1, 1)))

def metrics(F, lo, hi):
    r = {}
    slide = 0.0
    for sd in "lr":
        for lm in ("toe", "heel"):
            t = F[:, J[f"{sd}_{lm}"]]
            down = np.where(t[:, 1] < 0.003)[0]
            for run in np.split(down, np.where(np.diff(down) > 1)[0] + 1) if len(down) else []:
                if len(run) > 2 and run[-1] >= lo - 4 and run[0] <= hi + 4:
                    slide = max(slide, float(np.ptp(t[run][:, [0, 2]], axis=0).max()))
    r["slide"] = round(slide * 100, 2)
    k = np.maximum(ang(F[:, J["l_hip"]], F[:, J["l_knee"]], F[:, J["l_ankle"]]), ang(F[:, J["r_hip"]], F[:, J["r_knee"]], F[:, J["r_ankle"]]))
    r["knee172"] = int((k[lo:hi] > 172).sum())
    d = np.linalg.norm(np.diff(F, axis=0), axis=2).max(axis=1)
    r["jump"] = round(float(d[lo:hi].max() * 100), 2)
    Lp = F[:, [J["l_ankle"], J["l_toe"], J["l_heel"]]]; Rp = F[:, [J["r_ankle"], J["r_toe"], J["r_heel"]]]
    r["feet_min"] = round(float(np.linalg.norm(Lp[:, :, None] - Rp[:, None], axis=-1).min(axis=(1, 2))[lo:hi].min() * 100), 1)
    r["knees_min"] = round(float(np.linalg.norm(F[:, J["l_knee"]] - F[:, J["r_knee"]], axis=-1)[lo:hi].min() * 100), 1)
    air = np.all(F[lo:hi][:, [J["l_toe"], J["r_toe"], J["l_heel"], J["r_heel"]], 1] > 0.003, axis=1)
    r["air"] = int(air.sum())
    return r

def loop_world(g, tv, t0, t1, at):
    tv3 = np.array([tv[0], 0, tv[1]])
    return [g[int(round(t * SPC)) % len(g)] + at + (t - t0) * tv3 for t in np.arange(t0, t1, 1 / SPC)]

def seq(h, n, a, b, fc, nb=None):
    ga, ta = mv(h, n, a); gb, tb = mv(h, nb or n, b)
    s = 0 if fc == 1 else 1  # count the change starts at, in A's loop
    F = loop_world(ga, ta, s - 2, s, -2 * np.array([ta[0], 0, ta[1]]))
    fr, root = body.change(ga, gb, ta, tb, fc, SPC)
    rx, rz = np.asarray(root[0]) if isinstance(root, tuple) else root[:, 0], None
    return F, fr, root

def stitched(h, n, a, b, fc, nb=None):
    ga, ta = mv(h, n, a); gb, tb = mv(h, nb or n, b)
    s = 0 if fc == 1 else 1
    F = loop_world(ga, ta, s - 2, s, np.zeros(3))
    at = F[-1] * 0  # placeholder
    at = np.array([ta[0], 0, ta[1]]) * 2  # A has travelled 2 counts: body at origin + 2 counts
    base = np.zeros(3) + np.array([ta[0], 0, ta[1]]) * 2
    F = [f - np.array([ta[0], 0, ta[1]]) * 0 for f in F]
    fr, root = body.change(ga, gb, ta, tb, fc, SPC)
    root = np.asarray(root)
    rx, rz = (root[0], root[1]) if root.shape[0] == 2 else (root[:, 0], root[:, -1])
    start = np.array([ta[0], 0, ta[1]]) * 2
    C = [fr[i] + start + np.array([rx[i], 0, rz[i]]) for i in range(SPC)]
    end = start + np.array([rx[-1], 0, rz[-1]])
    e = (s + 1) % 2
    B = loop_world(gb, tb, e, e + 2 + 1 / SPC, end)
    return np.array(F + C + B)

if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("out"); ap.add_argument("--sizes", nargs="*", type=int, default=[8])
    ap.add_argument("--heights", nargs="*", type=float, default=[1.0]); ap.add_argument("--pairs", nargs="*")
    A = ap.parse_args()
    G = ["F", "B"] + [f"{s}{d:03d}" for s in "LR" for d in (45, 90, 135)]
    pairs = [tuple(p.split(":")) for p in A.pairs] if A.pairs else [(a, b) for a in G for b in G if a != b]
    with open(A.out, "w") as fo:
        for h in A.heights:
            for n in A.sizes:
                base = {}
                for m in G:
                    g, tv = mv(h, n, m)
                    base[m] = metrics(np.array(loop_world(g, tv, 0, 4 + 1 / SPC, np.zeros(3))), 0, 4 * SPC)
                for a, b in pairs:
                    for fc in (1, 2):
                        try:
                            F = stitched(h, n, a, b, fc)
                            m = metrics(F, 2 * SPC - 3, 3 * SPC + 3)
                        except Exception as e:
                            m = {"error": repr(e)}
                        rec = {"h": h, "n": n, "a": a, "b": b, "fc": fc, **m,
                               "b_knee172": max(base[a]["knee172"], base[b]["knee172"]) / 4,
                               "b_jump": max(base[a]["jump"], base[b]["jump"]), "b_feet": min(base[a]["feet_min"], base[b]["feet_min"]),
                               "b_knees": min(base[a]["knees_min"], base[b]["knees_min"]), "b_air": max(base[a]["air"], base[b]["air"]) / 4}
                        fo.write(json.dumps(rec) + "\n"); fo.flush()
