# Idle ambient occlusion

High, 300 performers, paused show. Each venue and pixel ratio opened twice, occlusion on and off (`?view3dAo=0`), timed in alternating batches; synced ms per frame, median of batches (spread). Moving: the camera turns every frame. Still: converged, the camera still. Settle: every frame after the camera stops until the occlusion converges (frames), and the same number of frames with it off.

| Venue       | DPR | Camera |    Moving on |   Moving off |     Still on |    Still off | Settle frames | Settle on ms | Settle off ms | Settle extra ms |
| ----------- | --: | ------ | -----------: | -----------: | -----------: | -----------: | ------------: | -----------: | ------------: | --------------: |
| hs-night    |   1 | close  |  9.17 (0.27) |  9.12 (0.21) |   8.95 (0.8) |  8.73 (0.88) |            13 |        115.5 |         108.2 |             7.3 |
| hs-night    |   2 | close  |  14.1 (0.17) | 13.99 (0.19) | 14.31 (0.14) |    14 (0.13) |            13 |        197.1 |         181.4 |            15.7 |
| college-day |   1 | close  |  8.61 (1.54) |  8.74 (0.88) |  7.33 (0.89) |  8.15 (1.45) |            13 |        110.3 |          87.1 |            23.2 |
| college-day |   2 | close  | 10.77 (0.14) | 10.68 (0.03) | 11.94 (0.05) | 10.73 (0.09) |            13 |        181.6 |         138.4 |            43.2 |
| pro-dome    |   1 | close  |  8.77 (1.34) |  8.27 (5.34) |  8.16 (0.42) |  8.75 (3.05) |            13 |          111 |          94.5 |            16.5 |
| pro-dome    |   2 | close  | 16.91 (3.94) | 13.44 (4.13) | 15.11 (6.17) |  13.31 (0.1) |            13 |        240.7 |         177.3 |            63.4 |

| Venue       | DPR | Renders after a nudge, on / off | Idle draws in 3 s, on / off | Textures MB, on / off | Render buffers MB, on / off | Programs, on / off |
| ----------- | --: | ------------------------------: | --------------------------: | --------------------: | --------------------------: | -----------------: |
| hs-night    |   1 |                     1035 / 1023 |                       0 / 0 |         316.7 / 312.8 |                 97.8 / 97.8 |          131 / 129 |
| hs-night    |   2 |                     1035 / 1023 |                       0 / 0 |         399.8 / 383.9 |                       3 / 3 |          131 / 129 |
| college-day |   1 |                        193 / 93 |                       0 / 0 |         346.7 / 326.9 |                       3 / 3 |          102 / 100 |
| college-day |   2 |                        195 / 93 |                       0 / 0 |           406 / 326.9 |                       3 / 3 |          102 / 100 |
| pro-dome    |   1 |                        195 / 93 |                       0 / 0 |           275 / 255.2 |                       3 / 3 |            90 / 88 |
| pro-dome    |   2 |                        195 / 92 |                       0 / 0 |         334.3 / 255.2 |                       3 / 3 |            90 / 88 |
