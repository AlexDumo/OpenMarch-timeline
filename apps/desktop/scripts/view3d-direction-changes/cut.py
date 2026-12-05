#!/usr/bin/env python3
"""Cut lane recordings into one 2x2 video per segment. usage: cut.py <tag> [offset_s]
Reads rec/<tag>-<lane>.mp4 for lanes 12to5 8to5 6to5 4to5 and noleg.segments.json; writes clips/<tag>/<seg>.mp4.
Video time of show count c (1-based start) at 0.5x: (c - 1) * 1.0 s + offset."""
import json, subprocess, sys
from pathlib import Path
D = Path("/mnt/ssd/crab-reverse/noleg")
tag = sys.argv[1]
# per lane: video seconds = a * show seconds + b, from the playback overlay read at two times (calib.py)
cal = json.load(open(D / "rec" / f"{tag}-calib.json"))
seg = json.load(open(D / "noleg.segments.json"))
S = seg["segments"]; ends = [s["count"] for s in S[1:]] + [seg["beats"] - 4 + 1]
lanes = ["12to5", "8to5", "6to5", "4to5"]
out = D / "clips" / tag; out.mkdir(parents=True, exist_ok=True)
font = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
for s, e in zip(S, ends):
    ins, filt = [], []
    for i, ln in enumerate(lanes):
        a, b = cal[ln]
        t0 = max(0, a * (s["count"] - 1) * 0.5 + b - 0.6); t1 = a * (e - 1) * 0.5 + b + 0.6
        ins += ["-ss", f"{t0:.2f}", "-t", f"{t1 - t0:.2f}", "-i", str(D / "rec" / f"{tag}-{ln}.mp4")]
        filt.append(f"[{i}:v]crop=900:540:500:250,scale=800:480,drawtext=fontfile={font}:text='{ln.replace('to5',' to 5')}':x=14:y=12:fontsize=30:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8[v{i}]")
    title = f"{s['id']}  {tag.upper()}".replace(":", "")
    filt.append("[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0[g]")
    filt.append(f"[g]drawtext=fontfile={font}:text='{title}':x=(w-tw)/2:y=h-th-14:fontsize=30:fontcolor=yellow:box=1:boxcolor=black@0.6:boxborderw=8[o]")
    name = s["id"].replace(" ", "-")
    cmd = ["ffmpeg", "-loglevel", "error", "-y", *ins, "-filter_complex", ";".join(filt), "-map", "[o]",
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out / f"{tag}-{name}.mp4")]
    subprocess.run(cmd, check=True)
    print(name, f"{t0:.1f}-{t1:.1f}s (4 to 5 lane)")
