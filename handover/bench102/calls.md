| Engine | Workload | `wasm` | This PR |
|---|---|---|---|
| Node | `getppid()` | 224 ns [219–235] | 88 ns [86–90] |
| Node | `read()` of 64 bytes from `/dev/zero` | 413 ns [403–463] | 253 ns [248–270] |
| Node | 64 bytes through a pipe, write and read | 1150 ns [1079–1285] | 753 ns [714–919] |
| Chromium | `getppid()` | 238 ns [228–249] | 93 ns [92–105] |
| Chromium | `read()` of 64 bytes from `/dev/zero` | 416 ns [405–450] | 264 ns [255–299] |
| Chromium | 64 bytes through a pipe, write and read | 1045 ns [1019–1233] | 689 ns [682–748] |
| Firefox | `getppid()` | 241 ns [228–260] | 73 ns [71–77] |
| Firefox | `read()` of 64 bytes from `/dev/zero` | 459 ns [424–522] | 267 ns [259–320] |
| Firefox | 64 bytes through a pipe, write and read | 1672 ns [1537–1838] | 1155 ns [1125–1241] |
| WebKit | `getppid()` | 322 ns [299–356] | 91 ns [86–97] |
| WebKit | `read()` of 64 bytes from `/dev/zero` | 551 ns [471–601] | 262 ns [240–336] |
| WebKit | 64 bytes through a pipe, write and read | 1573 ns [1489–1682] | 1023 ns [916–1172] |

