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

async function installed() {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw new Error("Cannot list applications");
  const apps = [];
  for (const line of (await response.text()).split("\n")) {
    const [id, label, icon] = line.split("\t");
    if (!id || !label || id === terminal) continue;
    apps.push({ id, label, icon, source: "Applications" });
  }
  return apps.sort((a, b) => a.label.localeCompare(b.label));
}

// Only the presenting workspace lists installed apps. A nested workspace
// contributes its regular view commands through the same session as any app.
export function menu(address: () => string): Presenter {
  return async (items: Entry[]) => {
    const entries = [...items, { source: "Applications", label: "Terminal", icon: "terminal" }];
    const ids = [terminal];
    const more = installed()
      .then((apps) => {
        for (const app of apps) ids.push(app.id);
        return apps;
      })
      .catch((error) => {
        console.warn(error);
        return [];
      });
    const selected = await palette(entries, more);
    if (selected == null || selected < items.length) return selected;
    const id = ids[selected - items.length]!;
    void start(id, address());
    return undefined;
  };
}
