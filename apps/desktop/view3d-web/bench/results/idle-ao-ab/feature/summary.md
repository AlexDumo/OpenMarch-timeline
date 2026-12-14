# 3D View bench: feature 3d_idle-ao-3ca42743

<!-- cspell:ignore Renderbuffer readPixels -->

- Tree: `3d/idle-ao` at `3ca42743f4`
- Machine: Apple M1 Pro, 14-core GPU, macOS 26.6.2, on AC power
- Browser: Chromium 156.0.8078.4; WebGL: ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)
- Load average at start: 9.44, 6.55, 7.58 (10 CPUs)
- Show: 300 performers (demo repeated), paused 50% through page 8's move (39.23 s)
- Method: 3 rounds (a fresh page per venue, quality and pixel ratio each round); per camera 1500 ms of warm-up frames, then 5 batches of each timing (back to back: 60 frames and one 1-pixel `readPixels`; synced: 30 frames with a read after each), the timings alternating; frames are drawn with React Three Fiber's `advance`, as the window draws them; a round's value is its batches' median.
- Started 2026-11-30T00:56:24.214Z, took 5093 s

**Warnings**

- load average 9.4 on 10 CPUs at start: other work may skew the numbers
- hs-night--high--dpr2--field still: rounds spread 10.28% (> 10%)
- hs-night--high--dpr2--field playing: rounds spread 11.35% (> 10%)
- hs-night--high--dpr2--field stillSynced: rounds spread 11.65% (> 10%)
- hs-night--high--dpr2--wide still: rounds spread 13.3% (> 10%)
- hs-night--high--dpr2--wide playing: rounds spread 22.38% (> 10%)
- hs-night--medium--dpr1--pressBox still: rounds spread 33.09% (> 10%)
- hs-night--medium--dpr1--pressBox stillSynced: rounds spread 16.73% (> 10%)
- hs-night--medium--dpr1--pressBox playingSynced: rounds spread 40.18% (> 10%)
- hs-night--medium--dpr1--field still: rounds spread 28.25% (> 10%)
- hs-night--medium--dpr1--field playing: rounds spread 17.58% (> 10%)
- hs-night--medium--dpr1--field playingSynced: rounds spread 25.95% (> 10%)
- hs-night--medium--dpr2--field playing: rounds spread 11.88% (> 10%)
- hs-night--medium--dpr2--field stillSynced: rounds spread 24% (> 10%)
- hs-night--medium--dpr2--field playingSynced: rounds spread 10.56% (> 10%)
- hs-night--medium--dpr2--wide playingSynced: rounds spread 10.05% (> 10%)
- hs-night--low--dpr1--pressBox still: rounds spread 13.14% (> 10%)
- hs-night--low--dpr1--pressBox stillSynced: rounds spread 10.46% (> 10%)
- hs-night--low--dpr1--field still: rounds spread 13.69% (> 10%)
- hs-night--low--dpr1--field stillSynced: rounds spread 17.06% (> 10%)
- hs-night--low--dpr1--wide stillSynced: rounds spread 14.39% (> 10%)
- hs-night--low--dpr2--field still: rounds spread 13.79% (> 10%)
- hs-night--low--dpr2--field stillSynced: rounds spread 11.79% (> 10%)
- hs-night--low--dpr2--wide still: rounds spread 10.91% (> 10%)
- college-day--high--dpr1--pressBox playing: rounds spread 17.2% (> 10%)
- college-day--high--dpr1--pressBox playingSynced: rounds spread 19.76% (> 10%)
- college-day--high--dpr1--field playing: rounds spread 10.94% (> 10%)
- college-day--high--dpr1--wide playing: rounds spread 11.98% (> 10%)
- college-day--high--dpr2--pressBox still: rounds spread 11.53% (> 10%)
- college-day--high--dpr2--pressBox playing: rounds spread 10.61% (> 10%)
- college-day--high--dpr2--wide playing: rounds spread 13.83% (> 10%)
- college-day--medium--dpr1--pressBox still: rounds spread 17.98% (> 10%)
- college-day--medium--dpr1--pressBox playing: rounds spread 14.57% (> 10%)
- college-day--medium--dpr1--pressBox stillSynced: rounds spread 10.07% (> 10%)
- college-day--medium--dpr1--field still: rounds spread 15.92% (> 10%)
- college-day--medium--dpr1--field playing: rounds spread 11.23% (> 10%)
- college-day--medium--dpr1--field playingSynced: rounds spread 11.12% (> 10%)
- college-day--medium--dpr1--wide still: rounds spread 17.46% (> 10%)
- college-day--medium--dpr1--wide playing: rounds spread 11.92% (> 10%)
- college-day--medium--dpr1--wide stillSynced: rounds spread 11.14% (> 10%)
- college-day--medium--dpr1--wide playingSynced: rounds spread 10.09% (> 10%)
- college-day--medium--dpr2--pressBox playing: rounds spread 23.89% (> 10%)
- college-day--medium--dpr2--pressBox stillSynced: rounds spread 13.98% (> 10%)
- college-day--medium--dpr2--pressBox playingSynced: rounds spread 14.08% (> 10%)
- college-day--medium--dpr2--field still: rounds spread 15.64% (> 10%)
- college-day--medium--dpr2--field playing: rounds spread 16.05% (> 10%)
- college-day--medium--dpr2--field stillSynced: rounds spread 14.5% (> 10%)
- college-day--medium--dpr2--field playingSynced: rounds spread 17.93% (> 10%)
- college-day--medium--dpr2--wide playing: rounds spread 23.64% (> 10%)
- college-day--medium--dpr2--wide stillSynced: rounds spread 16.74% (> 10%)
- college-day--medium--dpr2--wide playingSynced: rounds spread 12.09% (> 10%)
- college-day--low--dpr1--pressBox still: rounds spread 15.84% (> 10%)
- college-day--low--dpr1--pressBox stillSynced: rounds spread 17.4% (> 10%)
- college-day--low--dpr1--field still: rounds spread 17.97% (> 10%)
- college-day--low--dpr1--field stillSynced: rounds spread 15.37% (> 10%)
- college-day--low--dpr1--wide still: rounds spread 19.54% (> 10%)
- college-day--low--dpr1--wide stillSynced: rounds spread 15.91% (> 10%)
- college-day--low--dpr2--pressBox stillSynced: rounds spread 13.47% (> 10%)
- college-day--low--dpr2--field still: rounds spread 15.67% (> 10%)
- college-day--low--dpr2--field stillSynced: rounds spread 12.61% (> 10%)
- college-day--low--dpr2--wide stillSynced: rounds spread 12.11% (> 10%)
- pro-dome--high--dpr1--pressBox still: rounds spread 14.19% (> 10%)
- pro-dome--high--dpr1--pressBox stillSynced: rounds spread 13.33% (> 10%)
- pro-dome--high--dpr1--pressBox playingSynced: rounds spread 12.25% (> 10%)
- pro-dome--high--dpr1--field stillSynced: rounds spread 13.87% (> 10%)
- pro-dome--high--dpr1--field playingSynced: rounds spread 12.79% (> 10%)
- pro-dome--high--dpr1--wide still: rounds spread 14.82% (> 10%)
- pro-dome--high--dpr1--wide playing: rounds spread 11.57% (> 10%)
- pro-dome--high--dpr1--wide stillSynced: rounds spread 13.69% (> 10%)
- pro-dome--high--dpr1--wide playingSynced: rounds spread 13.78% (> 10%)
- pro-dome--high--dpr2--pressBox playingSynced: rounds spread 10.55% (> 10%)
- pro-dome--medium--dpr1--field still: rounds spread 11.24% (> 10%)
- pro-dome--medium--dpr1--field stillSynced: rounds spread 13.79% (> 10%)
- pro-dome--medium--dpr1--field playingSynced: rounds spread 11.04% (> 10%)
- pro-dome--medium--dpr1--wide still: rounds spread 16.72% (> 10%)
- pro-dome--medium--dpr1--wide playing: rounds spread 16.54% (> 10%)
- pro-dome--medium--dpr1--wide stillSynced: rounds spread 18.07% (> 10%)
- pro-dome--medium--dpr1--wide playingSynced: rounds spread 10.42% (> 10%)
- pro-dome--medium--dpr2--pressBox still: rounds spread 15.59% (> 10%)
- pro-dome--medium--dpr2--pressBox playing: rounds spread 15.14% (> 10%)
- pro-dome--medium--dpr2--pressBox stillSynced: rounds spread 12.15% (> 10%)
- pro-dome--medium--dpr2--pressBox playingSynced: rounds spread 12.01% (> 10%)
- pro-dome--medium--dpr2--field still: rounds spread 15.53% (> 10%)
- pro-dome--medium--dpr2--field playing: rounds spread 13.5% (> 10%)
- pro-dome--medium--dpr2--field stillSynced: rounds spread 13.96% (> 10%)
- pro-dome--medium--dpr2--field playingSynced: rounds spread 14.95% (> 10%)
- pro-dome--medium--dpr2--wide still: rounds spread 17.22% (> 10%)
- pro-dome--medium--dpr2--wide playing: rounds spread 17.65% (> 10%)
- pro-dome--medium--dpr2--wide stillSynced: rounds spread 14.57% (> 10%)
- pro-dome--medium--dpr2--wide playingSynced: rounds spread 16% (> 10%)
- pro-dome--low--dpr1--pressBox still: rounds spread 16.62% (> 10%)
- pro-dome--low--dpr1--field stillSynced: rounds spread 11.34% (> 10%)
- pro-dome--low--dpr1--wide still: rounds spread 20.09% (> 10%)
- pro-dome--low--dpr1--wide stillSynced: rounds spread 17.16% (> 10%)
- pro-dome--low--dpr2--pressBox stillSynced: rounds spread 10.48% (> 10%)
- pro-dome--low--dpr2--field stillSynced: rounds spread 19.62% (> 10%)
- pro-dome--low--dpr2--wide still: rounds spread 12.97% (> 10%)
- pro-dome--low--dpr2--wide stillSynced: rounds spread 17.55% (> 10%)

