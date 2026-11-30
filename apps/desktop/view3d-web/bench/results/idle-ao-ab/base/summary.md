# 3D View bench: base 3d_quality-tiers-a038802e

<!-- cspell:ignore Renderbuffer readPixels -->

- Tree: `3d/quality-tiers` at `a038802eed`
- Machine: Apple M1 Pro, 14-core GPU, macOS 26.6.2, on AC power
- Browser: Chromium 156.0.8078.4; WebGL: ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)
- Load average at start: 9.44, 6.55, 7.58 (10 CPUs)
- Show: 300 performers (demo repeated), paused 50% through page 8's move (39.23 s)
- Method: 3 rounds (a fresh page per venue, quality and pixel ratio each round); per camera 1500 ms of warm-up frames, then 5 batches of each timing (back to back: 60 frames and one 1-pixel `readPixels`; synced: 30 frames with a read after each), the timings alternating; frames are drawn with React Three Fiber's `advance`, as the window draws them; a round's value is its batches' median.
- Started 2026-11-30T00:56:24.214Z, took 5085 s

**Warnings**

- load average 9.4 on 10 CPUs at start: other work may skew the numbers
- hs-night--high--dpr2--field playing: rounds spread 10.67% (> 10%)
- hs-night--high--dpr2--field stillSynced: rounds spread 14.58% (> 10%)
- hs-night--high--dpr2--field playingSynced: rounds spread 28.9% (> 10%)
- hs-night--medium--dpr1--field playing: rounds spread 23.52% (> 10%)
- hs-night--medium--dpr1--field playingSynced: rounds spread 10.89% (> 10%)
- hs-night--medium--dpr2--pressBox stillSynced: rounds spread 15.3% (> 10%)
- hs-night--medium--dpr2--pressBox playingSynced: rounds spread 10.64% (> 10%)
- hs-night--medium--dpr2--field still: rounds spread 22.31% (> 10%)
- hs-night--medium--dpr2--field playing: rounds spread 11.31% (> 10%)
- hs-night--medium--dpr2--field stillSynced: rounds spread 17.75% (> 10%)
- hs-night--medium--dpr2--field playingSynced: rounds spread 15.99% (> 10%)
- hs-night--medium--dpr2--wide still: rounds spread 14.38% (> 10%)
- hs-night--medium--dpr2--wide playingSynced: rounds spread 10.52% (> 10%)
- hs-night--low--dpr1--wide stillSynced: rounds spread 12.46% (> 10%)
- hs-night--low--dpr2--pressBox stillSynced: rounds spread 13.87% (> 10%)
- hs-night--low--dpr2--wide still: rounds spread 17.86% (> 10%)
- hs-night--low--dpr2--wide stillSynced: rounds spread 40.58% (> 10%)
- college-day--high--dpr1--pressBox playing: rounds spread 17.27% (> 10%)
- college-day--high--dpr1--pressBox stillSynced: rounds spread 18.3% (> 10%)
- college-day--high--dpr1--pressBox playingSynced: rounds spread 18.32% (> 10%)
- college-day--high--dpr1--wide playing: rounds spread 12.01% (> 10%)
- college-day--high--dpr2--pressBox playing: rounds spread 11.97% (> 10%)
- college-day--high--dpr2--field playing: rounds spread 18.57% (> 10%)
- college-day--high--dpr2--field stillSynced: rounds spread 17.73% (> 10%)
- college-day--high--dpr2--field playingSynced: rounds spread 16.83% (> 10%)
- college-day--high--dpr2--wide playing: rounds spread 12.76% (> 10%)
- college-day--medium--dpr1--pressBox still: rounds spread 16.28% (> 10%)
- college-day--medium--dpr1--pressBox playing: rounds spread 12.82% (> 10%)
- college-day--medium--dpr1--pressBox stillSynced: rounds spread 10.54% (> 10%)
- college-day--medium--dpr1--field still: rounds spread 11.58% (> 10%)
- college-day--medium--dpr1--field playing: rounds spread 15.29% (> 10%)
- college-day--medium--dpr1--field stillSynced: rounds spread 11.25% (> 10%)
- college-day--medium--dpr1--field playingSynced: rounds spread 11.27% (> 10%)
- college-day--medium--dpr1--wide playing: rounds spread 14.42% (> 10%)
- college-day--medium--dpr1--wide stillSynced: rounds spread 11.78% (> 10%)
- college-day--medium--dpr2--pressBox playing: rounds spread 16.38% (> 10%)
- college-day--medium--dpr2--pressBox stillSynced: rounds spread 10.48% (> 10%)
- college-day--medium--dpr2--field playing: rounds spread 11.77% (> 10%)
- college-day--low--dpr1--pressBox still: rounds spread 13.41% (> 10%)
- college-day--low--dpr1--pressBox stillSynced: rounds spread 14.77% (> 10%)
- college-day--low--dpr1--field stillSynced: rounds spread 15.94% (> 10%)
- college-day--low--dpr1--wide still: rounds spread 13.05% (> 10%)
- college-day--low--dpr1--wide stillSynced: rounds spread 12.14% (> 10%)
- college-day--low--dpr2--pressBox stillSynced: rounds spread 18.9% (> 10%)
- college-day--low--dpr2--field still: rounds spread 11.25% (> 10%)
- college-day--low--dpr2--field stillSynced: rounds spread 17.33% (> 10%)
- college-day--low--dpr2--wide stillSynced: rounds spread 15.86% (> 10%)
- pro-dome--high--dpr1--pressBox stillSynced: rounds spread 12.1% (> 10%)
- pro-dome--high--dpr1--pressBox playingSynced: rounds spread 11.82% (> 10%)
- pro-dome--high--dpr1--field stillSynced: rounds spread 15.88% (> 10%)
- pro-dome--high--dpr1--field playingSynced: rounds spread 13.43% (> 10%)
- pro-dome--high--dpr1--wide stillSynced: rounds spread 15.31% (> 10%)
- pro-dome--high--dpr1--wide playingSynced: rounds spread 12.49% (> 10%)
- pro-dome--high--dpr2--pressBox stillSynced: rounds spread 10.34% (> 10%)
- pro-dome--high--dpr2--pressBox playingSynced: rounds spread 10.77% (> 10%)
- pro-dome--high--dpr2--field stillSynced: rounds spread 10.65% (> 10%)
- pro-dome--high--dpr2--field playingSynced: rounds spread 11.84% (> 10%)
- pro-dome--high--dpr2--wide stillSynced: rounds spread 13.01% (> 10%)
- pro-dome--high--dpr2--wide playingSynced: rounds spread 11.54% (> 10%)
- pro-dome--medium--dpr1--field stillSynced: rounds spread 12.83% (> 10%)
- pro-dome--medium--dpr1--wide stillSynced: rounds spread 12.15% (> 10%)
- pro-dome--medium--dpr1--wide playingSynced: rounds spread 10.22% (> 10%)
- pro-dome--medium--dpr2--field playing: rounds spread 12.56% (> 10%)
- pro-dome--medium--dpr2--wide still: rounds spread 16.07% (> 10%)
- pro-dome--medium--dpr2--wide playing: rounds spread 14.33% (> 10%)
- pro-dome--medium--dpr2--wide stillSynced: rounds spread 10.39% (> 10%)
- pro-dome--low--dpr1--pressBox still: rounds spread 17.29% (> 10%)
- pro-dome--low--dpr1--pressBox stillSynced: rounds spread 16.85% (> 10%)
- pro-dome--low--dpr1--wide still: rounds spread 17.34% (> 10%)
- pro-dome--low--dpr2--pressBox still: rounds spread 17.12% (> 10%)
- pro-dome--low--dpr2--field still: rounds spread 14.58% (> 10%)
- pro-dome--low--dpr2--field stillSynced: rounds spread 11.51% (> 10%)
- pro-dome--low--dpr2--wide still: rounds spread 10.99% (> 10%)
- pro-dome--low--dpr2--wide stillSynced: rounds spread 18.82% (> 10%)

