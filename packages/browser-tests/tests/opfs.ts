import { test as base } from "@playwright/test";

// WebKit disables OPFS in ephemeral contexts. Chromium backs it with RAM
// and a randomized quota that can be smaller than the site's larger custom disks.
export const test = base.extend<{ largeDisk: boolean }>({
  largeDisk: false,
  context: async ({ browserName, context, playwright, baseURL, largeDisk }, use) => {
    if (browserName !== "webkit" && !(browserName === "chromium" && largeDisk)) return use(context);
    const persistent = await playwright[browserName].launchPersistentContext("", { baseURL });
    await use(persistent);
    await persistent.close();
  },
});
export { expect } from "@playwright/test";