## GPU ms per frame

Median of rounds (min–max), and the spread (max − min over the median).

- **Still**: a frame as the window draws it with the show paused and the camera moving; the shadow map isn't redrawn. **Playing** also redraws the shadow map every frame, as playback does (above low only: low has no shadows).
- **Back to back**: frames drawn back to back, one read at the end: GPU throughput, the spike's method. The GPU may overlap a frame's passes with the next frame's, so a change that adds or removes a pass can look cheaper here than it is. **Synced**: a read after every frame, so frames never overlap, as at the display's rate; it includes the read's round trip (a fixed cost per frame), so compare synced with synced only.
- **Submit**: CPU ms to issue a back-to-back still frame. Far below the wall time means the wall time is GPU time.

| Venue       | Quality | DPR | Camera   | Still, back to back      | Still, synced            | Playing, back to back    | Playing, synced          | Submit | Draws | Triangles |
| ----------- | ------- | --: | -------- | ------------------------ | ------------------------ | ------------------------ | ------------------------ | -----: | ----: | --------: |
| hs-night    | high    |   1 | pressBox | 6.65 (6.42–6.68), 4%     | 9.92 (9.52–10.04), 5%    | 6.61 (6.42–6.66), 4%     | 9.96 (9.50–10.03), 5%    |   0.31 |    83 | 1,123,162 |
| hs-night    | high    |   1 | field    | 7.23 (7.10–7.47), 5%     | 10.90 (10.58–11.35), 7%  | 7.23 (7.11–7.46), 5%     | 10.91 (10.55–11.48), 9%  |   0.29 |    86 | 2,856,686 |
| hs-night    | high    |   1 | wide     | 6.11 (6.10–6.25), 2%     | 9.16 (9.00–9.57), 6%     | 6.13 (6.10–6.20), 2%     | 9.09 (9.01–9.43), 5%     |   0.29 |    84 | 1,123,200 |
| hs-night    | high    |   2 | pressBox | 12.85 (12.77–13.32), 4%  | 16.68 (16.60–16.70), 1%  | 12.80 (12.75–12.90), 1%  | 16.58 (16.57–16.62), 0%  |   0.30 |    83 | 1,123,162 |
| hs-night    | high    |   2 | field    | 13.66 (13.39–14.80), 10% | 17.56 (16.74–18.78), 12% | 13.63 (13.38–14.93), 11% | 17.63 (16.89–18.40), 9%  |   0.30 |    86 | 2,856,686 |
| hs-night    | high    |   2 | wide     | 12.71 (12.58–14.27), 13% | 16.66 (16.60–17.83), 7%  | 12.73 (12.57–15.42), 22% | 16.64 (16.57–17.01), 3%  |   0.32 |    84 | 1,123,200 |
| hs-night    | medium  |   1 | pressBox | 7.06 (6.86–9.19), 33%    | 8.09 (7.99–9.35), 17%    | 7.08 (6.96–7.54), 8%     | 8.21 (8.01–11.31), 40%   |   0.27 |    73 | 1,123,152 |
| hs-night    | medium  |   1 | field    | 8.60 (8.51–10.94), 28%   | 9.14 (9.11–9.33), 2%     | 8.56 (8.42–9.93), 18%    | 9.13 (8.90–11.27), 26%   |   0.25 |    76 | 2,856,676 |
| hs-night    | medium  |   1 | wide     | 5.97 (5.84–6.35), 9%     | 7.94 (7.69–8.01), 4%     | 5.97 (5.89–6.41), 9%     | 7.62 (7.45–7.74), 4%     |   0.27 |    74 | 1,123,190 |
| hs-night    | medium  |   2 | pressBox | 10.40 (10.31–11.11), 8%  | 12.19 (12.03–12.73), 6%  | 10.93 (10.35–11.23), 8%  | 12.05 (11.74–12.71), 8%  |   0.27 |    73 | 1,123,152 |
| hs-night    | medium  |   2 | field    | 11.97 (11.97–12.50), 4%  | 13.54 (13.28–16.53), 24% | 12.00 (11.88–13.30), 12% | 13.10 (12.88–14.26), 11% |   0.26 |    76 | 2,856,676 |
| hs-night    | medium  |   2 | wide     | 10.22 (9.71–10.68), 9%   | 12.32 (11.92–13.11), 10% | 10.48 (9.82–10.50), 6%   | 12.04 (11.47–12.68), 10% |   0.28 |    74 | 1,123,190 |
| hs-night    | low     |   1 | pressBox | 3.69 (3.61–4.10), 13%    | 5.42 (5.28–5.85), 10%    | –                        | –                        |   0.15 |    46 |   725,338 |
| hs-night    | low     |   1 | field    | 3.70 (3.53–4.04), 14%    | 5.08 (4.99–5.86), 17%    | –                        | –                        |   0.13 |    42 |   725,280 |
| hs-night    | low     |   1 | wide     | 3.70 (3.56–3.85), 8%     | 5.80 (5.14–5.98), 14%    | –                        | –                        |   0.14 |    46 |   725,374 |
| hs-night    | low     |   2 | pressBox | 3.68 (3.67–3.94), 7%     | 5.53 (5.52–5.62), 2%     | –                        | –                        |   0.15 |    46 |   725,338 |
| hs-night    | low     |   2 | field    | 3.42 (3.22–3.69), 14%    | 5.60 (4.99–5.65), 12%    | –                        | –                        |   0.13 |    42 |   725,280 |
| hs-night    | low     |   2 | wide     | 3.67 (3.55–3.95), 11%    | 5.47 (5.26–5.60), 6%     | –                        | –                        |   0.14 |    46 |   725,374 |
| college-day | high    |   1 | pressBox | 6.96 (6.69–7.36), 10%    | 7.96 (7.75–8.34), 7%     | 5.70 (5.49–6.47), 17%    | 8.47 (8.41–10.08), 20%   |   0.21 |    64 | 1,301,439 |
| college-day | high    |   1 | field    | 9.22 (8.53–9.24), 8%     | 8.94 (8.84–9.47), 7%     | 6.77 (6.75–7.49), 11%    | 9.86 (9.59–10.35), 8%    |   0.21 |    69 | 3,035,007 |
| college-day | high    |   1 | wide     | 6.81 (6.74–6.86), 2%     | 7.54 (7.49–8.09), 8%     | 5.30 (5.29–5.93), 12%    | 8.30 (8.30–8.94), 8%     |   0.22 |    64 | 1,301,439 |
| college-day | high    |   2 | pressBox | 14.60 (13.85–15.54), 12% | 14.91 (14.75–16.06), 9%  | 10.77 (10.70–11.85), 11% | 15.82 (15.74–16.94), 8%  |   0.22 |    64 | 1,301,439 |
| college-day | high    |   2 | field    | 17.43 (16.43–17.59), 7%  | 15.82 (15.55–16.55), 6%  | 10.91 (10.87–11.88), 9%  | 16.59 (16.59–16.73), 1%  |   0.22 |    69 | 3,035,007 |
| college-day | high    |   2 | wide     | 15.34 (14.87–15.99), 7%  | 14.86 (14.12–15.43), 9%  | 11.64 (10.59–12.20), 14% | 15.98 (15.03–16.61), 10% |   0.23 |    64 | 1,301,439 |
| college-day | medium  |   1 | pressBox | 6.69 (5.63–6.83), 18%    | 7.42 (7.24–7.99), 10%    | 5.29 (5.14–5.91), 15%    | 8.23 (7.89–8.61), 9%     |   0.22 |    63 | 1,301,438 |
| college-day | medium  |   1 | field    | 7.93 (7.85–9.11), 16%    | 8.71 (8.42–9.25), 10%    | 6.54 (6.52–7.26), 11%    | 9.42 (9.04–10.09), 11%   |   0.20 |    68 | 3,035,006 |
| college-day | medium  |   1 | wide     | 6.76 (5.71–6.89), 17%    | 7.87 (7.22–8.10), 11%    | 5.14 (5.11–5.72), 12%    | 8.06 (7.91–8.72), 10%    |   0.22 |    63 | 1,301,438 |
| college-day | medium  |   2 | pressBox | 9.96 (9.41–10.26), 9%    | 10.37 (9.94–11.39), 14%  | 6.99 (6.80–8.47), 24%    | 11.29 (10.54–12.13), 14% |   0.22 |    63 | 1,301,438 |
| college-day | medium  |   2 | field    | 12.35 (12.16–14.09), 16% | 11.21 (10.94–12.56), 15% | 9.33 (8.24–9.74), 16%    | 13.28 (11.64–14.02), 18% |   0.20 |    68 | 3,035,006 |
| college-day | medium  |   2 | wide     | 9.77 (9.50–10.16), 7%    | 9.66 (9.51–11.13), 17%   | 6.74 (6.72–8.32), 24%    | 10.39 (10.32–11.58), 12% |   0.20 |    63 | 1,301,438 |
| college-day | low     |   1 | pressBox | 2.80 (2.42–2.87), 16%    | 4.29 (4.25–5.00), 17%    | –                        | –                        |   0.12 |    45 |   798,028 |
| college-day | low     |   1 | field    | 2.59 (2.28–2.75), 18%    | 4.23 (4.04–4.69), 15%    | –                        | –                        |   0.12 |    43 |   798,014 |
| college-day | low     |   1 | wide     | 2.72 (2.43–2.96), 20%    | 4.40 (4.13–4.83), 16%    | –                        | –                        |   0.12 |    45 |   798,028 |
| college-day | low     |   2 | pressBox | 2.80 (2.71–2.87), 6%     | 4.40 (4.27–4.86), 13%    | –                        | –                        |   0.13 |    45 |   798,028 |
| college-day | low     |   2 | field    | 2.60 (2.30–2.70), 16%    | 4.20 (3.97–4.50), 13%    | –                        | –                        |   0.12 |    43 |   798,014 |
| college-day | low     |   2 | wide     | 2.94 (2.82–2.97), 5%     | 4.35 (4.27–4.80), 12%    | –                        | –                        |   0.13 |    45 |   798,028 |
| pro-dome    | high    |   1 | pressBox | 10.01 (8.96–10.38), 14%  | 11.13 (11.13–12.62), 13% | 9.97 (9.36–10.28), 9%    | 11.10 (10.90–12.26), 12% |   0.27 |    72 | 1,412,829 |
| pro-dome    | high    |   1 | field    | 11.67 (10.90–11.72), 7%  | 12.02 (11.99–13.66), 14% | 11.73 (11.01–11.78), 7%  | 11.99 (11.81–13.35), 13% |   0.27 |    79 | 3,146,369 |
| pro-dome    | high    |   1 | wide     | 9.60 (8.41–9.84), 15%    | 10.49 (10.24–11.68), 14% | 9.70 (8.62–9.74), 12%    | 10.28 (10.24–11.66), 14% |   0.32 |    74 | 1,412,843 |
| pro-dome    | high    |   2 | pressBox | 21.89 (21.76–22.15), 2%  | 22.49 (21.92–24.05), 9%  | 21.95 (20.80–22.19), 6%  | 22.38 (21.81–24.17), 11% |   0.29 |    72 | 1,412,829 |
| pro-dome    | high    |   2 | field    | 24.67 (23.58–24.92), 5%  | 23.52 (22.72–24.96), 10% | 24.68 (23.92–24.81), 4%  | 23.44 (22.76–24.93), 9%  |   0.26 |    79 | 3,146,369 |
| pro-dome    | high    |   2 | wide     | 20.91 (20.48–21.61), 5%  | 21.71 (21.68–23.05), 6%  | 20.63 (20.60–21.60), 5%  | 21.84 (21.84–23.11), 6%  |   0.29 |    74 | 1,412,843 |
| pro-dome    | medium  |   1 | pressBox | 8.96 (8.52–9.39), 10%    | 11.05 (10.40–11.16), 7%  | 9.35 (9.06–9.97), 10%    | 10.61 (10.53–10.91), 4%  |   0.25 |    71 | 1,412,828 |
| pro-dome    | medium  |   1 | field    | 11.37 (10.53–11.81), 11% | 11.96 (11.50–13.15), 14% | 11.39 (10.68–11.43), 7%  | 11.65 (11.27–12.55), 11% |   0.23 |    78 | 3,146,368 |
| pro-dome    | medium  |   1 | wide     | 9.45 (8.58–10.16), 17%   | 10.40 (9.83–11.71), 18%  | 9.34 (8.23–9.78), 17%    | 10.14 (9.69–10.75), 10%  |   0.28 |    73 | 1,412,842 |
| pro-dome    | medium  |   2 | pressBox | 14.89 (12.73–15.06), 16% | 15.16 (13.79–15.63), 12% | 14.73 (12.78–15.01), 15% | 15.38 (13.77–15.62), 12% |   0.26 |    71 | 1,412,828 |
| pro-dome    | medium  |   2 | field    | 16.26 (14.64–17.17), 16% | 16.61 (14.33–16.65), 14% | 15.80 (14.63–16.76), 14% | 16.54 (14.18–16.66), 15% |   0.24 |    78 | 3,146,368 |
| pro-dome    | medium  |   2 | wide     | 12.56 (12.19–14.35), 17% | 14.44 (12.81–14.92), 15% | 12.94 (12.23–14.51), 18% | 14.17 (12.63–14.90), 16% |   0.25 |    73 | 1,412,842 |
| pro-dome    | low     |   1 | pressBox | 5.31 (4.90–5.79), 17%    | 6.79 (6.50–6.80), 4%     | –                        | –                        |   0.14 |    41 |   899,128 |
| pro-dome    | low     |   1 | field    | 4.60 (4.50–4.63), 3%     | 6.49 (6.07–6.80), 11%    | –                        | –                        |   0.14 |    43 |   899,142 |
| pro-dome    | low     |   1 | wide     | 5.04 (4.93–5.95), 20%    | 6.68 (5.94–7.09), 17%    | –                        | –                        |   0.14 |    43 |   899,142 |
| pro-dome    | low     |   2 | pressBox | 4.97 (4.87–5.02), 3%     | 6.83 (6.26–6.97), 10%    | –                        | –                        |   0.13 |    41 |   899,128 |
| pro-dome    | low     |   2 | field    | 4.59 (4.45–4.83), 8%     | 6.51 (5.50–6.78), 20%    | –                        | –                        |   0.14 |    43 |   899,142 |
| pro-dome    | low     |   2 | wide     | 5.32 (4.94–5.63), 13%    | 7.03 (5.99–7.23), 18%    | –                        | –                        |   0.13 |    43 |   899,142 |

