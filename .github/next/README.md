# CI for packages built by lowland/build

GitHub doesn't read this directory. `ci.yml` replaces the workflow of the
same name once every package is a recipe, and `cache-maintenance.yml` runs
daily beside it.

```text
bootstrap ─┬─────────────► build (8 shards at most) ─┐
plan ──────┘                                         ├─► collect ─► publish-cache (main)
                                                     │      │
unit, npm-packages                                   │      ├─► kernel-probes ─┐
                                                     │      ├─► guest-tests    ├─► deploy-site
           (skipped if nothing has changed) ─────────┘      ├─► package-tests  │   publish-release
                                                            ├─► packed-package │
                                                            ├─► site-tests     │
                                                            └─► browser-tests ─┘
```

## Where things are kept

| What | Where | Written by | Lifetime |
| --- | --- | --- | --- |
| Finished builds from main | R2, `https://cache.low.land/` | `publish-cache` on main | 30 days after main last used it, or forever for a release |
| A pull request's own builds | Actions cache, `store-pr-<number>-<digest>-<run>` | `collect` | 7 days unused, or until it closes |
| Compiler caches | Actions cache, `scratch-main-<shard>-<run>` and `scratch-pr-<number>-<shard>-<run>` | `build` | The newest of each is kept |
| What a cancelled run had built | Actions cache, `partial-pr-<number>-<shard>-<run>` | `build`, when a newer push cancels it | The newest is kept until the pull request closes |
| Files between the jobs of a run | Artifacts | Each job | 7 days |
| The build seed and the Rust seed | Assets of each GitHub release | `publish-release` | Forever |

R2 has the layout of a store: `objects/<hash>` and `refs/<key>`, which
`httpStore` reads. `manifests/<commit>.json` lists what each run on main used.

A pull request restores results from R2, then from its own entry. That entry
holds everything its results need, so it works after R2 has dropped a
result. It never has the seeds, which every run gets from `bootstrap`. Forks
work the same way without secrets.

A newer push cancels the run before it. Each of its shards then saves the
packages it had finished and its compiler cache, and the next run starts from
those.

A shard restores the compiler cache from main, then the pull request's own
over it, and a pull request saves only the files that main didn't supply or
that its build used. Each package keeps its 64 MB most recently used.

A release publishes the builds main already made and tested. It compiles only
what main hasn't published yet.

A cached build is never a passed test. Test jobs read finished packages, and
the steps a test adds run every time, because those jobs save nothing.

## Collecting garbage

An R2 lifecycle rule can only delete by age, and the oldest objects are often
the most used. `packages/lowland/ci/gc.ts` keeps what the manifests of the
last 30 days, the newest 10 and every release tag name. It deletes other refs
at once, and their objects a day later, so that a build which has just read a
ref can finish. It shares a concurrency group with `publish-cache`, which
would otherwise skip uploading an object that is about to be deleted.

To check it by hand, run `.github/scripts/collect-cache-garbage.sh REMOTE
https://cache.low.land/ --dry-run` with an rclone remote.

## Switching over

1. Create the R2 bucket `lowland-build-cache` and connect the domain
   `cache.low.land` to it. Allow `GET` from any origin in its CORS policy so
   browsers can read it. Don't cache `/refs/` at the edge.
2. Create an R2 API token with "Object Read & Write" on that bucket alone.
3. Add that token to the repository as the secrets `BUILD_CACHE_ACCESS_KEY_ID`
   and `BUILD_CACHE_SECRET_ACCESS_KEY`. Only `publish-cache` and
   `collect-garbage` use them, and only on main.
4. Update the three `nix build` attributes in `bootstrap` if they have moved.
   Where a test asset has become a recipe, remove Nix from its test job.
   `npm-packages` still builds with Nix too. `publish-cache`, `unit` and
   `deploy-site` only get tools from nixpkgs.
5. `git mv .github/next/*.yml .github/workflows/`, delete this directory's
   README, and move what is still useful to `contributing.md`. Keep the name
   `ci.yml`: npm trusts that workflow to publish.
6. Merge. The first run on main finds an empty cache and builds everything.
