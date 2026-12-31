// SPDX-License-Identifier: MIT

// How to build each program with what its own tests need, which parts its
// suite has, and how to run them and read their results.

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  /** A file in /out to read. Without one, it reads /dev/null. */
  stdin?: string;
  /** Kills the command after so many seconds. */
  limit?: number;
  /** Seconds after which the box itself must have stalled. Defaults to a little over `limit`. */
  patience?: number;
  /** Keeps stderr out of stdout. */
  split?: boolean;
}

export interface Ran {
  /** 137 for a command that was killed. */
  code: number;
  stdout: string;
  stderr: string;
}

/** Where tests run, as an ordinary user: a guest or a native sandbox, with the build at /out. */
export interface Box {
  run(argv: string[], options?: RunOptions): Promise<Ran>;
  /** The text of a file, if there is one. */
  read(path: string): Promise<string | undefined>;
}

export type Status = "PASS" | "FAIL" | "SKIP" | "XFAIL" | "XPASS" | "ERROR";

export interface Run {
  box: Box;
  /** Some of what `parts` gave, one unless the suite has a `batch`. */
  parts: string[];
  /** An empty directory in /tmp, which is also the TMPDIR and HOME of commands. */
  scratch: string;
  /** Seconds that one test may take. */
  limit: number;
  report(test: string, status: Status, log?: string): void;
}

interface Suite {
  /**
   * Builds in the source directory, as a recipe's `build` does and with its
   * options. Natively the program has none of our patches.
   */
  build(guest: boolean): string;
  /** What can run alone. The name of a test starts with its part. */
  parts(box: Box): Promise<string[]>;
  run(run: Run): Promise<void>;
  /** How many parts go together, when starting them costs much. */
  batch?: number;
}

const KILLED = 137;

const lines = (text: string) => text.split("\n").filter(Boolean);

/** The output of a command that has to work. */
async function output(box: Box, argv: string[], options?: RunOptions): Promise<string> {
  const { code, stdout } = await box.run(argv, options);
  if (code !== 0) throw new Error(`${argv.join(" ")} exited with ${code}:\n${stdout}`);
  return stdout;
}

/** The names in a directory. A directory's own ends with a slash. */
const names = async (box: Box, directory: string) =>
  lines(await output(box, ["ls", "-p", directory])).sort();

/** The words of variables in a makefile. */
async function variables(box: Box, directory: string, ...wanted: string[]): Promise<string[]> {
  const values = wanted.map((name) => `$(${name})`).join(" ");
  const print = `--eval=print-words: ; $(info ${values})`;
  const text = await output(box, [
    "make",
    "-s",
    "--no-print-directory",
    "-C",
    directory,
    print,
    "print-words",
  ]);
  return text.split(/\s+/).filter(Boolean);
}

/** Runs tests with Automake's driver, which leaves each result in a .trs file. */
async function automake({ box, parts, scratch, limit, report }: Run, directory: string) {
  // A test that hangs must not take the rest with it.
  const makefile = (await box.read(`${directory}/Makefile`)) ?? "";
  const compilers = [...makefile.matchAll(/^([A-Z_]*LOG_COMPILER) *= *(.*(?:SHELL|PERL).*)$/gm)];
  const { stdout } = await box.run(
    [
      "make",
      "-k",
      "-C",
      directory,
      "check-TESTS",
      `TESTS=${parts.join(" ")}`,
      `TEST_SUITE_LOG=suite-${scratch.split("/").at(-1)}.log`,
      "check_PROGRAMS=",
      "VERBOSE=",
      ...compilers.map(([, name, value]) => `${name}=timeout -s KILL ${limit} ${value}`),
    ],
    { patience: parts.length * limit + 60 },
  );
  for (const part of parts) {
    const base = `${directory}/${part.replace(/\.(sh|pl|xpl)$/, "")}`;
    const result = /^:test-result: ([A-Z]+)/m.exec((await box.read(`${base}.trs`)) ?? "");
    const status = (result?.[1] ?? "ERROR") as Status;
    report(part, status, status === "PASS" ? "" : ((await box.read(`${base}.log`)) ?? stdout));
  }
}

