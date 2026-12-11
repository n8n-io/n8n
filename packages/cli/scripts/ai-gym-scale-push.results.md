# The TypeScript and Zig AI Gyms under load

`node scripts/ai-gym-scale-push.mjs --run=<fair1000|burst|throughput|worlds|soak|container>`
measured these numbers. Each Gym ran in a child process of its own, one child for each measure
and level, with the same call mix: Slack post and history, Linear create and list, Sheets append
and read. Both Gyms ran with raised limits, so no preset limit stopped either one.

- Zig: `@n8n/ai-gym@0.13.0` (native addon), in process.
- TS: `@n8n/ai-gym-ts` in the n8n thread ("TS"), and in a worker thread ("TS worker").
- Host: Apple M5 Pro × 18, 48 GB, macOS (darwin 27.0.0), arm64, Node v26.12.0.
- Linux: `node:26-bookworm-slim` in Docker Desktop on the same host, with a memory limit.

## Read this first

- **One machine, one run for each rate.** Near a threshold the results jump between runs. Treat
  each sustained rate as ±10 %.
- **TS numbers are after the tenant-open fix, Zig numbers are not rerun.** Before the fix, TS
  opened each tenant with a scan of all open tenants. The Zig run is from before that fix, on the
  same machine and script. Its limit was the CPU of the JS thread, so a rerun most likely gives
  about the same numbers. This is not proved.
- **The Linux numbers of TS are from before the fix.** Docker was not available to rerun them.
- **Zig has moved on.** Newer Zig Gym releases fix the slow tenant export and the slow Sheets
  calls on large sheets that these runs show. The Zig rows are for 0.13.0 only.

## Summary

| Measure | Zig 0.13.0 | TS | TS worker |
| --- | --- | --- | --- |
| Sustained calls/s on the host (p99 ≤ 50 ms) | 32,500 | **57,500** (2 runs) | 50,000 / 57,500 (2 runs) |
| Call p99 at the sustained rate | 9.0 ms | 13.4 / 48.3 ms | 16.0 / 37.0 ms |
| CPU at the sustained rate (% of a core) | 90 | 126–129 | 151–153 |
| Live heap / RSS at the sustained rate | 240 / 2,742 MB | 1,707 / 2,345–2,657 MB | 298–342 / 2,875–5,241 MB |
| RSS for each open chat | 42 KB | 21–24 KB | 29–47 KB |
| Open 200,000 chats | 9.8 s | 3.9 s | 20.7 s |
| Burst, 50,000 chats: slowest round | 1,195 ms | 416 ms | 578 ms |
| Burst, 200,000 chats: slowest round | 5,385 ms | 3,528 ms | 2,498 ms |
| GC pauses, 200,000-chat burst | 2.9 s | 11.5 s | not measured (worker) |
| Linux 512 MiB / 1 GiB / 2 GiB, sustained calls/s | 5,000 / 10,000 / 22,500 | 10,000 / 17,500 / 20,000 (before the fix) | not run |
| 30-minute soak at about half the sustained rate | 0 failed of 29.2M | 0 failed of 22.4M | 0 failed of 9.0M |
| Native addon loaded | yes, in each child | no child | no child |

What it shows:

- On the host, TS in the n8n thread sustains about 1.8× the calls of Zig 0.13.0, at more CPU and
  more heap. Both saturate one thread: neither can use more cores in one process.
- Zig has shorter GC pauses, because its data lives outside the V8 heap.
- TS uses about half the memory for each chat, so it goes further under a small memory limit.
- The worker variant keeps the event loop of n8n free (loop delay p99 ≤ 2.5 ms at its sustained
  rate), at the cost of more RSS.
- No Gym failed a call in any burst, throughput or soak run once its limits were raised.

## Large worlds: one chat, then a save and a restore through Redis

Save: export, `JSON.stringify` of the envelope that n8n saves, and the save script of
`RedisSimulationWorldStore`. Restore: load, `JSON.parse`, import in a second Gym, and the first
call. Median of 5 turns (3 at 1M). Redis: `redis:7-alpine` in Docker.

| World | Zig 0.13.0: save / restore | TS: save / restore | Saved bytes (TS) |
| --- | --- | --- | --- |
| Slack, 100,000 messages | 1,229 / 310 ms | 150 / 134 ms | 23.9 MB |
| Slack, 1,000,000 messages | 96,952 / 9,355 ms | 1,498 / 1,608 ms | 238 MB |
| Sheet, 100,000 rows | 9,764 / 990 ms | 65 / 87 ms | 9.0 MB |
| Linear, 10,000 issues | 71 / 46 ms | 39 / 31 ms | 6.4 MB |

One call on the same worlds: a Sheets call on 100,000 rows takes 5–9 µs on TS and 9.2 ms on Zig
0.13.0. A Slack or Linear call stays in the µs range on both.

n8n does not save a world above 2 MiB (`SAVED_WORLD_MAX_BYTES`). Such a world stays on its main,
and a turn on another main starts a new world and says so. So the large worlds above are far
beyond what n8n saves. A test chat world of a few tool calls is about 6 KB.

## Limits of each Gym

Zig 0.13.0, with its defaults, failed first:

- At 1,000 chats, 8 of 30,000 calls failed with `507 gym_capacity_exceeded max_blocks`, and each
  tenant export failed with `503 store_full`. All tenants share one pool of 131,072 blocks of
  256 bytes (32 MiB). With a raised pool: 0 failures, and each export and import worked.
- One sheet stops at about 21,500 rows (`507 … max_records`) with the default pool.
- `maxWorlds` (16 by default) limits the imported tenants that can be open. The JavaScript
  wrapper does not pass it to the addon, so `Gym.create` cannot raise it. The script wraps the
  addon to pass it.

TS has the same default total of 32 MiB for all tenants (`DEFAULT_LIMITS`), and 8 MiB for each
tenant. It had 0 failures at its defaults at 1,000 chats.

## Conformance with the Zig Gym

Each provider has a golden file of the replies of `@n8n/ai-gym@0.13.0`
(`scripts/ai-gym-record-golden.mjs`). The conformance test sends the same requests to the TS Gym
and compares each JSON path, with IDs and times masked.

| Provider | Calls that match | Allowed differences |
| --- | --- | --- |
| Slack | 62 / 62 | none |
| Google Sheets | 140 / 144 | The Zig Gym cuts its error message after 14 characters. |
| Linear | 112 / 160 | `tools/list` of Zig lists 53 more tools, which TS answers as not simulated. The Zig seed has 2 sample issues and no "Bug" label, so IDs and labels shift. |

## How each run worked

- **Burst**: open N chats, then 20 rounds in which every chat calls at the same instant. A level
  fails at more than 1 % failed calls, a dead child, or a round over 10 s.
- **Throughput**: each chat makes a turn of 3 calls, waits 2–10 s, and closes after 10 turns. A
  new chat takes its place. A rate passes when call p99 ≤ 50 ms, loop delay p99 ≤ 100 ms, at
  least 95 % of the offered rate gets through, and at most 1 % of calls fail. 20 s warm-up and
  30 s measured for each rate.
- **Soak**: 30 minutes at about half the sustained rate. Heap and RSS stayed flat.
- **Linux**: the throughput run in a container with `--memory` = `--memory-swap`. Zig children
  were killed near the limit (most likely by the OOM killer). TS at 512 MiB stopped at its V8
  heap cap (75 % of the limit).
- Each child records the native addons that it opens (`process.dlopen`) and the `.node` files
  that it maps. Every Zig child loaded `aigym.node`. No TS child loaded a native addon.