## GPU ms per frame

Median of rounds (min–max), and the spread (max − min over the median).

- **Still**: a frame as the window draws it with the show paused and the camera moving; the shadow map isn't redrawn. **Playing** also redraws the shadow map every frame, as playback does (above low only: low has no shadows).
- **Back to back**: frames drawn back to back, one read at the end: GPU throughput, the spike's method. The GPU may overlap a frame's passes with the next frame's, so a change that adds or removes a pass can look cheaper here than it is. **Synced**: a read after every frame, so frames never overlap, as at the display's rate; it includes the read's round trip (a fixed cost per frame), so compare synced with synced only.
- **Submit**: CPU ms to issue a back-to-back still frame. Far below the wall time means the wall time is GPU time.

| Venue       | Quality | DPR | Camera   | Still, back to back      | Still, synced            | Playing, back to back    | Playing, synced          | Submit | Draws | Triangles |
| ----------- | ------- | --: | -------- | ------------------------ | ------------------------ | ------------------------ | ------------------------ | -----: | ----: | --------: |
| hs-night    | high    |   1 | pressBox | 6.46 (6.41–6.76), 5%     | 9.65 (9.61–10.19), 6%    | 6.45 (6.38–6.72), 5%     | 9.86 (9.61–10.35), 7%    |   0.31 |    83 | 1,123,162 |
| hs-night    | high    |   1 | field    | 7.19 (7.02–7.23), 3%     | 10.90 (10.57–11.07), 5%  | 7.16 (7.02–7.26), 3%     | 10.80 (10.54–10.97), 4%  |   0.28 |    86 | 2,856,686 |
| hs-night    | high    |   1 | wide     | 6.18 (6.12–6.30), 3%     | 9.37 (9.36–9.76), 4%     | 6.19 (6.12–6.28), 3%     | 9.31 (9.29–9.85), 6%     |   0.31 |    84 | 1,123,200 |
| hs-night    | high    |   2 | pressBox | 12.41 (12.32–12.58), 2%  | 16.65 (16.56–16.70), 1%  | 12.50 (12.32–12.62), 2%  | 16.58 (16.56–16.60), 0%  |   0.29 |    83 | 1,123,162 |
| hs-night    | high    |   2 | field    | 13.42 (13.18–13.55), 3%  | 17.10 (16.81–19.30), 15% | 13.43 (13.19–14.62), 11% | 17.41 (16.58–21.61), 29% |   0.30 |    86 | 2,856,686 |
| hs-night    | high    |   2 | wide     | 12.55 (12.46–12.88), 3%  | 16.63 (16.53–16.75), 1%  | 12.50 (12.46–13.08), 5%  | 16.59 (16.55–16.60), 0%  |   0.32 |    84 | 1,123,200 |
| hs-night    | medium  |   1 | pressBox | 6.72 (6.69–6.85), 2%     | 8.18 (7.97–8.59), 8%     | 6.98 (6.94–7.02), 1%     | 8.31 (8.03–8.32), 3%     |   0.27 |    73 | 1,123,152 |
| hs-night    | medium  |   1 | field    | 8.65 (8.51–8.65), 2%     | 9.11 (8.91–9.52), 7%     | 8.44 (7.82–9.81), 24%    | 8.91 (8.80–9.77), 11%    |   0.25 |    76 | 2,856,676 |
| hs-night    | medium  |   1 | wide     | 6.31 (6.21–6.76), 9%     | 8.03 (7.53–8.16), 8%     | 6.30 (6.21–6.40), 3%     | 7.68 (7.34–8.08), 10%    |   0.26 |    74 | 1,123,190 |
| hs-night    | medium  |   2 | pressBox | 11.03 (10.95–11.20), 2%  | 12.27 (12.13–14.01), 15% | 11.06 (10.80–11.06), 2%  | 11.77 (11.67–12.92), 11% |   0.28 |    73 | 1,123,152 |
| hs-night    | medium  |   2 | field    | 12.26 (11.75–14.49), 22% | 14.87 (13.55–16.19), 18% | 12.11 (11.64–13.01), 11% | 14.24 (12.93–15.21), 16% |   0.26 |    76 | 2,856,676 |
| hs-night    | medium  |   2 | wide     | 10.24 (9.88–11.36), 14%  | 11.87 (11.70–11.90), 2%  | 10.55 (10.43–10.68), 2%  | 11.76 (11.56–12.80), 11% |   0.28 |    74 | 1,123,190 |
| hs-night    | low     |   1 | pressBox | 3.76 (3.48–3.81), 9%     | 5.41 (5.41–5.72), 6%     | –                        | –                        |   0.14 |    46 |   725,338 |
| hs-night    | low     |   1 | field    | 3.42 (3.42–3.72), 9%     | 5.32 (5.26–5.72), 9%     | –                        | –                        |   0.14 |    42 |   725,280 |
| hs-night    | low     |   1 | wide     | 3.71 (3.48–3.77), 8%     | 5.40 (5.33–6.00), 12%    | –                        | –                        |   0.15 |    46 |   725,374 |
| hs-night    | low     |   2 | pressBox | 3.85 (3.75–3.92), 4%     | 5.29 (5.18–5.92), 14%    | –                        | –                        |   0.15 |    46 |   725,338 |
| hs-night    | low     |   2 | field    | 3.36 (3.33–3.62), 8%     | 5.19 (5.05–5.30), 5%     | –                        | –                        |   0.13 |    42 |   725,280 |
| hs-night    | low     |   2 | wide     | 3.81 (3.57–4.25), 18%    | 5.83 (5.37–7.74), 41%    | –                        | –                        |   0.14 |    46 |   725,374 |
| college-day | high    |   1 | pressBox | 6.78 (6.42–7.09), 10%    | 7.56 (7.49–8.87), 18%    | 5.52 (5.43–6.38), 17%    | 8.44 (8.24–9.78), 18%    |   0.21 |    63 | 1,301,438 |
| college-day | high    |   1 | field    | 8.71 (8.24–9.00), 9%     | 8.54 (8.45–8.79), 4%     | 6.58 (6.53–7.05), 8%     | 9.49 (9.46–9.97), 5%     |   0.20 |    68 | 3,035,006 |
| college-day | high    |   1 | wide     | 6.45 (6.11–6.72), 9%     | 7.23 (7.13–7.51), 5%     | 5.15 (5.14–5.75), 12%    | 8.17 (7.99–8.41), 5%     |   0.21 |    63 | 1,301,438 |
| college-day | high    |   2 | pressBox | 13.54 (13.36–13.89), 4%  | 13.31 (13.11–13.65), 4%  | 9.80 (9.18–10.35), 12%   | 14.26 (13.86–14.82), 7%  |   0.21 |    63 | 1,301,438 |
| college-day | high    |   2 | field    | 16.05 (15.32–16.34), 6%  | 14.31 (13.95–16.49), 18% | 10.22 (9.58–11.48), 19%  | 15.21 (14.99–17.55), 17% |   0.20 |    68 | 3,035,006 |
| college-day | high    |   2 | wide     | 13.33 (13.31–13.34), 0%  | 12.96 (12.80–13.16), 3%  | 9.57 (9.49–10.71), 13%   | 13.89 (13.78–14.86), 8%  |   0.21 |    63 | 1,301,438 |
| college-day | medium  |   1 | pressBox | 5.79 (5.76–6.71), 16%    | 7.40 (7.21–7.99), 11%    | 5.36 (5.16–5.84), 13%    | 7.99 (7.93–8.46), 7%     |   0.21 |    63 | 1,301,438 |
| college-day | medium  |   1 | field    | 8.53 (8.24–9.23), 12%    | 8.35 (8.28–9.22), 11%    | 6.51 (6.39–7.39), 15%    | 9.20 (9.06–10.10), 11%   |   0.20 |    68 | 3,035,006 |
| college-day | medium  |   1 | wide     | 6.36 (6.17–6.73), 9%     | 7.24 (7.11–7.96), 12%    | 4.92 (4.92–5.63), 14%    | 8.02 (8.02–8.41), 5%     |   0.22 |    63 | 1,301,438 |
| college-day | medium  |   2 | pressBox | 9.99 (9.82–10.02), 2%    | 9.99 (9.91–10.96), 10%   | 6.86 (6.79–7.91), 16%    | 10.79 (10.76–11.70), 9%  |   0.21 |    63 | 1,301,438 |
| college-day | medium  |   2 | field    | 12.31 (12.24–12.82), 5%  | 11.28 (11.07–12.00), 8%  | 8.19 (8.11–9.08), 12%    | 11.96 (11.76–12.87), 9%  |   0.21 |    68 | 3,035,006 |
| college-day | medium  |   2 | wide     | 9.90 (9.87–10.14), 3%    | 10.25 (9.84–10.66), 8%   | 6.95 (6.73–7.34), 9%     | 10.54 (10.52–11.55), 10% |   0.20 |    63 | 1,301,438 |
| college-day | low     |   1 | pressBox | 2.64 (2.49–2.85), 13%    | 4.35 (4.28–4.92), 15%    | –                        | –                        |   0.12 |    45 |   798,028 |
| college-day | low     |   1 | field    | 2.64 (2.64–2.66), 1%     | 4.27 (4.05–4.73), 16%    | –                        | –                        |   0.12 |    43 |   798,014 |
| college-day | low     |   1 | wide     | 2.82 (2.64–3.00), 13%    | 4.51 (4.29–4.84), 12%    | –                        | –                        |   0.13 |    45 |   798,028 |
| college-day | low     |   2 | pressBox | 2.78 (2.65–2.82), 6%     | 4.46 (4.09–4.93), 19%    | –                        | –                        |   0.13 |    45 |   798,028 |
| college-day | low     |   2 | field    | 2.61 (2.38–2.67), 11%    | 4.06 (3.89–4.59), 17%    | –                        | –                        |   0.13 |    43 |   798,014 |
| college-day | low     |   2 | wide     | 2.88 (2.84–2.96), 4%     | 4.33 (4.04–4.73), 16%    | –                        | –                        |   0.14 |    45 |   798,028 |
| pro-dome    | high    |   1 | pressBox | 9.91 (9.81–9.96), 2%     | 11.62 (10.59–11.99), 12% | 9.74 (9.07–9.92), 9%     | 10.63 (10.51–11.77), 12% |   0.25 |    71 | 1,412,828 |
| pro-dome    | high    |   1 | field    | 11.54 (11.33–11.89), 5%  | 12.45 (11.48–13.46), 16% | 11.35 (11.32–11.48), 1%  | 12.96 (11.32–13.06), 13% |   0.23 |    78 | 3,146,368 |
| pro-dome    | high    |   1 | wide     | 9.38 (9.31–9.53), 2%     | 10.49 (9.80–11.40), 15%  | 9.51 (9.32–9.72), 4%     | 9.85 (9.74–10.97), 12%   |   0.25 |    73 | 1,412,842 |
| pro-dome    | high    |   2 | pressBox | 20.57 (20.47–20.66), 1%  | 20.66 (20.21–22.35), 10% | 20.71 (20.61–21.01), 2%  | 20.74 (20.35–22.59), 11% |   0.29 |    71 | 1,412,828 |
| pro-dome    | high    |   2 | field    | 23.01 (22.42–23.26), 4%  | 22.00 (21.31–23.66), 11% | 23.14 (22.73–23.36), 3%  | 22.09 (21.25–23.86), 12% |   0.29 |    78 | 3,146,368 |
| pro-dome    | high    |   2 | wide     | 19.75 (19.72–20.38), 3%  | 20.04 (19.30–21.91), 13% | 19.82 (19.80–20.35), 3%  | 20.24 (19.36–21.69), 12% |   0.32 |    73 | 1,412,842 |
| pro-dome    | medium  |   1 | pressBox | 9.64 (9.00–9.68), 7%     | 11.13 (10.72–11.72), 9%  | 9.73 (8.99–9.92), 10%    | 10.84 (10.73–11.47), 7%  |   0.25 |    71 | 1,412,828 |
| pro-dome    | medium  |   1 | field    | 11.40 (10.59–11.47), 8%  | 11.92 (11.56–13.09), 13% | 11.08 (10.68–11.35), 6%  | 11.78 (11.67–12.67), 9%  |   0.25 |    78 | 3,146,368 |
| pro-dome    | medium  |   1 | wide     | 8.94 (8.68–9.24), 6%     | 10.29 (10.02–11.27), 12% | 9.31 (9.21–9.54), 3%     | 10.12 (9.96–11.00), 10%  |   0.29 |    73 | 1,412,842 |
| pro-dome    | medium  |   2 | pressBox | 14.97 (14.74–14.97), 2%  | 15.46 (15.09–15.60), 3%  | 14.70 (14.58–14.71), 1%  | 15.41 (15.25–15.80), 4%  |   0.25 |    71 | 1,412,828 |
| pro-dome    | medium  |   2 | field    | 16.32 (16.13–16.93), 5%  | 16.63 (16.55–17.18), 4%  | 15.77 (14.85–16.83), 13% | 16.61 (16.60–17.03), 3%  |   0.26 |    78 | 3,146,368 |
| pro-dome    | medium  |   2 | wide     | 13.70 (12.18–14.38), 16% | 14.37 (13.18–14.67), 10% | 14.13 (12.24–14.26), 14% | 14.36 (13.12–14.54), 10% |   0.31 |    73 | 1,412,842 |
| pro-dome    | low     |   1 | pressBox | 5.40 (4.88–5.82), 17%    | 6.63 (5.80–6.92), 17%    | –                        | –                        |   0.13 |    41 |   899,128 |
| pro-dome    | low     |   1 | field    | 4.53 (4.47–4.57), 2%     | 6.53 (5.96–6.61), 10%    | –                        | –                        |   0.13 |    43 |   899,142 |
| pro-dome    | low     |   1 | wide     | 5.70 (4.93–5.92), 17%    | 6.72 (6.36–6.97), 9%     | –                        | –                        |   0.14 |    43 |   899,142 |
| pro-dome    | low     |   2 | pressBox | 5.46 (4.87–5.81), 17%    | 6.73 (6.26–6.77), 8%     | –                        | –                        |   0.13 |    41 |   899,128 |
| pro-dome    | low     |   2 | field    | 5.12 (4.46–5.20), 15%    | 6.48 (5.83–6.57), 12%    | –                        | –                        |   0.13 |    43 |   899,142 |
| pro-dome    | low     |   2 | wide     | 5.33 (4.92–5.51), 11%    | 6.89 (5.91–7.21), 19%    | –                        | –                        |   0.13 |    43 |   899,142 |

