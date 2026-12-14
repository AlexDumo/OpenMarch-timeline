# 3D View bench: base 3d_quality-tiers-a038802e vs feature 3d_idle-ao-3ca42743

- Base: `3d/quality-tiers` `a038802eed` (2026-11-30T00:56:24.214Z)
- Feature: `3d/idle-ao` `3ca42743f4` (2026-11-30T00:56:24.214Z)
- Machine: Apple M1 Pro, 14-core GPU; ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro, Unspecified Version)

Deltas are feature minus base, in ms per frame, of the medians over rounds (see a run's summary.md for what synced and back to back mean). "Within spread" means the change is no bigger than the larger of the two runs' min–max spread over rounds, or 2%: treat it as noise.

| Venue       | Quality | DPR | Camera   | Base still synced ms | Feature still synced ms | Δ still synced               | Δ playing synced             | Δ still back to back         | Δ playing back to back       | Δ draws | Δ triangles | Δ texture MB |
| ----------- | ------- | --: | -------- | -------------------: | ----------------------: | ---------------------------- | ---------------------------- | ---------------------------- | ---------------------------- | ------: | ----------: | -----------: |
| hs-night    | high    |   1 | pressBox |                 9.65 |                    9.92 | +0.27 (+3%) (within spread)  | +0.10 (+1%) (within spread)  | +0.19 (+3%) (within spread)  | +0.16 (+2%) (within spread)  |       0 |           0 |          3.9 |
| hs-night    | high    |   1 | field    |                10.90 |                   10.90 | +0.00 (+0%) (within spread)  | +0.11 (+1%) (within spread)  | +0.04 (+1%) (within spread)  | +0.07 (+1%) (within spread)  |       0 |           0 |          3.9 |
| hs-night    | high    |   1 | wide     |                 9.37 |                    9.16 | -0.21 (-2%) (within spread)  | -0.22 (-2%) (within spread)  | -0.07 (-1%) (within spread)  | -0.06 (-1%) (within spread)  |       0 |           0 |          3.9 |
| hs-night    | high    |   2 | pressBox |                16.65 |                   16.68 | +0.03 (+0%) (within spread)  | +0.00 (+0%) (within spread)  | +0.44 (+4%) (within spread)  | +0.30 (+2%)                  |       0 |           0 |         15.9 |
| hs-night    | high    |   2 | field    |                17.10 |                   17.56 | +0.46 (+3%) (within spread)  | +0.22 (+1%) (within spread)  | +0.24 (+2%) (within spread)  | +0.20 (+1%) (within spread)  |       0 |           0 |         15.9 |
| hs-night    | high    |   2 | wide     |                16.63 |                   16.66 | +0.03 (+0%) (within spread)  | +0.05 (+0%) (within spread)  | +0.16 (+1%) (within spread)  | +0.23 (+2%) (within spread)  |       0 |           0 |         15.9 |
| hs-night    | medium  |   1 | pressBox |                 8.18 |                    8.09 | -0.09 (-1%) (within spread)  | -0.10 (-1%) (within spread)  | +0.34 (+5%) (within spread)  | +0.10 (+1%) (within spread)  |       0 |           0 |            0 |
| hs-night    | medium  |   1 | field    |                 9.11 |                    9.14 | +0.03 (+0%) (within spread)  | +0.22 (+2%) (within spread)  | -0.05 (-1%) (within spread)  | +0.12 (+1%) (within spread)  |       0 |           0 |            0 |
| hs-night    | medium  |   1 | wide     |                 8.03 |                    7.94 | -0.09 (-1%) (within spread)  | -0.06 (-1%) (within spread)  | -0.34 (-5%) (within spread)  | -0.33 (-5%) (within spread)  |       0 |           0 |            0 |
| hs-night    | medium  |   2 | pressBox |                12.27 |                   12.19 | -0.08 (-1%) (within spread)  | +0.28 (+2%) (within spread)  | -0.63 (-6%) (within spread)  | -0.13 (-1%) (within spread)  |       0 |           0 |            0 |
| hs-night    | medium  |   2 | field    |                14.87 |                   13.54 | -1.33 (-9%) (within spread)  | -1.14 (-8%) (within spread)  | -0.29 (-2%) (within spread)  | -0.11 (-1%) (within spread)  |       0 |           0 |            0 |
| hs-night    | medium  |   2 | wide     |                11.87 |                   12.32 | +0.45 (+4%) (within spread)  | +0.28 (+2%) (within spread)  | -0.02 (-0%) (within spread)  | -0.07 (-1%) (within spread)  |       0 |           0 |            0 |
| hs-night    | low     |   1 | pressBox |                 5.41 |                    5.42 | +0.01 (+0%) (within spread)  | –                            | -0.07 (-2%) (within spread)  | –                            |       0 |           0 |            0 |
| hs-night    | low     |   1 | field    |                 5.32 |                    5.08 | -0.24 (-5%) (within spread)  | –                            | +0.28 (+8%) (within spread)  | –                            |       0 |           0 |            0 |
| hs-night    | low     |   1 | wide     |                 5.40 |                    5.80 | +0.40 (+7%) (within spread)  | –                            | -0.01 (-0%) (within spread)  | –                            |       0 |           0 |            0 |
| hs-night    | low     |   2 | pressBox |                 5.29 |                    5.53 | +0.24 (+5%) (within spread)  | –                            | -0.17 (-4%) (within spread)  | –                            |       0 |           0 |            0 |
| hs-night    | low     |   2 | field    |                 5.19 |                    5.60 | +0.41 (+8%) (within spread)  | –                            | +0.06 (+2%) (within spread)  | –                            |       0 |           0 |            0 |
| hs-night    | low     |   2 | wide     |                 5.83 |                    5.47 | -0.36 (-6%) (within spread)  | –                            | -0.14 (-4%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | high    |   1 | pressBox |                 7.56 |                    7.96 | +0.40 (+5%) (within spread)  | +0.03 (+0%) (within spread)  | +0.18 (+3%) (within spread)  | +0.18 (+3%) (within spread)  |       1 |           1 |         19.8 |
| college-day | high    |   1 | field    |                 8.54 |                    8.94 | +0.40 (+5%) (within spread)  | +0.37 (+4%) (within spread)  | +0.51 (+6%) (within spread)  | +0.19 (+3%) (within spread)  |       1 |           1 |         19.8 |
| college-day | high    |   1 | wide     |                 7.23 |                    7.54 | +0.31 (+4%) (within spread)  | +0.13 (+2%) (within spread)  | +0.36 (+6%) (within spread)  | +0.15 (+3%) (within spread)  |       1 |           1 |         19.8 |
| college-day | high    |   2 | pressBox |                13.31 |                   14.91 | +1.60 (+12%)                 | +1.56 (+11%)                 | +1.06 (+8%) (within spread)  | +0.97 (+10%) (within spread) |       1 |           1 |         79.1 |
| college-day | high    |   2 | field    |                14.31 |                   15.82 | +1.51 (+11%) (within spread) | +1.38 (+9%) (within spread)  | +1.38 (+9%)                  | +0.69 (+7%) (within spread)  |       1 |           1 |         79.1 |
| college-day | high    |   2 | wide     |                12.96 |                   14.86 | +1.90 (+15%)                 | +2.09 (+15%)                 | +2.01 (+15%)                 | +2.07 (+22%)                 |       1 |           1 |         79.1 |
| college-day | medium  |   1 | pressBox |                 7.40 |                    7.42 | +0.02 (+0%) (within spread)  | +0.24 (+3%) (within spread)  | +0.90 (+16%) (within spread) | -0.07 (-1%) (within spread)  |       0 |           0 |            0 |
| college-day | medium  |   1 | field    |                 8.35 |                    8.71 | +0.36 (+4%) (within spread)  | +0.22 (+2%) (within spread)  | -0.60 (-7%) (within spread)  | +0.03 (+0%) (within spread)  |       0 |           0 |            0 |
| college-day | medium  |   1 | wide     |                 7.24 |                    7.87 | +0.63 (+9%) (within spread)  | +0.04 (+0%) (within spread)  | +0.40 (+6%) (within spread)  | +0.22 (+4%) (within spread)  |       0 |           0 |            0 |
| college-day | medium  |   2 | pressBox |                 9.99 |                   10.37 | +0.38 (+4%) (within spread)  | +0.50 (+5%) (within spread)  | -0.03 (-0%) (within spread)  | +0.13 (+2%) (within spread)  |       0 |           0 |            0 |
| college-day | medium  |   2 | field    |                11.28 |                   11.21 | -0.07 (-1%) (within spread)  | +1.32 (+11%) (within spread) | +0.04 (+0%) (within spread)  | +1.14 (+14%) (within spread) |       0 |           0 |            0 |
| college-day | medium  |   2 | wide     |                10.25 |                    9.66 | -0.59 (-6%) (within spread)  | -0.15 (-1%) (within spread)  | -0.13 (-1%) (within spread)  | -0.21 (-3%) (within spread)  |       0 |           0 |            0 |
| college-day | low     |   1 | pressBox |                 4.35 |                    4.29 | -0.06 (-1%) (within spread)  | –                            | +0.16 (+6%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | low     |   1 | field    |                 4.27 |                    4.23 | -0.04 (-1%) (within spread)  | –                            | -0.05 (-2%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | low     |   1 | wide     |                 4.51 |                    4.40 | -0.11 (-2%) (within spread)  | –                            | -0.10 (-4%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | low     |   2 | pressBox |                 4.46 |                    4.40 | -0.06 (-1%) (within spread)  | –                            | +0.02 (+1%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | low     |   2 | field    |                 4.06 |                    4.20 | +0.14 (+3%) (within spread)  | –                            | -0.01 (-0%) (within spread)  | –                            |       0 |           0 |            0 |
| college-day | low     |   2 | wide     |                 4.33 |                    4.35 | +0.02 (+0%) (within spread)  | –                            | +0.06 (+2%) (within spread)  | –                            |       0 |           0 |            0 |
| pro-dome    | high    |   1 | pressBox |                11.62 |                   11.13 | -0.49 (-4%) (within spread)  | +0.47 (+4%) (within spread)  | +0.10 (+1%) (within spread)  | +0.23 (+2%) (within spread)  |       1 |           1 |         19.8 |
| pro-dome    | high    |   1 | field    |                12.45 |                   12.02 | -0.43 (-3%) (within spread)  | -0.97 (-7%) (within spread)  | +0.13 (+1%) (within spread)  | +0.38 (+3%) (within spread)  |       1 |           1 |         19.8 |
| pro-dome    | high    |   1 | wide     |                10.49 |                   10.49 | +0.00 (+0%) (within spread)  | +0.43 (+4%) (within spread)  | +0.22 (+2%) (within spread)  | +0.19 (+2%) (within spread)  |       1 |           1 |         19.8 |
| pro-dome    | high    |   2 | pressBox |                20.66 |                   22.49 | +1.83 (+9%) (within spread)  | +1.64 (+8%) (within spread)  | +1.32 (+6%)                  | +1.24 (+6%) (within spread)  |       1 |           1 |         79.1 |
| pro-dome    | high    |   2 | field    |                22.00 |                   23.52 | +1.52 (+7%) (within spread)  | +1.35 (+6%) (within spread)  | +1.66 (+7%)                  | +1.54 (+7%)                  |       1 |           1 |         79.1 |
| pro-dome    | high    |   2 | wide     |                20.04 |                   21.71 | +1.67 (+8%) (within spread)  | +1.60 (+8%) (within spread)  | +1.16 (+6%)                  | +0.81 (+4%) (within spread)  |       1 |           1 |         79.1 |
| pro-dome    | medium  |   1 | pressBox |                11.13 |                   11.05 | -0.08 (-1%) (within spread)  | -0.23 (-2%) (within spread)  | -0.68 (-7%) (within spread)  | -0.38 (-4%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | medium  |   1 | field    |                11.92 |                   11.96 | +0.04 (+0%) (within spread)  | -0.13 (-1%) (within spread)  | -0.03 (-0%) (within spread)  | +0.31 (+3%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | medium  |   1 | wide     |                10.29 |                   10.40 | +0.11 (+1%) (within spread)  | +0.02 (+0%) (within spread)  | +0.51 (+6%) (within spread)  | +0.03 (+0%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | medium  |   2 | pressBox |                15.46 |                   15.16 | -0.30 (-2%) (within spread)  | -0.03 (-0%) (within spread)  | -0.08 (-1%) (within spread)  | +0.03 (+0%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | medium  |   2 | field    |                16.63 |                   16.61 | -0.02 (-0%) (within spread)  | -0.07 (-0%) (within spread)  | -0.06 (-0%) (within spread)  | +0.03 (+0%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | medium  |   2 | wide     |                14.37 |                   14.44 | +0.07 (+0%) (within spread)  | -0.19 (-1%) (within spread)  | -1.14 (-8%) (within spread)  | -1.19 (-8%) (within spread)  |       0 |           0 |            0 |
| pro-dome    | low     |   1 | pressBox |                 6.63 |                    6.79 | +0.16 (+2%) (within spread)  | –                            | -0.09 (-2%) (within spread)  | –                            |       0 |           0 |            0 |
| pro-dome    | low     |   1 | field    |                 6.53 |                    6.49 | -0.04 (-1%) (within spread)  | –                            | +0.07 (+2%) (within spread)  | –                            |       0 |           0 |            0 |
| pro-dome    | low     |   1 | wide     |                 6.72 |                    6.68 | -0.04 (-1%) (within spread)  | –                            | -0.66 (-12%) (within spread) | –                            |       0 |           0 |            0 |
| pro-dome    | low     |   2 | pressBox |                 6.73 |                    6.83 | +0.10 (+1%) (within spread)  | –                            | -0.49 (-9%) (within spread)  | –                            |       0 |           0 |            0 |
| pro-dome    | low     |   2 | field    |                 6.48 |                    6.51 | +0.03 (+0%) (within spread)  | –                            | -0.53 (-10%) (within spread) | –                            |       0 |           0 |            0 |
| pro-dome    | low     |   2 | wide     |                 6.89 |                    7.03 | +0.14 (+2%) (within spread)  | –                            | -0.01 (-0%) (within spread)  | –                            |       0 |           0 |            0 |

| Venue, quality, DPR       | Δ first frame ms            | Δ compile frames ms          | Δ programs | Feature idle |
| ------------------------- | --------------------------- | ---------------------------- | ---------: | ------------ |
| hs-night--high--dpr1      | -4.60 (-3%) (within spread) | -5.20 (-3%) (within spread)  |          2 | ok           |
| hs-night--high--dpr2      | +5.00 (+3%) (within spread) | +6.60 (+4%) (within spread)  |          2 | ok           |
| hs-night--medium--dpr1    | -1.40 (-1%) (within spread) | -1.10 (-1%) (within spread)  |          0 | ok           |
| hs-night--medium--dpr2    | -5.70 (-4%) (within spread) | -10.40 (-6%) (within spread) |          0 | ok           |
| hs-night--low--dpr1       | -1.70 (-1%) (within spread) | -1.30 (-1%) (within spread)  |          0 | ok           |
| hs-night--low--dpr2       | -4.60 (-3%) (within spread) | -5.40 (-4%) (within spread)  |          0 | ok           |
| college-day--high--dpr1   | -8.00 (-5%) (within spread) | -1.70 (-1%) (within spread)  |          2 | ok           |
| college-day--high--dpr2   | +0.00 (+0%) (within spread) | +6.50 (+4%) (within spread)  |          2 | ok           |
| college-day--medium--dpr1 | +2.10 (+1%) (within spread) | +1.80 (+1%) (within spread)  |          0 | ok           |
| college-day--medium--dpr2 | +2.40 (+1%) (within spread) | +0.20 (+0%) (within spread)  |          0 | ok           |
| college-day--low--dpr1    | -7.40 (-5%) (within spread) | -8.20 (-5%) (within spread)  |          0 | ok           |
| college-day--low--dpr2    | -5.50 (-4%) (within spread) | -5.90 (-4%) (within spread)  |          0 | ok           |
| pro-dome--high--dpr1      | +2.50 (+2%) (within spread) | +5.80 (+3%) (within spread)  |          2 | ok           |
| pro-dome--high--dpr2      | -2.60 (-2%) (within spread) | +58.80 (+32%)                |          2 | ok           |
| pro-dome--medium--dpr1    | +8.40 (+6%) (within spread) | -5.80 (-3%) (within spread)  |          0 | ok           |
| pro-dome--medium--dpr2    | -2.70 (-2%) (within spread) | -6.60 (-4%) (within spread)  |          0 | ok           |
| pro-dome--low--dpr1       | +3.40 (+2%) (within spread) | +3.60 (+2%) (within spread)  |          0 | ok           |
| pro-dome--low--dpr2       | +3.80 (+3%) (within spread) | +6.10 (+4%) (within spread)  |          0 | ok           |

## Feature tiers side by side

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
