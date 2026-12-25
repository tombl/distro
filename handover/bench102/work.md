| Engine | Workload | `wasm` | This PR |
|---|---|---|---|
| Node | start a program that does nothing | 32.9 ms [28.6–46.0] | 34.0 ms [29.1–46.2] |
| Node | start `busybox true` | 39.4 ms [34.1–51.5] | 42.4 ms [32.8–51.6] |
| Node | start 200 programs in a row | 6.98 s [6.65–9.44] | 7.13 s [6.04–9.57] |
| Node | configure-style shell script | 4.74 s [3.93–5.39] | 4.33 s [3.96–5.67] |
| Node | sqlite script | 262 ms [237–368] | 240 ms [229–363] |
| Node | Python script | 396 ms [336–541] | 384 ms [358–558] |
| Node | `nanosleep()` of 50 µs | 210 µs [200–220] | 218 µs [210–245] |
| Node | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| Node | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.5] | 10.4 ms [10.2–10.5] |
| Node | boot until the agent answers | 1256 ms [1062–1407] | 1146 ms [1067–1523] |
| Chromium | start a program that does nothing | 19.0 ms [16.9–20.7] | 17.1 ms [16.0–20.4] |
| Chromium | start `busybox true` | 24.0 ms [22.3–28.3] | 23.6 ms [20.5–24.7] |
| Chromium | start 200 programs in a row | 3.92 s [3.49–4.05] | 3.85 s [3.38–4.00] |
| Chromium | configure-style shell script | 3.03 s [2.66–3.42] | 2.99 s [2.67–3.51] |
| Chromium | sqlite script | 260 ms [237–302] | 254 ms [237–260] |
| Chromium | Python script | 370 ms [344–445] | 350 ms [336–372] |
| Chromium | `nanosleep()` of 50 µs | 205 µs [195–225] | 210 µs [205–245] |
| Chromium | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.2] | 1.2 ms [1.2–1.2] |
| Chromium | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.4] | 10.3 ms [10.2–10.4] |
| Chromium | boot until the agent answers | 753 ms [675–892] | 747 ms [702–893] |
| Firefox | start a program that does nothing | 31.5 ms [28.6–38.1] | 32.7 ms [30.2–43.0] |
| Firefox | start `busybox true` | 45.1 ms [40.0–60.0] | 45.9 ms [39.3–53.7] |
| Firefox | start 200 programs in a row | 6.74 s [5.93–9.02] | 7.03 s [6.09–7.88] |
| Firefox | configure-style shell script | 4.96 s [4.14–5.52] | 5.19 s [4.45–5.56] |
| Firefox | sqlite script | 246 ms [203–305] | 254 ms [222–305] |
| Firefox | Python script | 343 ms [322–450] | 352 ms [295–400] |
| Firefox | `nanosleep()` of 50 µs | 200 µs [200–220] | 220 µs [220–260] |
| Firefox | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| Firefox | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.4] | 10.3 ms [10.2–10.4] |
| Firefox | boot until the agent answers | 1329 ms [1057–1585] | 1285 ms [1052–1646] |
| WebKit | start a program that does nothing | 25.0 ms [23.2–31.6] | 26.2 ms [20.7–30.2] |
| WebKit | start `busybox true` | 33.1 ms [29.1–41.1] | 35.0 ms [28.5–38.7] |
| WebKit | start 200 programs in a row | 4.83 s [4.13–5.96] | 4.97 s [4.37–5.92] |
| WebKit | configure-style shell script | 3.54 s [3.27–4.37] | 3.47 s [3.13–4.17] |
| WebKit | sqlite script | 230 ms [203–268] | 221 ms [201–252] |
| WebKit | Python script | 368 ms [344–505] | 366 ms [337–417] |
| WebKit | `nanosleep()` of 50 µs | 220 µs [180–260] | 220 µs [200–240] |
| WebKit | `nanosleep()` of 1 ms | 1.2 ms [1.2–1.3] | 1.2 ms [1.2–1.3] |
| WebKit | `nanosleep()` of 10 ms | 10.3 ms [10.3–10.5] | 10.3 ms [10.3–10.4] |
| WebKit | boot until the agent answers | 932 ms [779–1100] | 822 ms [780–1086] |