## Tiers side by side

Synced ms per frame, median of rounds: still / playing (playing redraws the shadow map; low has none). Δ is against medium.

| Venue       | DPR | Camera   |      low |        medium |          high | Δ low − medium, still | Δ high − medium, still |
| ----------- | --: | -------- | -------: | ------------: | ------------: | --------------------: | ---------------------: |
| hs-night    |   1 | pressBox | 5.41 / – |   8.18 / 8.31 |   9.65 / 9.86 |                 -2.77 |                  +1.47 |
| hs-night    |   1 | field    | 5.32 / – |   9.11 / 8.91 | 10.90 / 10.80 |                 -3.79 |                  +1.79 |
| hs-night    |   1 | wide     | 5.40 / – |   8.03 / 7.68 |   9.37 / 9.31 |                 -2.63 |                  +1.34 |
| hs-night    |   2 | pressBox | 5.29 / – | 12.27 / 11.77 | 16.65 / 16.58 |                 -6.98 |                  +4.38 |
| hs-night    |   2 | field    | 5.19 / – | 14.87 / 14.24 | 17.10 / 17.41 |                 -9.68 |                  +2.23 |
| hs-night    |   2 | wide     | 5.83 / – | 11.87 / 11.76 | 16.63 / 16.59 |                 -6.04 |                  +4.76 |
| college-day |   1 | pressBox | 4.35 / – |   7.40 / 7.99 |   7.56 / 8.44 |                 -3.05 |                  +0.16 |
| college-day |   1 | field    | 4.27 / – |   8.35 / 9.20 |   8.54 / 9.49 |                 -4.08 |                  +0.19 |
| college-day |   1 | wide     | 4.51 / – |   7.24 / 8.02 |   7.23 / 8.17 |                 -2.73 |                  -0.01 |
| college-day |   2 | pressBox | 4.46 / – |  9.99 / 10.79 | 13.31 / 14.26 |                 -5.53 |                  +3.32 |
| college-day |   2 | field    | 4.06 / – | 11.28 / 11.96 | 14.31 / 15.21 |                 -7.22 |                  +3.03 |
| college-day |   2 | wide     | 4.33 / – | 10.25 / 10.54 | 12.96 / 13.89 |                 -5.92 |                  +2.71 |
| pro-dome    |   1 | pressBox | 6.63 / – | 11.13 / 10.84 | 11.62 / 10.63 |                 -4.50 |                  +0.49 |
| pro-dome    |   1 | field    | 6.53 / – | 11.92 / 11.78 | 12.45 / 12.96 |                 -5.39 |                  +0.53 |
| pro-dome    |   1 | wide     | 6.72 / – | 10.29 / 10.12 |  10.49 / 9.85 |                 -3.57 |                  +0.20 |
| pro-dome    |   2 | pressBox | 6.73 / – | 15.46 / 15.41 | 20.66 / 20.74 |                 -8.73 |                  +5.20 |
| pro-dome    |   2 | field    | 6.48 / – | 16.63 / 16.61 | 22.00 / 22.09 |                -10.15 |                  +5.37 |
| pro-dome    |   2 | wide     | 6.89 / – | 14.37 / 14.36 | 20.04 / 20.24 |                 -7.48 |                  +5.67 |

