// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, exec, file, merge, tree } from "../../../build/index.ts";
import { lib, postgresql } from "../../index.ts";

const env = { PGDATA: "/data/db", PGHOST: "/tmp", PGUSER: "postgres", HOME: "/tmp" };
const as_postgres = ["setuidgid", "postgres"];
const psql = [...as_postgres, "psql", "-XAt"];

/** Boots a guest with an empty database cluster, whose server runs, and `more` files. */
async function database(t: TestContext, more: Artifact = tree({})) {
  const { options } = await fixture(t);
  const guest = await boot(t, merge(postgresql(), more), options, { cpus: 2 });
  await guest.sh(`
    ip link set lo up
    mkdir -p /etc /data
    echo postgres:x:70:70::/tmp:/bin/sh > /etc/passwd
    echo postgres:x:70: > /etc/group
    echo 127.0.0.1 localhost > /etc/hosts
    chown postgres /data
  `);
  const run = async (argv: readonly string[]) => {
    const { status, stdout, stderr } = await guest.run([...as_postgres, ...argv], { env });
    const text = new TextDecoder();
    return { code: status.code, output: text.decode(stdout), errors: text.decode(stderr) };
  };
  const must = async (...argv: string[]) => {
    const { code, output, errors } = await run(argv);
    assert.equal(code, 0, `${argv.join(" ")}\n${output}${errors}`);
    return output;
  };
  await must(..."initdb -A trust -E UTF8 --locale=C".split(" "));
  await must("sh", "-c", `echo "unix_socket_directories = '/tmp'" >> $PGDATA/postgresql.conf`);
  const start = () =>
    must("sh", "-c", "pg_ctl -w -l /data/log start || { cat /data/log; exit 1; }");
  await start();
  return {
    guest,
    run,
    must,
    start,
    stop: (mode: string) => must("pg_ctl", "-w", "-m", mode, "stop"),
    /** Each statement's result, from a connection of its own. */
    sql: async (...statements: string[]) =>
      (await must("psql", "-XAt", ...statements.flatMap((sql) => ["-c", sql]))).trimEnd(),
    /** A client that stays connected. */
    async connect(...args: string[]) {
      const child = await guest.spawn([...psql, ...args], { env, stdio: ["pipe", "pipe", "null"] });
      const input = child.stdin.getWriter();
      const output = child.stdout.getReader();
      const text = new TextDecoder();
      return {
        /** Runs SQL and returns what it shows, without errors. */
        async query(sql: string) {
          await input.write(new TextEncoder().encode(`${sql}\n\\echo =end=\n`));
          let shown = "";
          while (!shown.endsWith("=end=\n")) {
            const { value, done } = await output.read();
            assert.ok(!done, `psql ended after ${sql}\n${shown}`);
            shown += text.decode(value, { stream: true });
          }
          return shown.slice(0, -"=end=\n".length).trimEnd();
        },
        async close() {
          await input.close();
          assert.equal((await child.status).code, 0);
        },
      };
    },
  };
}

test("several clients are connected at once", async (t) => {
  const { connect, sql, guest } = await database(t);
  await sql("create table seen(who text)");
  const first = await connect();
  const second = await connect("-h", "127.0.0.1");
  const third = await connect();
  const pids = await Promise.all(
    [first, second, third].map(({ query }) => query("select pg_backend_pid();")),
  );
  assert.equal(new Set(pids).size, 3);
  const connected = "select count(*) from pg_stat_activity where backend_type = 'client backend'";
  assert.equal(await sql(connected), "4");
  // All of them are threads of the one server.
  assert.equal(
    await guest.sh("pidof postgres"),
    await guest.sh("head -n 1 /data/db/postmaster.pid"),
  );

  // Nobody sees what a transaction does before it commits.
  await first.query("begin; insert into seen values ('first');");
  assert.equal(await second.query("select count(*) from seen;"), "0");
  await first.query("commit;");
  assert.equal(await second.query("select * from seen;"), "first");

  // Settings and temporary tables belong to a session.
  await first.query("set search_path = nowhere; create temp table mine(a int);");
  assert.equal(await third.query("show search_path;"), '"$user", public');
  assert.equal(await third.query("select to_regclass('mine') is null;"), "t");

  // A session that fails, is told to end or leaves doesn't take others along.
  await second.query("select 1/0;");
  assert.equal(await second.query("select 'still here';"), "still here");
  await third.close();
  assert.equal(await sql(`select pg_terminate_backend(${pids[0]}, 5000)`), "t");
  assert.equal(await second.query(`${connected};`), "1");
  await second.close();
  assert.equal(await sql(connected), "1");
});