/** A Tcl list's words. A word in braces is taken as it is. */
function tcl_words(text: string): string[] {
  const unescape = (word: string) =>
    word.replace(/\\(.)/g, (_, character: string) => (character === "n" ? "\n" : character));
  const words: string[] = [];
  let at = 0;
  while ((at += /^\s*/.exec(text.slice(at))![0].length) < text.length) {
    const rest = text.slice(at);
    if (rest[0] === "{") {
      let end = 0;
      for (let depth = 0; end < rest.length; end++) {
        if (rest[end] === "\\") end++;
        else if (rest[end] === "{") depth++;
        else if (rest[end] === "}" && --depth === 0) break;
      }
      words.push(rest.slice(1, end));
      at += end + 1;
    } else {
      const [all, quoted, bare] = /^(?:"((?:\\.|[^"\\])*)"|((?:\\.|[^\s\\])+))/.exec(rest)!;
      words.push(unescape(quoted ?? bare!));
      at += all.length;
    }
  }
  return words;
}

/**
 * Runs one of xargs' tests, which are for DejaGnu, without the Tcl that needs.
 * Each is a call: xargs_start RESULT OPTIONS [INPUT] [skip] [COMMAND].
 */
async function xargs({ box, parts: [part], scratch, limit, report }: Run) {
  const test = `/out/${part!.replace(/\.exp$/, "")}`;
  const calls = ((await box.read(`${test}.exp`)) ?? "").match(/^ *xargs_start .*$/gm);
  const [, wanted, options, input = "", errors = "", command = ""] = tcl_words(calls!.at(-1)!);
  const program = "/out/xargs/xargs";
  const ran = await box.run(
    tcl_words(
      command.replace("$XARGSFLAGS", "").replace("$XARGS", program) || `${program} ${options}`,
    ),
    {
      cwd: scratch,
      stdin: input ? `${test.replace(/\/[^/]*\/[^/]*$/, "")}/inputs/${input}` : undefined,
      limit,
      split: true,
    },
  );
  const stderr = ran.stderr.replace(/^.*xargs:/gm, "xargs:");
  const code = { p: 0, f: 1 }[wanted!] ?? Number(wanted);
  const compare = (what: string, got: string | number, want: string | number) =>
    got === want ? [] : [`${what} is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`];
  const wrong = [
    ...compare("the exit status", ran.code, code),
    ...compare("stdout", ran.stdout, (await box.read(`${test}.xo`)) ?? ""),
    ...(errors ? [] : compare("stderr", stderr, (await box.read(`${test}.xe`)) ?? "")),
  ];
  report(part!, wrong.length ? "FAIL" : "PASS", [...wrong, ran.stderr].join("\n"));
}

/** Runs one of BusyBox's scripts, each with many tests. */
async function busybox({ box, parts: [part], scratch, limit, report }: Run) {
  // runtest writes beside the program.
  await output(box, ["cp", "-r", "/out/testsuite", scratch]);
  await output(box, ["ln", "-s", "/out/busybox", "/out/.config", scratch]);
  const ran = await box.run(["./runtest", "-v", part!], { cwd: `${scratch}/testsuite`, limit });
  let log: string[] = [];
  let found = false;
  for (const line of ran.stdout.split("\n")) {
    const result = /^(PASS|FAIL|SKIPPED|UNTESTED): (.*)$/.exec(line);
    if (!result) {
      log.push(line);
      continue;
    }
    const status = result[1] === "PASS" || result[1] === "FAIL" ? result[1] : "SKIP";
    // In a new-style test the log comes first, and then the result.
    report(`${part}: ${result[2]}`, status, log.join("\n"));
    found = true;
    log = [];
  }
  if (ran.code === KILLED) report(`${part}: timed out`, "FAIL", log.join("\n"));
  // Such as when each test needs an option that is off.
  else if (!found) report(`${part}: no test ran`, "SKIP", log.join("\n"));
}