## Scene and memory

Per venue, quality and pixel ratio, from the press box camera's frame. Memory is counted from the WebGL calls that allocate it, so it is an estimate (drivers pad and keep mip chains their own way); canvas is the default framebuffer's estimate.

| Venue       | Quality | DPR | Geometries | Textures | Programs | Texture MB | Renderbuffer MB | Buffer MB | Canvas MB | Draws with shadow pass |
| ----------- | ------- | --: | ---------: | -------: | -------: | ---------: | --------------: | --------: | --------: | ---------------------: |
| hs-night    | high    |   1 |        101 |       45 |      129 |      312.8 |            97.8 |      21.8 |      71.1 |                     83 |
| hs-night    | high    |   2 |        101 |       45 |      129 |      383.9 |               3 |      21.8 |     284.6 |                     83 |
| hs-night    | medium  |   1 |        100 |       34 |      125 |      278.6 |               3 |      21.8 |      71.1 |                     73 |
| hs-night    | medium  |   2 |        100 |       34 |      125 |      278.6 |               3 |      21.8 |     160.1 |                     73 |
| hs-night    | low     |   1 |         52 |       28 |       64 |      206.7 |               3 |       5.4 |      71.1 |                     46 |
| hs-night    | low     |   2 |         52 |       28 |       64 |      206.7 |               3 |       5.4 |      71.1 |                     46 |
| college-day | high    |   1 |         92 |       29 |      100 |      326.9 |               3 |        27 |      71.1 |                     87 |
| college-day | high    |   2 |         92 |       29 |      100 |      326.9 |               3 |        27 |     284.6 |                     87 |
| college-day | medium  |   1 |         92 |       29 |      100 |      279.8 |               3 |        27 |      71.1 |                     87 |
| college-day | medium  |   2 |         92 |       29 |      100 |      279.8 |               3 |        27 |     160.1 |                     87 |
| college-day | low     |   1 |         51 |       26 |       43 |      221.1 |               3 |       8.9 |      71.1 |                     45 |
| college-day | low     |   2 |         51 |       26 |       43 |      221.1 |               3 |       8.9 |      71.1 |                     45 |
| pro-dome    | high    |   1 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |      71.1 |                     71 |
| pro-dome    | high    |   2 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |     284.6 |                     71 |
| pro-dome    | medium  |   1 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |      71.1 |                     71 |
| pro-dome    | medium  |   2 |         90 |       28 |       88 |      255.2 |               3 |      29.6 |     160.1 |                     71 |
| pro-dome    | low     |   1 |         44 |       22 |       67 |      198.9 |               3 |      12.1 |      71.1 |                     41 |
| pro-dome    | low     |   2 |         44 |       22 |       67 |      198.9 |               3 |      12.1 |      71.1 |                     41 |

