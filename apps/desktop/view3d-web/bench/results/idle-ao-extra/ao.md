# Idle ambient occlusion

High, 300 performers, paused show. Each venue and pixel ratio opened twice, occlusion on and off (`?view3dAo=0`), timed in alternating batches; synced ms per frame, median of batches (spread). Moving: the camera turns every frame. Still: converged, the camera still. Settle: every frame after the camera stops until the occlusion converges (frames), and the same number of frames with it off.

| Venue       | DPR | Camera   |    Moving on |   Moving off |     Still on |    Still off | Settle frames | Settle on ms | Settle off ms | Settle extra ms |
| ----------- | --: | -------- | -----------: | -----------: | -----------: | -----------: | ------------: | -----------: | ------------: | --------------: |
| hs-night    |   1 | pressBox |  9.47 (0.91) |  9.57 (0.99) |  9.16 (1.84) |  9.03 (0.59) |            13 |        117.9 |         113.2 |             4.7 |
| hs-night    |   1 | field    | 10.24 (0.07) | 10.17 (0.09) |  10.2 (0.06) | 10.04 (0.14) |            13 |        134.1 |         131.5 |             2.6 |
| hs-night    |   1 | close    |  9.17 (1.36) |  9.08 (0.23) |     9 (1.45) |    9.3 (1.6) |            13 |        110.9 |         106.2 |             4.7 |
| hs-night    |   2 | pressBox | 14.97 (0.23) | 14.91 (0.22) | 14.84 (0.07) |  14.6 (0.15) |            13 |        200.3 |         189.9 |            10.4 |
| hs-night    |   2 | field    | 16.21 (1.86) | 16.17 (1.15) | 16.44 (1.33) | 15.86 (1.84) |            13 |        219.9 |         205.6 |            14.3 |
| hs-night    |   2 | close    | 13.38 (0.12) | 13.39 (0.15) | 13.56 (0.18) | 13.33 (0.13) |            13 |        185.2 |         172.7 |            12.5 |
| college-day |   1 | pressBox |  8.46 (1.87) |  8.17 (1.93) |  7.88 (0.84) |  7.54 (0.82) |            13 |        105.7 |          91.6 |            14.1 |
| college-day |   1 | field    |  8.08 (0.31) |  8.37 (0.21) |  8.45 (0.86) |  8.02 (0.63) |            13 |        116.2 |         104.4 |            11.8 |
| college-day |   1 | close    |     8.46 (1) |  8.23 (2.06) |   8.1 (2.09) |  7.61 (2.38) |            13 |        101.6 |          84.8 |            16.8 |
| college-day |   2 | pressBox | 12.61 (0.13) | 12.51 (0.58) | 13.54 (0.31) | 12.41 (0.27) |            13 |        197.8 |         161.8 |              36 |
| college-day |   2 | field    | 13.53 (0.26) | 13.51 (1.02) | 14.59 (0.71) |  13.47 (0.7) |            13 |        216.3 |         175.2 |            41.1 |
| college-day |   2 | close    | 10.78 (0.07) | 10.83 (0.12) | 11.98 (0.09) | 10.73 (0.22) |            13 |        182.7 |         138.8 |            43.9 |
| pro-dome    |   1 | pressBox | 10.74 (0.85) |  10.9 (0.64) | 10.67 (1.22) | 10.44 (0.94) |            13 |        147.2 |         133.1 |            14.1 |
| pro-dome    |   1 | field    | 11.05 (0.23) | 11.42 (1.18) | 11.27 (0.63) | 11.44 (1.75) |            13 |        160.2 |         142.1 |            18.1 |
| pro-dome    |   1 | close    |  7.76 (1.45) |     9 (1.23) |  8.92 (0.35) |   8.96 (0.2) |            13 |        107.6 |          93.2 |            14.4 |
| pro-dome    |   2 | pressBox | 18.99 (0.17) | 18.97 (0.18) | 19.81 (0.15) |  18.48 (0.1) |            13 |        286.1 |         240.1 |              46 |
| pro-dome    |   2 | field    |  19.5 (0.09) | 19.51 (0.59) |  20.63 (0.1) | 19.39 (0.11) |            13 |        299.1 |         253.3 |            45.8 |
| pro-dome    |   2 | close    | 13.14 (0.46) | 13.16 (1.38) |  14.19 (1.5) | 13.28 (1.27) |            13 |        211.1 |           170 |            41.1 |

| Venue       | DPR | Renders after a pose, on / off | Idle draws in 3 s, on / off | Textures MB, on / off | Render buffers MB, on / off | Programs, on / off |
| ----------- | --: | -----------------------------: | --------------------------: | --------------------: | --------------------------: | -----------------: |
| hs-night    |   1 |                          0 / 0 |                       0 / 0 |         316.7 / 312.8 |                 97.8 / 97.8 |          131 / 129 |
| hs-night    |   2 |                          0 / 0 |                       0 / 0 |         399.8 / 383.9 |                       3 / 3 |          131 / 129 |
| college-day |   1 |                          0 / 0 |                       0 / 0 |         346.7 / 326.9 |                       3 / 3 |          102 / 100 |
| college-day |   2 |                          0 / 0 |                       0 / 0 |           406 / 326.9 |                       3 / 3 |          102 / 100 |
| pro-dome    |   1 |                          0 / 0 |                       0 / 0 |           275 / 255.2 |                       3 / 3 |            90 / 88 |
| pro-dome    |   2 |                          0 / 0 |                       0 / 0 |         334.3 / 255.2 |                       3 / 3 |            90 / 88 |
