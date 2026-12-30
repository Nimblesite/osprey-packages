# Why the registry kept breaking in December 2026

Written 16 December 2026, updated 30 December with the fixes that shipped. Times are UTC.

## Summary

- **It was slow because it repeated heavy work.** Opening a package's details made the server re-check the whole package, and our code did that very inefficiently.
- **It broke because one heavy request could stall everyone.** Each server ran one request at a time, we never tested large packages under load, and nothing warned us.
- **Both causes are fixed.** Details are saved when a package is published, and each server now takes 16 requests at once. See [What fixed it](#what-fixed-it).

## What broke on 15 December

| When | What happened | Cause | Status |
|---|---|---|---|
| 13:28–13:42 | Registry hung | Claude's mistake: a docs change shipped without testing how long pages took to serve | Fixed in [#226](https://github.com/Nimblesite/osprey-packages/pull/226) |
| 20:22–20:38 | Registry hung | Someone requested the details of `@osprey/workbench`, a 24 MB package. We don't know who | [#228](https://github.com/Nimblesite/osprey-packages/pull/228) shortened the stall but didn't cure it |
| About 20:58 | Every request refused for a minute or so | The API lost its database connection | [#229](https://github.com/Nimblesite/osprey-packages/pull/229) retries dropped connections; what dropped this one is unknown |

## Why it was slow

1. **Every new server started from nothing.** Results of package checks were kept only in memory. Servers shut down when idle, so the next visitor paid for the whole check again.
2. **Small questions triggered the full check.** Details, readme and licence requests each need only a few lines, but the server read and verified the entire package first.
3. **The reading code was inefficient.** It re-measured the whole file for every 256 bytes it read, so large packages got disproportionately slow.

| `workbench` (24 MB) | Time |
|---|---|
| Typical uncached request in production, 10–14 December | 34–87 s |
| Production, 15 December | Over 5 minutes, then timed out |
| Reading the file on a Mac, old code | Not finished after 170 s |
| Reading the file on a Mac, new code | About 4 s |

## What fixed it

| Fix | Pull request |
|---|---|
| Large packages are read in linear time, one large check at a time, and a crashed check no longer blocks later requests | [#228](https://github.com/Nimblesite/osprey-packages/pull/228), [#232](https://github.com/Nimblesite/osprey-packages/pull/232) |
| Details, readme and licence are saved when a package is published, so viewing it no longer re-checks it. Up to three servers instead of two | [#229](https://github.com/Nimblesite/osprey-packages/pull/229) |
| Each server takes 16 requests at once. An Osprey listener runs one at a time, which is why unrelated requests froze | [#230](https://github.com/Nimblesite/osprey-packages/pull/230) |
| The catalog is prepared once per database read, and a dead database connection now delays one reader for about 5 seconds instead of all of them | [#263](https://github.com/Nimblesite/osprey-packages/pull/263) |

## Still open

- What dropped the database connection at 20:58 on 15 December.
- Whether #263 fixed the later [19 December outage](https://github.com/Nimblesite/osprey-packages/issues/251). #263 reproduced the same errors and fixed what caused them, but nobody reproduced the outage itself.
