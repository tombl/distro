import { hello } from "./hello.mjs";

const { status, stdout, stderr } = await hello(process.argv[2] ?? "public/hello.erofs");
process.stdout.write(stdout);
process.stderr.write(stderr);
process.exitCode = status.success ? 0 : 1;
