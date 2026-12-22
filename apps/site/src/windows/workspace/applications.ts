// SPDX-License-Identifier: MIT
import { palette } from "../palette.js";
import type { Entry, Presenter } from "../commands.js";

const endpoint = "/cgi-bin/applications";
const terminal = "land.low.Terminal";

// The guest falls back to the home folder if the directory has gone.
export async function start(id: string, address: string, directory = "") {
  const failure = document.getElementById("failure")!;
  failure.textContent = "";
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      body: [address, id, directory, ""].join("\n"),
    });
    if (!response.ok || (await response.text()).trim() !== "started")
      throw Error("Could not start " + id);
  } catch (error) {
    failure.textContent = (error as Error).message;
  }
}

export function shell(address: string, directory?: string) {
  return start(terminal, address, directory);
}

type Application = Entry & { id: string };
// Remember the last list so the menu opens complete and doesn't shift.
let known: Application[] = [];
async function installed() {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw new Error("Cannot list applications");
  const apps: Application[] = [];
  for (const line of (await response.text()).split("\n")) {
    const [id, label, icon] = line.split("\t");
    // Applications are the outermost step on every path.
    if (id && label) apps.push({ id, label, icon, source: "Applications", scope: Infinity });
  }
  return (known = apps.sort((a, b) => a.label.localeCompare(b.label)));
}
void installed().catch(console.warn);

// Only the presenting workspace lists installed apps. A nested workspace
// contributes its regular view commands through the same session as any app.
export function menu(address: () => string): Presenter {
  return async (items, from) => {
    const before = known;
    const latest = installed()
      .then((apps) => {
        // Keep the entries already on screen, so the selection stays put.
        const same = (app: Application) =>
          before.find(
            ({ id, label, icon }) => id === app.id && label === app.label && icon === app.icon,
          );
        return [...items, ...(known = apps.map((app) => same(app) ?? app))];
      })
      .catch((error) => {
        console.warn(error);
        return undefined;
      });
    const choice = await palette<Entry | Application>([...items, ...before], from, latest);
    if (!choice || !("id" in choice)) return choice;
    void start(choice.id, address());
    return undefined;
  };
}
