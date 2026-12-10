# Hand-rolled delays

Applies to: `packages/cli`, `packages/@n8n/db`, `packages/core`,
`packages/workflow`, `packages/nodes-base`, `packages/@n8n/nodes-langchain`
(excluding tests).

`@n8n/code-health` (`repository-composition`) blocks inline `setTimeout`
Promises in newly added files, and `no-restricted-sleep-definition` blocks
local `sleep` / `sleepWithAbort` declarations. In modified existing files, flag
new local delay helpers (`wait`, `delay`, `pause`) or inline
`new Promise((resolve) => setTimeout(resolve, ms))` — use `sleep(ms, abortSignal?)`
from `@n8n/utils/sleep` instead. Do not flag `Promise.race`, timeout rejects,
retry backoff, or debounce/throttle wrappers.
