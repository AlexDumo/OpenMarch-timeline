#!/usr/bin/env python3
"""Direction-change test show: one segment per catalog row (W1-W12, D1-D13), winds and drums side by side.

Usage: make_show.py <_blank.dots> <out.dots> [segments.json]

Four lanes at 12, 8, 6 and 4 to 5, each a trumpet and a snare 4 steps apart, on side 1 so slides keep one
sense toward the 50. Every segment returns to its start, so the camera can stay put. Writes segments.json
(show count each segment starts at and its rows) next to the show for cutting the recordings.
Follows e2e/browser/seed.mts: page 0's positions are homes, each later page one timeline with one transition.
"""
import json, math, shutil, sqlite3, sys
from pathlib import Path

blank, out = sys.argv[1:3]
shutil.copyfile(blank, out)
db = sqlite3.connect(out)

CX, FRONT = 900.0, 959.9625
PX = 11.25  # field px per 8-to-5 step


def field(x_steps, back_steps):
    return CX + x_steps * PX, FRONT - back_steps * PX


LANES = [(12, -14), (8, -38), (6, -62)]  # (n to 5, lane x in steps; 4 to 5 below)
LANES.append((4, -86 + 8))
BACK = 32  # home, steps behind the front sideline
line = []  # (section, prefix, order, x, back, lane size)
for i, (n, x) in enumerate(LANES):
    line.append(("Trumpet", "T", i + 1, x, BACK, n))
    line.append(("Snare", "S", i + 1, x + 4, BACK, n))


def mv(deg, counts, mult=1.0):
    """A move: travel `deg` from straight forward (+ toward the performer's left, side 2), `counts`, at
    `mult` times the lane's step size."""
    return ("mv", deg, counts, mult)


R = lambda c=2: ("rest", c)  # noqa: E731
MT = lambda c=4: ("mt", c)  # noqa: E731  a hold the feet mark time on
FACE = lambda deg, at: ("face", deg, at)  # noqa: E731  a Facing cue `at` counts into the next move

SEGMENTS = [
    ("W1 D6", "forward ↔ forward-left diagonal (45°)", [mv(0, 4), mv(45, 4), R(), mv(-135, 4), mv(180, 4), R()]),
    ("W2 D6", "forward ↔ slide / crab (90°)", [mv(0, 4), mv(90, 4), R(), mv(-90, 4), mv(180, 4), R()]),
    ("W3 D6 D7", "forward ↔ backward diagonal (135°)", [mv(0, 4), mv(135, 4), R(), mv(-45, 4), mv(180, 4), R()]),
    ("W4 D8", "forward ↔ backward (180°)", [mv(0, 4), mv(180, 4), R(), mv(180, 4), mv(0, 4), R()]),
    ("W4 D1 D2", "slide / crab left ↔ right (180°)", [mv(90, 4), mv(-90, 4), R(), mv(-90, 4), mv(90, 4), R()]),
    ("W5", "off-grid angles: 30° and 120°",
     [mv(0, 4), mv(30, 4), R(), mv(-150, 4), mv(180, 4), R(), mv(0, 4), mv(120, 4), R(), mv(-60, 4), mv(180, 4), R()]),
    ("D5 W1", "crab angle, same side: left ↔ forward-left (45°)",
     [mv(90, 4), mv(45, 4), R(), mv(-135, 4), mv(-90, 4), R()]),
    ("D4", "forward-left diagonal ↔ forward-right diagonal (90°)",
     [mv(45, 4), mv(-45, 4), R(), mv(135, 4), mv(-135, 4), R()]),
    ("D3", "turning reversal: left ↔ forward-right / back-left ↔ right (135°)",
     [mv(90, 4), mv(-45, 4), R(), mv(135, 4), mv(-90, 4), R()]),
    ("W6 D9", "new direction for 2 counts, then 1 count",
     [mv(0, 4), mv(90, 2), mv(180, 4), mv(-90, 2), R(), mv(0, 4), mv(90, 1), mv(180, 4), mv(-90, 1), R(),
      mv(90, 3), mv(-90, 2), mv(90, 1), mv(-90, 2), R()]),
    ("W7 D10", "step size change, same direction (×4/3)",
     [mv(0, 4), mv(0, 4, 4 / 3), R(), mv(180, 4, 4 / 3), mv(180, 4), R(),
      mv(90, 4), mv(90, 4, 4 / 3), R(), mv(-90, 4, 4 / 3), mv(-90, 4), R()]),
    ("W8 D11", "step size and direction on the same count",
     [mv(0, 4), mv(90, 4, 4 / 3), R(), mv(-90, 4, 4 / 3), mv(180, 4), R()]),
    ("W10 D12", "mark time ↔ marching", [MT(), mv(0, 4), MT(), mv(90, 4), MT(), mv(-90, 4), MT(), mv(180, 4), R()]),
    ("W12 W9", "facing turns, path the same (slide left, facing turns 90° then back)",
     [FACE(90, 4), mv(90, 8), FACE(0, 4), mv(-90, 8), R()]),
]