## Tiers side by side

Synced ms per frame, median of rounds: still / playing (playing redraws the shadow map; low has none). Δ is against medium.

| Venue       | DPR | Camera   |      low |        medium |          high | Δ low − medium, still | Δ high − medium, still |
| ----------- | --: | -------- | -------: | ------------: | ------------: | --------------------: | ---------------------: |
| hs-night    |   1 | pressBox | 5.42 / – |   8.09 / 8.21 |   9.92 / 9.96 |                 -2.67 |                  +1.83 |
| hs-night    |   1 | field    | 5.08 / – |   9.14 / 9.13 | 10.90 / 10.91 |                 -4.06 |                  +1.76 |
| hs-night    |   1 | wide     | 5.80 / – |   7.94 / 7.62 |   9.16 / 9.09 |                 -2.14 |                  +1.22 |
| hs-night    |   2 | pressBox | 5.53 / – | 12.19 / 12.05 | 16.68 / 16.58 |                 -6.66 |                  +4.49 |
| hs-night    |   2 | field    | 5.60 / – | 13.54 / 13.10 | 17.56 / 17.63 |                 -7.94 |                  +4.02 |
| hs-night    |   2 | wide     | 5.47 / – | 12.32 / 12.04 | 16.66 / 16.64 |                 -6.85 |                  +4.34 |
| college-day |   1 | pressBox | 4.29 / – |   7.42 / 8.23 |   7.96 / 8.47 |                 -3.13 |                  +0.54 |
| college-day |   1 | field    | 4.23 / – |   8.71 / 9.42 |   8.94 / 9.86 |                 -4.48 |                  +0.23 |
| college-day |   1 | wide     | 4.40 / – |   7.87 / 8.06 |   7.54 / 8.30 |                 -3.47 |                  -0.33 |
| college-day |   2 | pressBox | 4.40 / – | 10.37 / 11.29 | 14.91 / 15.82 |                 -5.97 |                  +4.54 |
| college-day |   2 | field    | 4.20 / – | 11.21 / 13.28 | 15.82 / 16.59 |                 -7.01 |                  +4.61 |
| college-day |   2 | wide     | 4.35 / – |  9.66 / 10.39 | 14.86 / 15.98 |                 -5.31 |                  +5.20 |
| pro-dome    |   1 | pressBox | 6.79 / – | 11.05 / 10.61 | 11.13 / 11.10 |                 -4.26 |                  +0.08 |
| pro-dome    |   1 | field    | 6.49 / – | 11.96 / 11.65 | 12.02 / 11.99 |                 -5.47 |                  +0.06 |
| pro-dome    |   1 | wide     | 6.68 / – | 10.40 / 10.14 | 10.49 / 10.28 |                 -3.72 |                  +0.09 |
| pro-dome    |   2 | pressBox | 6.83 / – | 15.16 / 15.38 | 22.49 / 22.38 |                 -8.33 |                  +7.33 |
| pro-dome    |   2 | field    | 6.51 / – | 16.61 / 16.54 | 23.52 / 23.44 |                -10.10 |                  +6.91 |
| pro-dome    |   2 | wide     | 7.03 / – | 14.44 / 14.17 | 21.71 / 21.84 |                 -7.41 |                  +7.27 |

