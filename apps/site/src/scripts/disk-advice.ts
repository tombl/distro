// SPDX-License-Identifier: MIT
// What the installer may do depends only on what the browser answered. The
// device decides nothing here except which words describe it.

export type Verdict =
  // The disk has room.
  | "fits"
  // It doesn't, or this session has no disk to install to.
  | "full"
  | "blocked"
  | "busy"
  | "occupied"
  | "offline"
  // The browser promised to keep the disk, didn't, or has no such promise.
  | "kept"
  | "refused"
  | "unknown";

export function keep_verdict(answer: boolean | undefined): Verdict {
  return answer === undefined ? "unknown" : answer ? "kept" : "refused";
}

export type Place = "ios" | "mac-safari" | "firefox" | "app" | "other";

export function place(agent: string, touch_points: number, standalone: boolean): Place {
  if (standalone) return "app";
  // An iPad calls itself a Mac, but no Mac has a touchscreen.
  if (/iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && touch_points > 1)) return "ios";
  if (/Firefox\//.test(agent)) return "firefox";
  if (/Macintosh/.test(agent) && /Version\/\S+ Safari\//.test(agent)) return "mac-safari";
  return "other";
}

const private_window = "If this is a private window, open Lowland in an ordinary one instead.";

export function advice(verdict: Verdict, where: Place, can_prompt = false): string {
  switch (verdict) {
    case "full":
      return `There isn’t enough browser storage for a disk, which needs at least 80 MiB. ${private_window} Otherwise, free some space on this device and reload.`;
    case "blocked":
      return `This browser won’t let Lowland store a disk. ${private_window} Otherwise, check that it allows this site to save data.`;
    case "busy":
      return "Lowland’s disk is in use in another tab or window. Close that one, then reload this one.";
    case "occupied":
      return "This browser already stores a disk that Lowland can’t identify, so it won’t be overwritten.";
    case "offline":
      return "Lowland was started with the disk offline. Open it normally to install.";
    case "refused":
      break;
    default:
      return "";
  }
  const risk = "Your browser may delete the disk later, for example if space runs low.";
  if (where === "app") return `${risk} You can still install. Keep copies of anything important.`;
  if (can_prompt) return `${risk} It is more likely to keep it if you add Lowland as an app.`;
  switch (where) {
    // These keep an app's storage apart from the browser's, so install there.
    case "ios":
      return `${risk} To avoid that, choose Share, then Add to Home Screen. Open Lowland from its new icon and install it there.`;
    case "mac-safari":
      return `${risk} To avoid that, choose File, then Add to Dock. Open Lowland from the Dock and install it there.`;
    case "firefox":
      return `${risk} To avoid that, allow persistent storage for this site from the address bar.`;
    default:
      return `${risk} If your browser’s menu can install Lowland as an app, that makes it more likely to keep the disk.`;
  }
}