# flatten into pages: (counts, per-marcher (dx, dback) per count, hold style or None)
pages, seg_index, face_cues = [], [], []
count = 1
for sid, title, items in SEGMENTS:
    seg_index.append({"id": sid, "title": title, "count": count})
    pend_face = []
    net = [0.0, 0.0]
    for it in items:
        if it[0] == "face":
            pend_face.append(it)
            continue
        if it[0] in ("rest", "mt"):
            pages.append((it[1], None, "markTime" if it[0] == "mt" else None))
        else:
            _, deg, c, mult = it
            dx, df = math.sin(math.radians(deg)) * mult, math.cos(math.radians(deg)) * mult
            net[0] += dx * c
            net[1] += df * c
            pages.append((c, (dx, -df), None))
            for f in pend_face:
                face_cues.append((count + f[2], f[1]))
            pend_face = []
        count += it[1] if it[0] != "mv" else it[2]
    assert abs(net[0]) < 1e-9 and abs(net[1]) < 1e-9, (sid, net)

beats = count + 4
db.executemany("insert into beats (id, duration, position) values (?, 0.5, ?)", [(i, i) for i in range(1, beats + 1)])
db.executemany(
    "insert into marchers (id, section, drill_prefix, drill_order, home_x, home_y) values (?,?,?,?,?,?)",
    [(i + 1, s, p, o, *field(x, b)) for i, (s, p, o, x, b, _) in enumerate(line)],
)
pos = [(x, b) for *_, x, b, _ in line]
track = [[p] for p in pos]  # per marcher, position at each count boundary (steps)
holds = []  # per count: hold style or None
start = 1
for pid, (n, vec, style) in enumerate(pages, 1):
    end = start + n
    if vec:
        pos = [(x + vec[0] * n * 8 / size, b + vec[1] * n * 8 / size) for (x, b), (*_, size) in zip(pos, line)]
    db.execute("insert into pages (id, start_beat) values (?, ?)", (pid, start))
    db.execute("insert into timelines (id, start_beat, end_beat) values (?, ?, ?)", (pid, start, end))
    db.execute(
        "insert into timeline_transitions (id, timeline_id, slot_count, start_beat, end_beat) values (?,?,?,?,?)",
        (pid, pid, len(pos), start, end),
    )
    for slot, (x, b) in enumerate(pos):
        fx, fy = field(x, b)
        db.execute(
            "insert into timeline_slot_destinations (transition_id, slot_index, x, y) values (?,?,?,?)", (pid, slot, fx, fy)
        )
        db.execute(
            "insert into timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat) values (?,?,?,?,?)",
            (slot + 1, pid, slot, start, end),
        )
        if style:
            db.execute(
                "insert into timeline_held_marks (marcher_id, start_beat, end_beat, style) values (?,?,?,?)",
                (slot + 1, start, end, style),
            )
    for t, (x, b) in zip(track, pos):
        last = t[-1]
        for i in range(1, n + 1):
            t.append((last[0] + (x - last[0]) * i / n, last[1] + (b - last[1]) * i / n))
    holds += [style] * n
    start = end
for cid, (c, deg) in enumerate(face_cues, 1):
    db.execute(
        "insert into cues (id, type, beat_id, value, settings_json, transition) values (?, 'facing', ?, 'builtin:facing.angle', ?, 1)",
        (cid, c, json.dumps({"degrees": deg})),
    )
    db.executemany("insert into cue_marchers (cue_id, marcher_id) values (?, ?)", [(cid, m + 1) for m in range(len(line))])
db.execute("update utility set last_page_counts = ?", (4,))
db.execute("delete from timeline_change_log")
db.commit()
Path(out).with_suffix(".segments.json").write_text(json.dumps({"lanes": LANES, "segments": seg_index, "beats": beats}, indent=1))
STEP_M = 0.5715
Path(out).with_suffix(".probe.json").write_text(json.dumps({
    "marchers": [{"section": s, "size": n, "xz": [v for x, b in t for v in (x * STEP_M, -b * STEP_M)]}
                 for (s, _, _, _, _, n), t in zip(line, track)],
    "holds": holds, "segments": seg_index}))
print(len(line), "marchers,", len(pages), "pages,", beats, "beats; segments at", [s["count"] for s in seg_index])
