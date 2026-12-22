// SPDX-License-Identifier: MIT

export function collect(stream: ReadableStream<Uint8Array>) {
  return new Response(stream).bytes();
}
