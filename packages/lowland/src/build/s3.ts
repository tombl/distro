// SPDX-License-Identifier: MIT

import { AwsV4Signer } from "aws4fetch";
import { attempts, platform } from "./platform.ts";
import { http_reader, if_found, type Store } from "./store.ts";
import { type Hash, check_hash } from "./tree.ts";

const VARIABLES = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_ENDPOINT_URL"];

/**
 * A store in a bucket, `s3://bucket` or a directory in one, `s3://bucket/path`.
 * It has the layout that `httpStore()` reads, so a bucket with a public address
 * can be read there without a key. Works with any service that has S3's API,
 * and reads `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_ENDPOINT_URL`
 * from the environment.
 */
export function s3Store(url: string | URL): Store {
  const { protocol, hostname: bucket, pathname } = new URL(url);
  if (protocol !== "s3:" || !bucket) throw new TypeError(`expected s3://bucket, got ${url}`);
  const { process } = globalThis as { process?: { env: Record<string, string | undefined> } };
  const [id, secret, endpoint] = VARIABLES.map((name) => process?.env[name] ?? "");
  if (!id || !secret || !endpoint)
    throw new Error(
      `set ${VARIABLES.filter((name) => !process?.env[name]).join(", ")} to use s3://${bucket}`,
    );
  const base = new URL(`${endpoint}/${bucket}/${pathname}/`.replace(/(?<!:)\/+/g, "/"));

  /** A fetch() that signs each request, and with it the hash of what it sends. */
  const signed =
    (method: string, body?: Blob, hash?: Hash): typeof fetch =>
    async (input, init) => {
      const signer = new AwsV4Signer({
        method,
        url: String(input),
        headers: hash ? { "X-Amz-Content-Sha256": hash } : {},
        accessKeyId: id,
        secretAccessKey: secret,
        service: "s3",
      });
      const { url, headers } = await signer.sign();
      return fetch(url, { ...init, method, headers, body });
    };
  const write = async (path: string, body: Blob, hash: Hash) => {
    await attempts(new URL(path, base), undefined, signed("PUT", body, hash), "PUT");
  };

  return {
    writable: true,
    ...http_reader(base, signed("GET")),
    async put(blob, hash) {
      const actual = await platform.sha256_blob(blob);
      if (hash !== undefined && actual !== hash)
        throw new Error(`expected an object with hash ${hash}, got ${actual}`);
      const path = `objects/${actual}`;
      const head = attempts(new URL(path, base), undefined, signed("HEAD"), "HEAD");
      if (!(await if_found(head))) await write(path, blob, actual);
      return actual;
    },
    async putRef(key, hash) {
      check_hash(key, "key");
      check_hash(hash);
      const body = new Blob([`${hash}\n`]);
      await write(`refs/${key}`, body, await platform.sha256_blob(body));
    },
  };
}
