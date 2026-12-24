// RFC 6455 §5. A message can span many frames, with control frames interleaved.
const CONTINUATION = 0, TEXT = 1, BINARY = 2, CLOSE = 8, PING = 9, PONG = 10;
const FIN = 0x80, RSV = 0x70, MASK = 0x80;
const utf8 = new TextEncoder();
const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
const valid_code = (n) => (n >= 1000 && n <= 1014 && ![1004, 1005, 1006].includes(n)) || (n >= 3000 && n <= 4999);
function frame(op, body) {
    const n = body.length;
    const h = n < 126 ? 2 : n <= 65535 ? 4 : 10;
    const bytes = new Uint8Array(h + 4 + n);
    bytes[0] = FIN | op;
    bytes[1] = MASK | (h === 2 ? n : h === 4 ? 126 : 127);
    const view = new DataView(bytes.buffer);
    if (h === 4)
        view.setUint16(2, n);
    if (h === 10)
        view.setBigUint64(2, BigInt(n));
    const key = crypto.getRandomValues(bytes.subarray(h, h + 4));
    for (let i = 0; i < n; i++)
        bytes[h + 4 + i] = body[i] ^ key[i & 3];
    return bytes;
}
function close_body(code, reason) {
    const detail = utf8.encode(reason);
    if (!valid_code(code) || detail.length > 123)
        throw new RangeError("Invalid WebSocket close");
    const body = new Uint8Array(2 + detail.length);
    new DataView(body.buffer).setUint16(0, code);
    body.set(detail, 2);
    return body;
}
function upgrade(head, accept, protocols) {
    const lines = new TextDecoder("latin1").decode(head).split("\r\n");
    if (!/^HTTP\/1\.1 101(?: [^\r\n]*)?$/.test(lines.shift()))
        return;
    const fields = new Map();
    for (const line of lines) {
        if (!line)
            break;
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).toLowerCase();
        if (colon < 1 || !token.test(name) || /[\0-\x08\x0a-\x1f\x7f]/.test(line))
            return;
        const value = line.slice(colon + 1).replace(/^[ \t]+|[ \t]+$/g, "");
        fields.set(name, fields.has(name) ? fields.get(name) + "," + value : value);
    }
    const has = (name, word) => fields
        .get(name)
        ?.toLowerCase()
        .split(",")
        .some((v) => v.trim() === word);
    if (!has("upgrade", "websocket") ||
        !has("connection", "upgrade") ||
        fields.get("sec-websocket-accept") !== accept ||
        fields.has("sec-websocket-extensions"))
        return;
    const protocol = fields.get("sec-websocket-protocol");
    if (protocol === undefined)
        return protocols.length ? undefined : "";
    if (protocols.includes(protocol))
        return protocol;
}
export class WebSocketClient {
    request;
    #accept;
    #protocols;
    #limit;
    #state = "connecting";
    // HTTP and frame headers are parsed in separate phases. Both may straddle reads.
    #http = new Uint8Array(16384);
    #header = new Uint8Array(10);
    #used = 0;
    #need = 2;
    #remaining = 0;
    // Data message state survives each intervening ping or pong.
    #kind = 0;
    #size = 0;
    #binary = new Uint8Array(0);
    #text = "";
    #decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    #control = new Uint8Array(125);
    constructor(request, accept, protocols, limit) {
        this.request = utf8.encode(request);
        this.#accept = accept;
        this.#protocols = protocols;
        this.#limit = limit;
    }
    static async create(url, origin, protocols = [], limit = 64 * 1024 * 1024) {
        if (!["ws:", "wss:"].includes(url.protocol) ||
            url.href.includes("#") ||
            url.username ||
            url.password ||
            !/^[\x21-\x7e]+$/.test(origin) ||
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            protocols.some((p) => !token.test(p)) ||
            new Set(protocols).size !== protocols.length)
            throw new TypeError("Invalid WebSocket handshake options");
        protocols = protocols.slice();
        const key = base64(crypto.getRandomValues(new Uint8Array(16)));
        const headers = [
            "GET " + url.pathname + url.search + " HTTP/1.1",
            "Host: " + url.host,
            "Origin: " + origin,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Version: 13",
            "Sec-WebSocket-Key: " + key,
        ];
        if (protocols.length)
            headers.push("Sec-WebSocket-Protocol: " + protocols.join(", "));
        const hash = await crypto.subtle.digest("SHA-1", utf8.encode(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
        return new WebSocketClient(headers.join("\r\n") + "\r\n\r\n", base64(new Uint8Array(hash)), protocols, limit);
    }
    get state() {
        return this.#state;
    }
    send(data) {
        if (this.#state !== "open")
            throw new Error("Socket is not open");
        return typeof data === "string" ? frame(TEXT, utf8.encode(data)) : frame(BINARY, data);
    }
    close(code = 1000, reason = "") {
        if (this.#state !== "open")
            throw new Error("Socket is not open");
        const bytes = frame(CLOSE, close_body(code, reason));
        this.#state = "closing";
        return bytes;
    }
    end() {
        if (this.#state === "closed")
            return;
        this.#release();
        return { type: "close", code: 1006, reason: "", failed: true };
    }
    #release() {
        this.#state = "closed";
        this.#binary = new Uint8Array(0);
        this.#text = "";
    }
    *#fail(code) {
        if (this.#state === "open")
            yield { type: "write", bytes: this.close(code) };
        const closed = this.end();
        if (closed)
            yield closed;
    }
    // Return the wire close code on failure. Check the total message limit
    // before accepting any payload, including for continuation frames.
    #start_frame() {
        const h = this.#header;
        const flags = h[0];
        const op = flags & 15;
        const len = h[1] & 127;
        if (flags & RSV || h[1] & MASK)
            return 1002;
        if (op >= CLOSE) {
            if (op > PONG || !(flags & FIN) || len > 125)
                return 1002;
            this.#remaining = len;
            return;
        }
        if (op > BINARY)
            return 1002;
        if ((op === CONTINUATION) !== (this.#kind !== 0))
            return 1002;
        if (this.#need === 2 && len >= 126) {
            this.#need = len === 126 ? 4 : 10;
            return;
        }
        const v = new DataView(h.buffer);
        const size = len < 126 ? len : len === 126 ? v.getUint16(2) : Number(v.getBigUint64(2));
        if ((len === 126 && size < 126) || (len === 127 && (size <= 65535 || h[2] >= 128)))
            return 1002;
        if (size > this.#limit - this.#size)
            return 1009;
        if (op)
            this.#kind = op;
        this.#remaining = size;
    }
    #append(chunk, final) {
        this.#size += chunk.length;
        if (this.#kind === TEXT) {
            try {
                this.#text += this.#decoder.decode(chunk, { stream: !final });
            }
            catch {
                return false;
            }
        }
        else {
            if (this.#size > this.#binary.length) {
                const capacity = Math.min(this.#limit, Math.max(256, this.#size, 2 * this.#binary.length));
                const buffer = new Uint8Array(capacity);
                buffer.set(this.#binary);
                this.#binary = buffer;
            }
            this.#binary.set(chunk, this.#size - chunk.length);
        }
        return true;
    }
    *receive(bytes) {
        let i = 0;
        if (this.#state === "connecting") {
            while (i < bytes.length) {
                const h = this.#http;
                h[this.#used++] = bytes[i++];
                const n = this.#used;
                if (n >= 4 && h[n - 4] === 13 && h[n - 3] === 10 && h[n - 2] === 13 && h[n - 1] === 10) {
                    const protocol = upgrade(h.subarray(0, n), this.#accept, this.#protocols);
                    if (protocol === undefined)
                        return yield* this.#fail(1002);
                    this.#http = new Uint8Array(0);
                    this.#used = 0;
                    this.#state = "open";
                    yield { type: "open", protocol };
                    break;
                }
                if (n === h.length)
                    return yield* this.#fail(1002);
            }
        }
        while (i < bytes.length && this.#state !== "closed") {
            const h = this.#header;
            if (this.#used < this.#need) {
                const take = Math.min(this.#need - this.#used, bytes.length - i);
                h.set(bytes.subarray(i, i + take), this.#used);
                i += take;
                this.#used += take;
                if (this.#used < this.#need)
                    return;
                const error = this.#start_frame();
                if (error)
                    return yield* this.#fail(error);
                if (this.#used < this.#need)
                    continue;
            }
            const op = h[0] & 15;
            const take = Math.min(this.#remaining, bytes.length - i);
            const chunk = bytes.subarray(i, i + take);
            i += take;
            if (op >= CLOSE)
                this.#control.set(chunk, (h[1] & 127) - this.#remaining);
            this.#remaining -= take;
            const final = !!(h[0] & FIN) && !this.#remaining;
            if (op < CLOSE && !this.#append(chunk, final))
                return yield* this.#fail(1007);
            if (this.#remaining)
                return;
            this.#used = 0;
            this.#need = 2;
            if (!final)
                continue;
            const payload = this.#control.subarray(0, h[1] & 127);
            if (op === CLOSE) {
                if (payload.length === 1)
                    return yield* this.#fail(1002);
                const code = payload.length ? new DataView(payload.buffer).getUint16(0) : 1005;
                if (payload.length && !valid_code(code))
                    return yield* this.#fail(1002);
                let reason = "";
                try {
                    reason = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(payload.subarray(2));
                }
                catch {
                    return yield* this.#fail(1007);
                }
                const reply = this.#state === "open";
                this.#release();
                if (reply)
                    yield { type: "write", bytes: frame(CLOSE, payload) };
                yield { type: "close", code, reason, failed: false };
                return;
            }
            if (op === PING)
                yield { type: "write", bytes: frame(PONG, payload) };
            if (op >= CLOSE)
                continue;
            const data = this.#kind === TEXT ? this.#text : this.#binary.subarray(0, this.#size);
            this.#kind = 0;
            this.#text = "";
            this.#binary = new Uint8Array(0);
            this.#size = 0;
            if (this.#state === "open")
                yield { type: "message", data };
        }
    }
}
