// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot_server, crowd, reader, type Server } from "../../../../test/pkgs/network.ts";
import { busybox, lib, mosquitto } from "../../index.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const string = (text: string) => {
  const bytes = encoder.encode(text);
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
};

/** An MQTT 3.1.1 client. */
async function connect(guest: Server, name: string, login?: [user: string, password: string]) {
  const connection = await guest.connect(1883);
  const source = reader(connection);
  const writer = connection.writable.getWriter();
  const send = (header: number, body: number[] | Uint8Array) => {
    const length =
      body.length < 128 ? [body.length] : [(body.length & 127) | 128, body.length >> 7];
    return writer.write(Uint8Array.from([header, ...length, ...body]));
  };
  const receive = async () => {
    const header = (await source.bytes(1))[0]!;
    let length = 0;
    for (let shift = 0, more = true; more; shift += 7) {
      const byte = (await source.bytes(1))[0]!;
      length |= (byte & 127) << shift;
      more = byte >= 128;
    }
    return { header, body: await source.bytes(length) };
  };
  const flags = login ? 0xc2 : 0x02;
  await send(0x10, [
    ...string("MQTT"),
    4,
    flags,
    0,
    60,
    ...string(name),
    ...(login ?? []).flatMap(string),
  ]);
  const { header, body } = await receive();
  assert.equal(header, 0x20);
  if (body[1] !== 0) throw new Error(`refused with ${body[1]}`);
  let id = 0;
  return {
    async subscribe(topic: string) {
      await send(0x82, [0, ++id, ...string(topic), 1]);
      const { header, body } = await receive();
      assert.deepEqual([header, ...body], [0x90, 0, id, 1]);
    },
    /** With QoS 1, or 0 to have no acknowledgement to read. */
    publish: (topic: string, message: string, { qos = 0, retain = false } = {}) =>
      send(0x30 | (qos << 1) | Number(retain), [
        ...string(topic),
        ...(qos ? [0, ++id] : []),
        ...encoder.encode(message),
      ]),
    receive,
    async message() {
      const { header, body } = await receive();
      assert.equal(header >> 4, 3);
      const topic = 2 + ((body[0]! << 8) | body[1]!);
      const qos = (header >> 1) & 3;
      if (qos) await send(0x40, body.slice(topic, topic + 2));
      return [
        decoder.decode(body.slice(2, topic)),
        decoder.decode(body.slice(topic + (qos ? 2 : 0))),
      ];
    },
    close: () => writer.close(),
  };
}

async function start(t: TestContext, config: string) {
  const { options } = await fixture(t);
  const guest = await boot_server(t, lib.install(busybox(), mosquitto()), options);
  await guest.fs.writeTextFile("/tmp/mosquitto.conf", `listener 1883\n${config}`);
  const serve = async () => {
    return guest.serve(["mosquitto", "-c", "/tmp/mosquitto.conf"], 1883);
  };
  return { guest, serve };
}

test("mosquitto passes messages on, checks passwords and keeps its state", async (t) => {
  const { guest, serve } = await start(
    t,
    "password_file /tmp/passwords\npersistence true\npersistence_location /tmp/\n",
  );
  // The server gives up root before it reads this, and only its owner may.
  await guest.sh(
    "mosquitto_passwd -b -c /tmp/passwords ann secret 2>&1; chown nobody /tmp/passwords",
  );
  const server = await serve();
  await assert.rejects(connect(guest, "nobody"), /refused with 5/);
  await assert.rejects(connect(guest, "wrong", ["ann", "guess"]), /refused with 5/);

  const login: [string, string] = ["ann", "secret"];
  const page = await connect(guest, "page", login);
  await page.subscribe("from/+");
  const args = ["-u", "ann", "-P", "secret", "-q", "1"];
  await guest.text(["mosquitto_pub", ...args, "-t", "from/guest", "-m", "hello"]);
  assert.deepEqual(await page.message(), ["from/guest", "hello"]);

  const heard = guest.text(["mosquitto_sub", ...args, "-t", "to/guest", "-C", "1", "-W", "30"]);
  // A retained message arrives however late mosquitto_sub subscribes.
  await page.publish("to/guest", "kept", { qos: 1, retain: true });
  assert.equal((await page.receive()).header, 0x40);
  assert.equal(await heard, "kept\n");

  server.kill("SIGTERM");
  assert.equal((await server.status).code, 0);
  await serve();
  const later = await connect(guest, "later", login);
  await later.subscribe("to/guest");
  assert.deepEqual(await later.message(), ["to/guest", "kept"]);

  // As a daemon: the command ends, and the server goes on.
  assert.equal((await guest.run(["mosquitto", "-d", "-p", "1884"])).status.code, 0);
  await guest.sh("until mosquitto_pub -p 1884 -t up -m yes 2>/dev/null; do sleep 0.1; done");
});

test("mosquitto serves 50 clients at once", async (t) => {
  const { guest, serve } = await start(t, "allow_anonymous true\nmax_queued_messages 0\n");
  await serve();
  const time = await crowd(50, async (id, meet) => {
    const client = await connect(guest, `client${id}`);
    await client.subscribe("all");
    await meet();
    // Everyone hears everyone: 50 clients, 10 messages, 50 deliveries of each.
    const sent = (async () => {
      for (let i = 0; i < 10; i++) await client.publish("all", `${id}/${i}`);
    })();
    const heard = new Set<string>();
    while (heard.size < 500) heard.add((await client.message())[1]!);
    await sent;
    await client.close();
  });
  t.diagnostic(`25000 deliveries in ${Math.round(time)} ms`);
});