## Load and idle

Ready is ms from navigation to the first frame with the venue and the performers in it; first frame is that render call's CPU time (shader compiles block inside it); compile frames is the CPU time of every frame that added shader programs, until the scene settled. Idle draws: render calls in 3 s with the show paused and the camera still, per round. Each must be 0 (frame on demand).

| Venue, quality, DPR       | Ready ms                  | First frame ms         | Compile frames ms      | Programs | Idle draws |
| ------------------------- | ------------------------- | ---------------------- | ---------------------- | -------: | ---------- |
| hs-night--high--dpr1      | 2192.10 (2096.70–2263.60) | 152.50 (145.80–162.90) | 165.20 (157.60–175.90) |      129 | 0, 0, 0    |
| hs-night--high--dpr2      | 2141.60 (2132.90–2158.20) | 145.60 (144.90–146.00) | 157.80 (156.90–158.30) |      129 | 0, 0, 0    |
| hs-night--medium--dpr1    | 2140.40 (2117.00–2214.00) | 151.50 (149.60–153.10) | 164.70 (162.40–165.90) |      125 | 0, 0, 0    |
| hs-night--medium--dpr2    | 2292.50 (2141.20–2457.50) | 155.20 (149.00–168.20) | 173.70 (162.80–182.70) |      125 | 0, 0, 0    |
| hs-night--low--dpr1       | 1393.00 (1358.70–1437.40) | 144.00 (140.20–144.80) | 151.30 (147.10–152.00) |       64 | 0, 0, 0    |
| hs-night--low--dpr2       | 1385.80 (1342.90–1506.00) | 145.20 (141.00–146.30) | 153.20 (147.90–155.40) |       64 | 0, 0, 0    |
| college-day--high--dpr1   | 1783.90 (1755.40–1948.40) | 159.90 (153.50–180.40) | 174.30 (167.00–199.10) |      100 | 0, 0, 0    |
| college-day--high--dpr2   | 1838.40 (1757.70–1860.00) | 154.00 (152.20–170.10) | 168.10 (165.10–184.00) |      100 | 0, 0, 0    |
| college-day--medium--dpr1 | 1879.50 (1804.80–2132.90) | 157.80 (157.10–158.80) | 173.10 (171.10–174.50) |      100 | 0, 0, 0    |
| college-day--medium--dpr2 | 1877.90 (1820.40–2051.80) | 160.50 (150.40–196.90) | 178.20 (162.80–217.60) |      100 | 0, 0, 0    |
| college-day--low--dpr1    | 1282.00 (1265.50–1424.30) | 147.70 (139.90–151.50) | 156.00 (146.90–158.80) |       43 | 0, 0, 0    |
| college-day--low--dpr2    | 1422.00 (1255.10–1436.30) | 146.40 (136.30–149.60) | 153.60 (143.30–157.30) |       43 | 0, 0, 0    |
| pro-dome--high--dpr1      | 1842.30 (1788.50–1959.80) | 155.50 (147.20–156.10) | 180.40 (170.40–181.70) |       88 | 0, 0, 0    |
| pro-dome--high--dpr2      | 2056.70 (2019.10–2059.40) | 155.70 (147.20–156.00) | 182.50 (174.80–182.80) |       88 | 0, 0, 0    |
| pro-dome--medium--dpr1    | 1893.20 (1861.70–1937.10) | 148.20 (147.00–154.70) | 180.30 (172.80–180.30) |       88 | 0, 0, 0    |
| pro-dome--medium--dpr2    | 1981.80 (1930.70–2056.40) | 157.70 (150.60–162.10) | 185.80 (174.40–187.80) |       88 | 0, 0, 0    |
| pro-dome--low--dpr1       | 1253.50 (1192.20–1375.10) | 150.20 (135.70–159.20) | 156.90 (152.30–167.00) |       67 | 0, 0, 0    |
| pro-dome--low--dpr2       | 1262.10 (1198.50–1344.10) | 147.40 (143.70–151.80) | 154.80 (149.90–159.00) |       67 | 0, 0, 0    |
