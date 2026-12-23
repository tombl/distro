// SPDX-License-Identifier: MIT
// What apk prints, as data.
export interface Entry {
  name: string;
  version: string;
  description?: string;
  "installed-size"?: number;
  status?: string[];
}
export interface Package {
  name: string;
  /** What is installed, if anything. */
  installed?: string;
  /** What an install or update would bring. */
  version: string;
  description: string;
  size: number;
  update: boolean;
}

/** One package per name, from every version apk knows and the ones it would update. */
export function packages(entries: Entry[], updates: Pick<Entry, "name" | "version">[]) {
  const all = new Map<string, Package>();
  const newer = new Map(updates.map(({ name, version }) => [name, version]));
  for (const entry of entries) {
    const { name, version } = entry;
    const here = entry.status?.includes("installed");
    const known = all.get(name);
    const wanted = newer.get(name);
    const item = known ?? { name, version, description: "", size: 0, update: !!wanted };
    if (here) item.installed = version;
    // Describe the version on offer, or the only one there is.
    if (!known || (wanted ? version === wanted : here)) {
      item.version = version;
      // A recipe without a description repeats its name. That tells nobody anything.
      item.description = entry.description === name ? "" : (entry.description ?? "");
      item.size = entry["installed-size"] ?? 0;
    }
    all.set(name, item);
  }
  return all;
}

export function size(bytes: number) {
  if (bytes < 1e6) return Math.max(1, Math.round(bytes / 1e3)) + " kB";
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + " MB";
}
export function bytes(text: string) {
  return parseFloat(text) * (text.endsWith("MB") ? 1e6 : 1e3);
}

/** Dependencies can name a version, or a conflict that installs nothing. */
export function names(depends: string[] = []) {
  return [
    ...new Set(depends.filter((d) => !d.startsWith("!")).map((d) => d.replace(/[<>=~].*/, ""))),
  ];
}

/** The steps that apk printed, such as "(1/2) Installing git (2.55.0-r0)". */
export function steps(output: string) {
  return [...output.matchAll(/^\(\s*\d+\/\d+\) (\w+) (\S+) \(/gm)].map(([, verb, name]) => ({
    verb: verb!,
    name: name!,
  }));
}

/** Progress lines share the stream with messages. Split them back apart. */
export function reader(progress: (done: number, total: number) => void) {
  let rest = "";
  let text = "";
  let status: number | undefined;
  return {
    push(chunk: string) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const step = /^(\d+)\/(\d+)( \w+)?$/.exec(line);
        const exit = /^exit (\d+)$/.exec(line);
        if (step) progress(Number(step[1]), Number(step[2]));
        else if (exit) status = Number(exit[1]);
        else if (line) text += line + "\n";
      }
    },
    /** A stream that stopped before its status did not succeed. */
    end: () => ({ text, ok: status === 0 }),
  };
}

/** The reason that apk gave, without its prefix. */
export function reason(output: string) {
  const at = output.search(/^ERROR: /m);
  if (at < 0) return "";
  const [first, ...more] = output.slice(at + 7).split("\n");
  // "unable to select packages:" explains itself on the lines below.
  return first!.endsWith(":") ? first + " " + (more[0] ?? "").trim() : first!;
}
