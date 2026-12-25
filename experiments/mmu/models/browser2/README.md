### Browser rerun after the layout changes

Playwright on x86-64 Linux. WebKit here does not establish Safari performance on Apple silicon. The three MMU variants each ran in three boots with ten measured launches after three warmups. The earlier stock control is included for scale. Values are P50 / P90 / worst in milliseconds.

| Engine and command | Earlier stock | Packed | Split | Split plus hints |
| --- | ---: | ---: | ---: | ---: |
| Chromium grep | 277.44 / 283.19 / 320.82 | 847.28 / 856.40 / 868.61 | 774.95 / 784.67 / 797.54 | 674.25 / 684.10 / 708.59 |
| Chromium wc | 150.94 / 155.65 / 219.27 | 311.61 / 314.89 / 319.67 | 292.63 / 295.94 / 304.17 | 270.04 / 273.45 / 280.37 |
| Chromium sort | 40.93 / 43.59 / 69.82 | 73.58 / 75.41 / 77.67 | 70.24 / 71.53 / 74.42 | 65.94 / 66.55 / 74.16 |
| Chromium gunzip | 16.09 / 19.36 / 28.20 | 20.05 / 21.31 / 21.75 | 19.36 / 19.66 / 19.91 | 18.77 / 19.61 / 27.87 |
| Chromium pipe | 63.73 / 72.24 / 89.19 | 72.82 / 77.61 / 90.50 | 67.25 / 71.91 / 79.41 | 60.99 / 67.69 / 77.48 |
| Chromium true | 11.28 / 12.45 / 13.13 | 8.61 / 10.49 / 12.98 | 8.69 / 9.61 / 18.48 | 8.60 / 10.13 / 13.23 |
| Firefox grep | 309.78 / 314.90 / 328.74 | 931.42 / 945.92 / 965.04 | 903.74 / 914.54 / 929.88 | 912.70 / 920.56 / 933.54 |
| Firefox wc | 272.84 / 281.68 / 349.08 | 341.56 / 344.30 / 350.14 | 344.54 / 349.76 / 351.94 | 344.02 / 347.90 / 359.76 |
| Firefox sort | 60.08 / 63.56 / 66.18 | 82.12 / 86.90 / 87.48 | 81.50 / 84.86 / 89.42 | 80.80 / 83.28 / 94.02 |
| Firefox gunzip | 29.88 / 35.64 / 46.40 | 27.80 / 30.16 / 31.96 | 27.94 / 29.70 / 31.22 | 27.16 / 27.98 / 30.28 |
| Firefox pipe | 102.80 / 115.92 / 133.42 | 93.30 / 101.44 / 112.56 | 95.14 / 101.82 / 105.22 | 91.98 / 97.54 / 100.00 |
| Firefox true | 23.72 / 25.94 / 40.26 | 15.26 / 16.84 / 19.62 | 15.56 / 17.50 / 20.94 | 15.08 / 15.80 / 17.72 |
| WebKit grep | 281.78 / 345.64 / 467.84 | 750.40 / 758.82 / 806.08 | 683.96 / 688.40 / 691.24 | 678.74 / 685.38 / 730.30 |
| WebKit wc | 149.08 / 210.38 / 238.84 | 244.64 / 247.96 / 252.20 | 235.86 / 239.74 / 247.06 | 233.90 / 237.40 / 237.76 |
| WebKit sort | 48.24 / 85.90 / 120.82 | 66.68 / 71.64 / 80.20 | 64.50 / 66.26 / 74.92 | 63.98 / 66.04 / 67.76 |
| WebKit gunzip | 20.56 / 30.22 / 44.24 | 21.94 / 23.70 / 29.94 | 21.40 / 22.54 / 22.94 | 21.08 / 22.64 / 25.06 |
| WebKit pipe | 78.82 / 98.58 / 166.72 | 65.60 / 70.34 / 75.52 | 63.22 / 69.26 / 77.82 | 63.22 / 70.38 / 72.34 |
| WebKit true | 14.54 / 17.94 / 30.70 | 8.48 / 9.26 / 10.32 | 8.42 / 10.06 / 10.92 | 8.34 / 9.52 / 17.28 |

Most of the gain from the hint is specific to V8. Firefox grep was about 1% slower with the hint than with split tags alone, and Firefox wc remained slightly above the packed version. WebKit benefited mainly from the split layout. The ordinary hot loop still executes every permission check. Keep one byte-identical module for all three engines and avoid a browser sniff.

Run models/browser2/gate and python3 models/browser2/summary.py from the workbench. Images ship, v2 and hint are preserved. The script reuses completed JSON files. For a fresh measurement, select a new output directory. Each JSON includes the image hashes, command timings and engine version.
