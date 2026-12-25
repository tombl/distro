On an installed system, `apk upgrade` of `lowland-boot` crashed the machine, and whatever wasn't on the disk yet was lost. This keeps the machine running until the user reloads the page.

**Cause.** An installed system runs its page from `/boot` on its own disk, through the site's service worker. For every program that a guest starts, the page loads `machine/worker.js` and the six modules it imports from `/boot/static/<build>/`. The upgrade deletes that folder. The service worker then asked the server, which has only the newer build, and the 404 crashed the machine.

**Fix.** The service worker stores a copy of a build's modules in the Cache API, and uses it once the disk no longer has them. The change is in `apps/site/service-worker.js` only. The site always serves that file itself, so systems that are already installed get the fix without an upgrade.

**When is the copy made?** When the service worker first reads each module from the disk. The page reads them at boot, long before anyone can type `apk upgrade`.

**When do installed systems get it?** From the second time they are opened after this is deployed. The first opening downloads the new service worker, but the old one keeps serving until all the site's tabs are closed; a reload isn't enough. An `apk upgrade` during that first opening still crashes the machine, as it does today. The new service worker doesn't take over earlier because a WebKit machine died in a test where it did.

**When are old copies deleted?** When a machine of another build starts its first worker. By then that build has the disk open, and only one page can have it open, so no older build is still running.

**What about two tabs on two builds?** After an upgrade, a second tab loads the new build, but it can't open the disk while the first tab runs. It never starts a machine, so the first tab's copy stays, however many upgrades follow.

**What about Firefox?** Nothing changes. The page always runs live there, from the server, and unregisters the service worker. An installed system on the disk is left alone and doesn't boot, so its running build can't be deleted. I read this from the code and didn't run it.

**Program start time**, 200 runs of `/bin/busybox true` per round, on an installed system in an Amp orb with 4 CPUs and 8 GB. Medians, with the range in brackets:

| | main | this PR |
| --- | --- | --- |
| Chromium | 87.3 ms (81.4–93.9) | 87.0 ms (82.4–99.6) |
| WebKit | 87.8 ms (83.3–96.2) | 86.5 ms (81.7–93.0) |

**Tests.** The Playwright test that installs to disk (`site-live.spec.js`) now also leaves a file unsaved, upgrades `lowland-boot` to a build with other file names, stops the service worker, and runs `sync`. It then reloads, and checks that the new build boots and the file is there. It fails on main. It also fails if the copy is only in a variable. Nothing is new in Nix.