## Scene and memory

Per venue, quality and pixel ratio, from the press box camera's frame. Memory is counted from the WebGL calls that allocate it, so it is an estimate (drivers pad and keep mip chains their own way); canvas is the default framebuffer's estimate.

| Venue       | Quality | DPR | Geometries | Textures | Programs | Texture MB | Renderbuffer MB | Buffer MB | Canvas MB | Draws with shadow pass |
| ----------- | ------- | --: | ---------: | -------: | -------: | ---------: | --------------: | --------: | --------: | ---------------------: |
| hs-night    | high    |   1 |        102 |       47 |      131 |      316.7 |            97.8 |      21.8 |      71.1 |                     83 |
| hs-night    | high    |   2 |        102 |       47 |      131 |      399.8 |               3 |      21.8 |     284.6 |                     83 |
| hs-night    | medium  |   1 |        100 |       34 |      125 |      278.6 |               3 |      21.8 |      71.1 |                     73 |
| hs-night    | medium  |   2 |        100 |       34 |      125 |      278.6 |               3 |      21.8 |     160.1 |                     73 |
| hs-night    | low     |   1 |         52 |       28 |       64 |      206.7 |               3 |       5.4 |      71.1 |                     46 |
| hs-night    | low     |   2 |         52 |       28 |       64 |      206.7 |               3 |       5.4 |      71.1 |                     46 |
| college-day | high    |   1 |         94 |       33 |      102 |      346.7 |               3 |        27 |      71.1 |                     88 |
| college-day | high    |   2 |         94 |       33 |      102 |        406 |               3 |        27 |     284.6 |                     88 |
| college-day | medium  |   1 |         92 |       29 |      100 |      279.8 |               3 |        27 |      71.1 |                     87 |
| college-day | medium  |   2 |         92 |       29 |      100 |      279.8 |               3 |        27 |     160.1 |                     87 |
| college-day | low     |   1 |         51 |       26 |       43 |      221.1 |               3 |       8.9 |      71.1 |                     45 |
| college-day | low     |   2 |         51 |       26 |       43 |      221.1 |               3 |       8.9 |      71.1 |                     45 |
| pro-dome    | high    |   1 |         92 |       32 |       90 |        275 |               3 |      29.6 |      71.1 |                     72 |
| pro-dome    | high    |   2 |         92 |       32 |       90 |      334.3 |               3 |      29.6 |     284.6 |                     72 |
| pro-dome    | medium  |   1 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |      71.1 |                     71 |
| pro-dome    | medium  |   2 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |     160.1 |                     71 |
| pro-dome    | low     |   1 |         44 |       22 |       67 |      198.9 |               3 |      12.1 |      71.1 |                     41 |
| pro-dome    | low     |   2 |         44 |       22 |       67 |      198.9 |               3 |      12.1 |      71.1 |                     41 |

