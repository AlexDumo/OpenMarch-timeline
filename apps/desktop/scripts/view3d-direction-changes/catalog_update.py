"""Fill the catalog's Before/After slots with share-media links and an after-status per row.
usage: catalog_update.py <after-tag> ; reads clips/<tag>-links.txt files and status.json"""
import json, re, sys
from pathlib import Path
D = Path("/mnt/ssd/crab-reverse/noleg"); C = Path("/mnt/ssd/crab-reverse/catalog/index.html")
after = sys.argv[1]
links = {}
for tag in ("before", after):
    for l in (D / "clips" / f"{tag}-links.txt").read_text().split():
        links[(tag, re.sub(rf"^.*/{tag}-|\.mp4$", "", l))] = l
ROWS = {"W1": ["W1-D6"], "W2": ["W2-D6"], "W3": ["W3-D6-D7"], "W4": ["W4-D8", "W4-D1-D2"], "W5": ["W5"],
        "W6": ["W6-D9"], "W7": ["W7-D10"], "W8": ["W8-D11"], "W9": ["W12-W9"], "W10": ["W10-D12"], "W11": [],
        "W12": ["W12-W9"], "D1": ["W4-D1-D2"], "D2": ["W4-D1-D2"], "D3": ["D3"], "D4": ["D4"], "D5": ["D5-W1"],
        "D6": ["W1-D6", "W2-D6", "W3-D6-D7"], "D7": ["W3-D6-D7"], "D8": ["W4-D8"], "D9": ["W6-D9"], "D10": ["W7-D10"],
        "D11": ["W8-D11"], "D12": ["W10-D12"], "D13": []}
status = json.loads((D / "status.json").read_text())
html = C.read_text()
if ".vid{" not in html:
    html = html.replace("</style>", ".vid{display:inline-block;font-size:.78rem;font-weight:600;padding:2px 8px;margin:0 6px 4px 0;"
                        "border-radius:6px;border:1px solid var(--line);color:var(--fg);text-decoration:none;background:var(--chip)}"
                        ".vid.a{border-color:var(--good);color:var(--good)}.now{display:block;font-size:.8rem;color:var(--muted);"
                        "margin-top:2px;white-space:normal;max-width:30ch}</style>", 1)
for row, segs in ROWS.items():
    cell = re.search(rf'(<tr id="{row}">.*?<td class="ba">)(.*?)(</td></tr>)', html, re.S)
    parts = []
    for s in segs:
        lab = f" {s}" if len(segs) > 1 else ""
        parts.append(f'<a class="vid" href="{links[("before", s)]}">Before{lab}</a>')
        parts.append(f'<a class="vid a" href="{links[(after, s)]}">After{lab}</a>')
    if not segs:
        parts.append('<span class="pend">No clip</span>')
    st = status.get(row)
    if st:
        parts.append(f'<span class="now">{st}</span>')
    html = html[:cell.start(2)] + "".join(parts) + html[cell.end(2):]
C.write_text(html)
print("updated", len(ROWS), "rows")
