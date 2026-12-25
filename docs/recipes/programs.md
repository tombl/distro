# Programs

These continue from the `guest` in the [package's README](../../packages/lowland/README.md#usage).

## Run a program and read its output

```js
const result = await guest.run(["ls", "/"]);
console.log(result.status); // { success: true, code: 0, signal: null }
console.log(new TextDecoder().decode(result.stdout));
```

A program that fails doesn't reject, so check `status.success`. One that isn't
there rejects with a `SystemError` whose `code` is `"ENOENT"`. There is no shell:
for pipes and globs, run `["sh", "-c", "ls *.txt | wc -l"]`.

## Give it a directory and variables

```js
const result = await guest.run(["sh", "-c", "echo $GREETING from $PWD"], {
  cwd: "/tmp",
  env: { GREETING: "hello" },
});
console.log(new TextDecoder().decode(result.stdout)); // hello from /tmp
```

## Give it input and stream its output

```js
const child = await guest.exec(["tr", "a-z", "A-Z"]);
const output = new Response(child.stdout).text();

const writer = child.stdin.getWriter();
await writer.write(new TextEncoder().encode("shout\n"));
await writer.close();

console.log(await output); // SHOUT
console.log(await child.status);
```

Start to read before you close the input. A program whose output is full stops
reading.

## Stop a program after a second

```js
try {
  await guest.run(["sleep", "30"], { signal: AbortSignal.timeout(1000) });
} catch (error) {
  console.log(error.name); // TimeoutError
}
```

To stop everything at once, close the machine.