/** Runs one of git's scripts, which report as TAP does, after the output of each test. */
async function git({ box, parts: [part], scratch, limit, report }: Run) {
  const ran = await box.run(["sh", `./${part}.sh`, "-v"], {
    cwd: "/out/t",
    // The tests write beside themselves unless told otherwise.
    env: {
      TEST_OUTPUT_DIRECTORY: scratch,
      TEST_NO_MALLOC_CHECK: "1",
      // Without fork(), maintenance cannot detach. Test 72 would wait
      // forever and prevent the remaining tests in this file from running.
      GIT_SKIP_TESTS: "t7900.72",
    },
    limit,
  });
  let log: string[] = [];
  let count = 0;
  const add = (name: string, status: Status) => {
    report(`${part}: ${name.replaceAll(scratch, "$TMPDIR")}`, status, log.join("\n"));
    log = [];
  };
  for (const line of ran.stdout.split("\n")) {
    const result = /^(not )?ok (\d+) (?:- |# skip )(.*)$/.exec(line);
    if (result) {
      count++;
      const [, not, number, text] = result;
      const [name, known] = text!.split(" # TODO known breakage") as [string, string?];
      // "ok 3 # skip name (missing PREREQUISITE)"
      if (/^ok \d+ # skip /.test(line))
        add(`${number} - ${name.replace(/ \([^()]*\)$/, "")}`, "SKIP");
      else if (known !== undefined) add(`${number} - ${name}`, not ? "XFAIL" : "XPASS");
      else add(`${number} - ${name}`, not ? "FAIL" : "PASS");
    } else if (line.startsWith("1..0 # SKIP")) add("all", "SKIP");
    else log.push(line);
  }
  if (ran.code === KILLED) add("timed out", "FAIL");
  else if (Number(/^1\.\.(\d+)/m.exec(ran.stdout)?.[1]) !== count)
    add("incomplete TAP output", "ERROR");
}

const GNU = "./configure --prefix=/usr --disable-nls";

export const SUITES = {
  bash: {
    build: (guest) =>
      guest
        ? `
    cc -O2 -c bash-clone.c fork-shim.c
    ${GNU} --enable-static-link --without-bash-malloc --with-installed-readline \\
      LOCAL_LIBS="./bash-clone.o ./fork-shim.o" bash_cv_pgrp_pipe=no bash_cv_wexitstatus_offset=8
    make -j"$CORES"
    make recho zecho printenv xcase
    cp recho zecho printenv xcase tests`
        : `
    ${GNU} --enable-static-link --without-bash-malloc
    make -j"$CORES"
    make recho zecho printenv xcase
    cp recho zecho printenv xcase tests`,
    parts: async (box) =>
      (await names(box, "/out/tests")).filter(
        (name) => /^run-(?!(all|minimal|gprof)$)/.test(name) && !name.endsWith("/"),
      ),
    async run({ box, parts: [part], scratch, limit, report }) {
      const tests = "/out/tests";
      // Some use /dev/tty and job control, so each gets a terminal, but writes to a file.
      const ran = await box.run(
        [
          "script",
          "-q",
          "-c",
          `sh ${part} >${scratch}/log 2>&1; echo $? >${scratch}/status`,
          "/dev/null",
        ],
        {
          cwd: tests,
          env: {
            THIS_SH: "/out/bash",
            BUILD_DIR: "/out",
            BASH_TSTOUT: `${scratch}/out`,
            PATH: `${tests}:/usr/bin:/bin:/usr/sbin:/sbin`,
          },
          limit,
        },
      );
      const log = (await box.read(`${scratch}/log`)) ?? "";
      const status = ran.code === KILLED ? KILLED : Number(await box.read(`${scratch}/status`));
      if (!Number.isFinite(status) || status >= 128)
        report(part!, "ERROR", `${log}\nexited with ${status}`);
      // A test that differs prints what "diff" does, and others print advice.
      else report(part!, /^[<>] /m.test(log) ? "FAIL" : "PASS", log);
    },
  },

  busybox: {
    build: (guest) => `
    cp lowland.config changes
    ${guest ? "" : "sed -i /NOMMU/d changes"}
    sed -i 's/^hostprogs-y.*/hostprogs-y := fixdep split-include/' scripts/basic/Makefile
    sed -i 's/^hostprogs-y.*/hostprogs-y := conf/' scripts/kconfig/Makefile
    build() { make -j"$CORES" CC=cc HOSTCC=cc AR=ar SKIP_STRIP=y "$@"; }
    build defconfig >/dev/null
    sed 's/=.*/[= ]/' changes >changed
    grep -v -f changed .config >unchanged
    cat unchanged changes >.config
    build oldconfig </dev/null >/dev/null
    build`,
    parts: async (box) => [
      ...new Set(
        (await names(box, "/out/testsuite"))
          .filter((name) => /(\.tests|\/)$/.test(name))
          .map((name) => name.replace(/(\.tests|\/)$/, "")),
      ),
    ],
    run: busybox,
  },

  coreutils: {
    build: () => `
    FORCE_UNSAFE_CONFIGURE=1 ${GNU} --disable-acl --disable-libcap --without-selinux \\
      --enable-install-program=arch,hostname --enable-no-install-program=stdbuf
    make -j"$CORES" SUBDIRS=.
    make -j"$CORES" SUBDIRS=. check TESTS=`,
    parts: (box) => variables(box, "/out", "TESTS"),
    run: (run) => automake(run, "/out"),
    batch: 6,
  },

  diffutils: {
    build: () => `
    ${GNU}
    make -j"$CORES" SUBDIRS="lib src"
    make -j"$CORES" -C tests check TESTS=`,
    parts: (box) => variables(box, "/out/tests", "TESTS"),
    run: (run) => automake(run, "/out/tests"),
    batch: 6,
  },

  findutils: {
    build: () => `
    sed -i '/^SUBDIRS = /s/ gnulib-tests//' Makefile.in
    ${GNU} --libexecdir=/usr/libexec --localstatedir=/var
    make -j"$CORES" SORT=/usr/bin/sort`,
    // The tests in find/testsuite need DejaGnu, which needs Tcl.
    parts: async (box) => [
      // The only check_PROGRAM, test-sigusr, uses fork() and <error.h>.
      ...(await variables(box, "/out", "TESTS")).filter(
        (name) => name !== "tests/xargs/test-sigusr",
      ),
      ...lines(
        await output(box, ["find", "xargs/testsuite", "-path", "*/xargs.*/*.exp"], { cwd: "/out" }),
      ).sort(),
    ],
    async run(run) {
      const [part] = run.parts;
      await (part!.endsWith(".exp") ? xargs(run) : automake(run, "/out"));
    },
  },

  gawk: {
    build: () => `
    ${GNU} --disable-extensions
    make -j"$CORES"`,
    // What "make check" runs, without C extensions, MPFR and persistent memory,
    // which need dynamic loading, a library we don't link and mmap().
    parts: async (box) =>
      [
        ...new Set(
          await variables(
            box,
            "/out/test",
            "BASIC_TESTS",
            "UNIX_TESTS",
            "GAWK_EXT_TESTS",
            "ARRAYDEBUG_TESTS",
            "CHARSET_TESTS",
            "LOCALE_CHARSET_TESTS",
            "MACHINE_TESTS",
          ),
        ),
      ].sort(),
    async run({ box, parts: [part], limit, report }) {
      const cwd = "/out/test";
      await output(box, ["rm", "-f", `_${part}`], { cwd });
      const ran = await box.run(["make", part!, "AWKPROG=../gawk"], {
        cwd,
        limit,
      });
      // A test that differs leaves its output.
      const different = (await box.read(`${cwd}/_${part}`)) !== undefined;
      if (ran.code >= 128) report(part!, "ERROR", ran.stdout);
      else if (ran.code === 0 && !different) report(part!, "PASS");
      else {
        const { stdout } = await box.run(["diff", "-u", `${part}.ok`, `_${part}`], { cwd });
        report(part!, "FAIL", ran.stdout + stdout);
      }
    },
  },

  git: {
    // Without curl, whose tests need Apache. In a guest, links to git for each of
    // its commands would count as copies.
    build: (guest) => `
    make -j"$CORES" prefix=/usr CC=cc AR=ar CFLAGS="-O2 $CPPFLAGS" LDFLAGS="$LDFLAGS" \\
      SHELL_PATH=/bin/sh PERL_PATH=/usr/bin/perl NO_CURL=1 NO_EXPAT=1 NO_GETTEXT=1 NO_OPENSSL=1 \\
      NO_PERL=1 NO_PYTHON=1 NO_REGEX=1 NO_RUST=1 NO_TCLTK=1 LINK_FUZZ_PROGRAMS= \\
      ${guest ? "NO_MMAP=1 NO_POSIX_GOODIES=1 SKIP_DASHED_BUILT_INS=1" : ""}`,
    parts: async (box) =>
      (await names(box, "/out/t"))
        .filter((name) => /^t\d.*\.sh$/.test(name))
        .map((name) => name.slice(0, -3)),
    run: git,
  },

  grep: {
    build: (): string => SUITES.diffutils.build(),
    parts: (box) => variables(box, "/out/tests", "TESTS"),
    run: (run) => automake(run, "/out/tests"),
    batch: 6,
  },

  jq: {
    build: () => `
    ./configure --prefix=/usr --disable-shared --disable-docs --with-oniguruma=builtin
    make -j"$CORES"`,
    parts: async (box) =>
      (await names(box, "/out/tests")).filter((name) => /(?<!\.)test$/.test(name)),
    async run({ box, parts: [part], limit, report }) {
      const ran = await box.run([`tests/${part}`], { cwd: "/out", limit });
      report(part!, ran.code === 0 ? "PASS" : "FAIL", ran.stdout);
    },
  },

  make: {
    build: () => `
    ${GNU} --without-guile --disable-load --disable-dependency-tracking
    make -j"$CORES"`,
    parts: async (box) =>
      lines(
        await output(box, ["find", ".", "-mindepth", "2", "-maxdepth", "2"], {
          cwd: "/out/tests/scripts",
        }),
      )
        .map((path) => path.slice(2))
        .sort(),
    // The same as "make check", but for the arguments.
    async run({ box, parts: [part], scratch, limit, report }) {
      // It writes where it runs.
      await output(box, ["cp", "-r", "/out/tests", scratch]);
      const cwd = `${scratch}/tests`;
      const ran = await box.run(
        ["perl", "./run_make_tests.pl", "-srcdir", "/out", "-make", "/out/make", part!],
        { cwd, limit },
      );
      // "features/archives ..... ok     (9 passed)", "FAILED (3/4 passed)" or "N/A"
      const line = lines(ran.stdout).find((line) => line.startsWith(`${part} `));
      const status =
        line === undefined
          ? "ERROR"
          : / ok /.test(line)
            ? "PASS"
            : / N\/A/.test(line)
              ? "SKIP"
              : "FAIL";
      if (status === "PASS") return report(part!, status);
      const { stdout } = await box.run(
        ["find", "work", "-path", `work/${part}.diff*`, "-exec", "cat", "{}", "+"],
        { cwd },
      );
      report(part!, status, ran.stdout + stdout);
    },
  },

  sed: {
    build: () => `
    ${GNU}
    make -j"$CORES" SUBDIRS=. dist_man_MANS=
    make -j"$CORES" SUBDIRS=. dist_man_MANS= check TESTS=`,
    parts: (box) => variables(box, "/out", "TESTS"),
    run: (run) => automake(run, "/out"),
    batch: 6,
  },

  tar: {
    build: () => `
    FORCE_UNSAFE_CONFIGURE=1 ${GNU}
    make -j"$CORES"
    make -j"$CORES" -C tests genfile checkseekhole ckmtime atconfig atlocal`,
    parts: async (box) =>
      [
        ...(await output(box, ["sh", "./testsuite", "--list"], { cwd: "/out/tests" })).matchAll(
          /^ *(\d+): /gm,
        ),
      ].map(([, number]) => number!),
    async run({ box, parts, scratch, limit, report }) {
      // The suite finds the program from where it runs, and writes there.
      await output(box, ["cp", "-r", "/out/tests", scratch]);
      await output(box, ["ln", "-s", "/out/src", "/out/build-aux", scratch]);
      const cwd = `${scratch}/tests`;
      const { stdout } = await box.run(["sh", "./testsuite", ...parts], {
        cwd,
        patience: parts.length * limit + 60,
      });
      const log = (await box.read(`${cwd}/testsuite.log`)) ?? "";
      // It tests whichever tar comes first in the PATH if that fails.
      if (!log.includes("tar (GNU tar) 1")) throw new Error(`it isn't GNU tar:\n${stdout}${log}`);
      for (const part of parts) {
        const found = new RegExp(
          `^ *${part}: (.*\\S) +(ok|skipped|FAILED|expected failure|UNEXPECTED PASS)( \\(.*\\))?$`,
          "m",
        ).exec(stdout);
        const status = {
          ok: "PASS",
          skipped: "SKIP",
          FAILED: "FAIL",
          "expected failure": "XFAIL",
          "UNEXPECTED PASS": "XPASS",
        }[found?.[2] ?? ""] as Status | undefined;
        report(
          found ? `${part} ${found[1]}` : part,
          status ?? "ERROR",
          status === "PASS"
            ? ""
            : ((await box.read(`${cwd}/testsuite.dir/${part.padStart(3, "0")}/testsuite.log`)) ??
                stdout),
        );
      }
    },
    batch: 6,
  },
} satisfies Record<string, Suite>;

export type Program = keyof typeof SUITES;
export const PROGRAMS = Object.keys(SUITES) as Program[];
export const suite = (program: Program): Suite => SUITES[program];

/**
 * The compiler and its headers aren't there when the tests run. Without what
 * these files say, make doesn't miss them, and has nothing to build again.
 */
const FORGET_HEADERS = `
    find . \\( -name '*.Po' -o -name '*.Plo' \\) -exec truncate -s 0 {} +`;

/** The command that builds a program and its tests' helpers in its source directory. */
export const build_command = (program: Program, guest: boolean) => [
  "sh",
  "-e",
  "-c",
  suite(program).build(guest) + FORGET_HEADERS,
];
