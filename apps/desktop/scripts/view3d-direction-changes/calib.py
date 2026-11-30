"""calib.py <tag> <lane> <show_s_at_30> <show_s_at_300>: video = a * show + b, stored in rec/<tag>-calib.json"""
import json, sys
from pathlib import Path
tag, lane, s1, s2 = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4])
a = 270 / (s2 - s1); b = 30 - a * s1
p = Path("/mnt/ssd/crab-reverse/noleg/rec") / f"{tag}-calib.json"
c = json.loads(p.read_text()) if p.exists() else {}
c[lane] = [round(a, 5), round(b, 3)]; p.write_text(json.dumps(c)); print(c)