test("SQL, PL/pgSQL, text search, encodings and parallel queries", async (t) => {
  const { sql, run } = await database(t);
  await sql(`
    create function fib(n int) returns numeric language plpgsql as $$
    declare a numeric := 0; b numeric := 1;
    begin
      for i in 1..n loop select b, a + b into a, b; end loop;
      return a;
    end $$`);
  assert.equal(await sql("select fib(200)"), "280571172992510140037611932413038677189525");
  assert.equal(
    await sql(`
      with recursive t(n) as (select 1 union all select n + 1 from t where n < 5)
      select json_agg(n order by n desc) from t`),
    "[5, 4, 3, 2, 1]",
  );
  assert.equal(
    await sql("select to_tsvector('english', 'The rats were running')"),
    "'rat':2 'run':4",
  );
  assert.equal(await sql("select convert_to('é€', 'WIN1252')"), "\\xe980");
  assert.equal(
    await sql("select 0.1::float8 + 0.2::float8, 2^62::numeric"),
    "0.30000000000000004|4611686018427387904",
  );

  await sql("create table numbers as select generate_series(1, 200000) n", "analyze numbers");
  const parallel = [
    "set parallel_setup_cost = 0",
    "set parallel_tuple_cost = 0",
    "set min_parallel_table_scan_size = 0",
  ];
  const plan = "explain (analyze, costs off, timing off, buffers off, summary off)";
  const sum = "select sum(n) from numbers";
  assert.match(await sql(...parallel, `${plan} ${sum}`), /Workers Launched: 2/);
  assert.match(await sql(...parallel, sum), /\n20000100000$/);

  // The engine's stack doesn't overflow, which would end the server.
  for (const deep of [
    "select json(repeat('[', 100000))",
    "do $$ begin execute 'select ' || repeat('1+', 100000) || '1'; end $$",
  ]) {
    const { code, errors } = await run(["psql", "-Xc", deep]);
    assert.equal(code, 1);
    assert.match(errors, /stack depth limit exceeded/);
  }
  assert.equal(await sql(sum), "20000100000");
});

test("queries stop, and what was committed survives a crash", async (t) => {
  const { connect, must, run, sql, start, stop } = await database(t);
  const timeout = await run([
    "psql",
    "-Xc",
    "set statement_timeout = 100",
    "-c",
    "select pg_sleep(60)",
  ]);
  assert.match(timeout.errors, /canceling statement due to statement timeout/);
  const sleeper = await connect();
  const pid = await sleeper.query("select pg_backend_pid();");
  const sleeping = sleeper.query("select pg_sleep(60);");
  const waits = `select count(*) from pg_stat_activity where pid = ${pid} and wait_event = 'PgSleep'`;
  while ((await sql(waits)) !== "1") t.signal.throwIfAborted();
  assert.equal(await sql(`select pg_cancel_backend(${pid})`), "t");
  assert.equal(await sleeping, "");
  await sleeper.close();

  // Clients that change the same rows at once lose no update.
  await must("pgbench", "-i", "-q", "postgres");
  const report = await must(..."pgbench -c 4 -j 2 -t 100 postgres".split(" "));
  assert.match(report, /actually processed: 400\/400/);
  const totals = `
    select (select sum(abalance) from pgbench_accounts) = (select sum(delta) from pgbench_history)
      and (select sum(bbalance) from pgbench_branches) = (select sum(delta) from pgbench_history)
      and (select sum(tbalance) from pgbench_tellers) = (select sum(delta) from pgbench_history)
      and (select count(*) from pgbench_history) = 400`;
  assert.equal(await sql(totals), "t");
  await stop("immediate");
  await start();
  assert.equal(await sql(totals), "t");
  await stop("fast");
  await start();
  assert.equal(await sql(totals), "t");
  await stop("smart");

  // There are no processes to fall back to.
  const refused = await run(["postgres", "-c", "multithreaded=off"]);
  assert.equal(refused.code, 1);
  assert.match(refused.errors, /multithreaded/);
});

const CLIENT = `
#include <libpq-fe.h>
#include <stdio.h>

int main(void) {
  const char *values[] = {"41"};
  PGconn *db = PQconnectdb("host=127.0.0.1");
  PGresult *result = PQexecParams(db, "select $1::int + 1", 1, NULL, values, NULL, NULL, 0);
  if (PQresultStatus(result) != PGRES_TUPLES_OK) {
    fputs(PQerrorMessage(db), stderr);
    return 1;
  }
  puts(PQgetvalue(result, 0, 0));
  PQclear(result);
  PQfinish(db);
  return 0;
}
`;

test("a program links with libpq and connects", async (t) => {
  const client = exec({
    label: "libpq client",
    root: merge(lib.seed, postgresql().dev, tree({ "/client.c": file(CLIENT) })),
    env: lib.BUILD_ENV,
    argv: "cc -Wall -Werror -o /out /client.c -lpq -lpgcommon -lpgport -lm".split(" "),
  });
  const { must } = await database(t, tree({ "/usr/bin/client": client }));
  assert.equal(await must("client"), "42\n");
});