## Load and idle

Ready is ms from navigation to the first frame with the venue and the performers in it; first frame is that render call's CPU time (shader compiles block inside it); compile frames is the CPU time of every frame that added shader programs, until the scene settled. Idle draws: render calls in 3 s with the show paused and the camera still, per round. Each must be 0 (frame on demand).

| Venue, quality, DPR       | Ready ms                  | First frame ms         | Compile frames ms      | Programs | Idle draws |
| ------------------------- | ------------------------- | ---------------------- | ---------------------- | -------: | ---------- |
| hs-night--high--dpr1      | 2127.70 (2116.20–2138.70) | 147.90 (145.50–149.70) | 160.00 (159.80–162.00) |      131 | 0, 0, 0    |
| hs-night--high--dpr2      | 2308.40 (2132.90–2431.00) | 150.60 (147.10–159.30) | 164.40 (159.90–174.90) |      131 | 0, 0, 0    |
| hs-night--medium--dpr1    | 2195.00 (2142.90–2198.50) | 150.10 (149.40–157.50) | 163.60 (162.80–171.90) |      125 | 0, 0, 0    |
| hs-night--medium--dpr2    | 2174.60 (2168.30–2190.10) | 149.50 (146.50–158.80) | 163.30 (159.50–172.00) |      125 | 0, 0, 0    |
| hs-night--low--dpr1       | 1394.40 (1381.40–1546.60) | 142.30 (140.40–154.90) | 150.00 (147.40–163.00) |       64 | 0, 0, 0    |
| hs-night--low--dpr2       | 1357.00 (1329.00–1398.40) | 140.60 (138.20–153.10) | 147.80 (144.90–160.50) |       64 | 0, 0, 0    |
| college-day--high--dpr1   | 1737.20 (1730.00–1744.60) | 151.90 (147.70–152.40) | 172.60 (168.00–176.80) |      102 | 0, 0, 0    |
| college-day--high--dpr2   | 1778.50 (1727.10–1930.40) | 154.00 (151.20–164.80) | 174.60 (171.50–186.90) |      102 | 0, 0, 0    |
| college-day--medium--dpr1 | 1798.00 (1738.80–2036.60) | 159.90 (154.10–163.80) | 174.90 (167.50–177.50) |      100 | 0, 0, 0    |
| college-day--medium--dpr2 | 1979.60 (1823.00–2002.30) | 162.90 (152.70–166.50) | 178.40 (165.60–183.70) |      100 | 0, 0, 0    |
| college-day--low--dpr1    | 1284.30 (1263.90–1446.90) | 140.30 (138.60–158.30) | 147.80 (145.30–167.00) |       43 | 0, 0, 0    |
| college-day--low--dpr2    | 1416.20 (1239.30–1434.50) | 140.90 (138.20–148.20) | 147.70 (145.00–155.70) |       43 | 0, 0, 0    |
| pro-dome--high--dpr1      | 1946.20 (1726.70–1950.40) | 158.00 (152.10–160.60) | 186.20 (180.90–203.70) |       90 | 0, 0, 0    |
| pro-dome--high--dpr2      | 1961.40 (1913.70–1975.90) | 153.10 (151.80–155.00) | 241.30 (238.10–250.00) |       90 | 0, 0, 0    |
| pro-dome--medium--dpr1    | 1883.70 (1802.40–1947.60) | 156.60 (149.30–158.10) | 174.50 (170.90–182.30) |       88 | 0, 0, 0    |
| pro-dome--medium--dpr2    | 1895.70 (1698.40–1940.60) | 155.00 (151.80–157.20) | 179.20 (164.90–183.30) |       88 | 0, 0, 0    |
| pro-dome--low--dpr1       | 1232.90 (1208.30–1335.30) | 153.60 (145.00–153.90) | 160.50 (151.60–160.70) |       67 | 0, 0, 0    |
| pro-dome--low--dpr2       | 1289.50 (1182.00–1369.80) | 151.20 (144.40–158.30) | 160.90 (157.50–165.60) |       67 | 0, 0, 0    |
