import http from "node:http"; import { appendFileSync } from "node:fs";
http.createServer((q, s) => { const u = http.request({ port: 5900, path: q.url, method: q.method, headers: q.headers }, (r) => { appendFileSync("/tmp/req.log", `${Date.now()} ${r.statusCode} ${q.url}\n`); s.writeHead(r.statusCode, r.headers); r.pipe(s); }); q.pipe(u); }).listen(5901);
