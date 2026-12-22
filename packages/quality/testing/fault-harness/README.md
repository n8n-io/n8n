# Fault harness

`@n8n/fault-harness` controls an n8n stack in Docker from a test. Use it when a bug depends on timing between processes, for example a worker that gets SIGTERM while it holds a job. A test can pause any method inside a running n8n process. It can then signal, freeze or restart containers, and read their logs.

The harness needs no change to n8n. It works on released images and on local builds.

## Set up

From the repository root, install and build the packages the harness depends on:

```bash
pnpm install
pnpm turbo build --filter='@n8n/fault-harness^...' > build.log 2>&1
```

## How it works

The harness builds on the `n8n-containers` stacks. It loads a preload script into every n8n process through `NODE_OPTIONS`. The preload wraps the methods named in the hook specs as their files load. The test arms and releases hooks by writing files inside the container. It reads hits from `[fault-harness]` lines in the container log. Signals, freezes and restarts use `docker kill`, `docker pause` and `docker start`.

### Hook specs

A hook wraps one method in a compiled n8n file. By default it pauses the call until the test releases it. It can also only log the call. The test arms a method hook with `hook(containers, point).arm()`, waits for it with `waitHit`, which returns each hit once, and lets the call continue with `release`. A `set` hook wraps no method: it writes fixed values into the module when the file loads, before n8n reads them. It logs no hit and needs no arm or release.

| Field | Meaning |
|---|---|
| `point` | Name of the hook, used to arm it and to match its hits |
| `file` | Path suffix of the compiled file; `FILES` lists the known ones |
| `target`, `method` | Where the method lives inside the module exports, such as `JobProcessor.prototype`, `prototype` for a class export, or `''` for the exports object, and the method name. A `set` hook has a `target` and no `method` |
| `kind` | `pause` (default: wait for release, then call through), `observe` (log a hit only), or `set` (write `values`) |
| `arm` | `file` (default: the test arms it) or `always` (default for `observe`) |
| `once` | Fire once each time the hook is armed (default) |
| `scope` | Another method (`file`, `target`, `method`); fire only inside a call of it, at most once per call |
| `where` | Conditions on the call, such as `[{ path: 'args.0.node.name', equals: 'Pause' }]`; a condition can use `truthy` instead of `equals` |
| `detail` | Values to log with each hit, such as `{ executionId: 'args.0.executionId' }` |
| `phase` | `before` the call (default) or `after` it resolves, when `where` and `detail` can also read `result` |
| `values` | For a `set` hook: JSON values to write onto the `target` object, such as `{ runningStepMs: 20000 }`. Each key must already be a writable data property of the target, so write a constant on the module that defines it, not on an `index.js` that re-exports it through a getter. Otherwise the hook logs `missing` and writes nothing. The only other fields a `set` hook takes are `point` and `file` |

Paths in `where` and `detail` start at `args`, `this`, `scope.args` or `result`. If a `where` path throws, the hook logs `error` and the call runs as normal. A paused call continues by itself after two minutes if the test never releases it.

## Limits

Hooks depend on compiled file paths and on class and method names, so a refactor in n8n can break them. Log text can change between versions.
