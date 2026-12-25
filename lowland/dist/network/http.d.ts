/** A parsed HTTP message head: the start line and its header block. */
export interface HttpHead {
    line: string;
    /** Header fields in wire order, before Fetch's Headers canonicalization. */
    raw_headers: readonly (readonly [string, string])[];
    headers: Headers;
}
/**
 * A buffered reader over a byte stream: splits HTTP message heads from the
 * body bytes that follow them.
 */
export declare class ByteReader {
    #private;
    constructor(stream: ReadableStream<Uint8Array>, options?: {
        strictCrlf?: boolean;
    });
    /**
     * Reads a message head, ending at the first blank line. Resolves undefined
     * on a clean end of stream before any byte.
     */
    head(): Promise<HttpHead | undefined>;
    /** Reads through the next LF, returning the line without its CR LF. */
    line(): Promise<string>;
    /** Reads up to `limit` bytes, resolving undefined at the end of stream. */
    take(limit: number): Promise<Uint8Array | undefined>;
    /** Cancels the underlying stream. */
    cancel(reason?: unknown): Promise<void>;
    /** Releases transport ownership and returns bytes already read past the message. */
    detach(): Uint8Array;
}
/** Parses an origin-form HTTP/1.x request line, e.g. `GET /path HTTP/1.1`. */
export declare function parse_request_line(line: string): {
    method: string;
    target: string;
};
/** Parses an HTTP/1.x status line, e.g. `HTTP/1.1 200 OK`. */
export declare function parse_status_line(line: string): {
    status: number;
    text: string;
};
/**
 * The body framing a message head declares: a byte count, chunked transfer
 * encoding, or nothing.
 */
export declare function declared_body(headers: Headers): number | "chunked" | undefined;
/** Validates framing from ordered wire fields before Headers combines them. */
export declare function declared_raw_body(head: HttpHead): number | "chunked" | undefined;
/** Streams exactly `length` body bytes, then ends. */
export declare function fixed_body(reader: ByteReader, length: number): ReadableStream<Uint8Array>;
/** Decodes a chunked transfer coding, discarding any trailer fields. */
export declare function chunked_body(reader: ByteReader): ReadableStream<Uint8Array>;
/** Streams the remaining bytes until the connection ends. */
export declare function eof_body(reader: ByteReader): ReadableStream<Uint8Array>;
/** Applies the chunked transfer coding to a byte stream. */
export declare function chunked_encoder(): TransformStream<Uint8Array, Uint8Array>;
/** Removes connection-scoped headers, including fields named by Connection. */
export declare function strip_hop_by_hop(headers: Headers, additional?: readonly string[]): void;
/** Serializes a start line and headers into the bytes of a message head. */
export declare function serialize_head(line: string, headers: Headers): Uint8Array;
