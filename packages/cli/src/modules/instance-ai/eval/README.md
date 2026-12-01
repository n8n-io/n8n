# Instance AI eval mocking — the two-layer model

Workflow evaluation and simulated verification mock external services at two
distinct layers. They answer different questions and must not be mixed.

## Wire level — `mock-handler.ts`

Mocks the **raw HTTP response a service sends over the wire**. The node then
executes for real: its routing, pagination, response parsing, and
post-processing (e.g. `simplify` options) all run against the mocked body.

- Shape source: the LLM's own knowledge of the API + endpoint quirks.
- Reserved placeholder hosts (`example.com`, `example.net`, `example.org`, and
  `*.example`, `*.test`, `*.invalid`, `*.localhost`) called by a generic HTTP
  client node (HTTP Request, its tool variants, GraphQL) have no real API: the
  layout the scenario or hints state wins, else a list is a bare top-level array
  and a single record is a bare object. A service node on such a host (e.g.
  WordPress at `blog.example.com`) keeps its real API's layout.
- Used when a node executes against intercepted HTTP.

## Node-output level — pin data / simulation fixtures

Mocks the **items a node emits** after its own post-processing. The node never
executes; the data is pinned onto it.

- Shape source: `__schema__` preview schemas shipped next to each node
  (`packages/nodes-base/nodes/<Node>/__schema__/v<version>/<resource>/<operation>.json`),
  resolved through n8n-core's `resolveOutputSchemaPath`/`loadOutputSchema` and
  `LoadNodesAndCredentials.createOutputSchemaLookup()`. Prompt building and
  parsing live in `@n8n/workflow-sdk` (`mock-data/`).
- Used by: Phase 1.5 bypass pin data (`pin-data-generator.ts`) and in-product
  simulated verification (`@n8n/instance-ai`
  `generate-simulation-fixtures.service.ts`).

## Data Tables — real tables, prepared per scenario

Data Table nodes are neither mocked nor pinned. A Data Table lives inside n8n,
so the node runs for real: it applies its own filters, sets `pairedItem`, and
sees the rows the same run wrote before it. A pinned read could do none of
these things.

Before each scenario, `prepareDataTables` in `execution.service.ts`:

1. Finds every Data Table that the workflow's enabled Data Table nodes bind,
   by id or by name, in the workflow's own project. A name is looked up with
   the node's own query, so the case does not matter and a part of the name
   matches.
2. Skips the tables in `seededDataTableIds`. The CLI already filled them with
   the rows from the scenario's `seedDataTables`.
3. Asks the mock model for the starting rows of the other tables, in one call
   (`data-table-rows.ts`). The prompt has the scenario, the Phase 1 context and
   node hints, and each table's real columns.
4. Empties each table and inserts its rows.

Rows in a table that the workflow writes use the value formats of the
workflow's write nodes, because such a table only holds rows that the workflow
wrote. A node whose table does not exist runs as it is and fails, as it would
for a user. A failure to prepare the tables is a framework issue. So is a
scenario that gives rows a `createdAt` or `updatedAt` time: the table sets
those columns itself, so the eval cannot start from that state.

The CLI queues the runs that bind one table on one lane (`workflowDataTableKeys`
in `harness/seed-tables.ts`), so two scenarios never reset each other's rows.

## Credential connection tests — a separate, opt-in surface

A credential's connection test is neither of the two layers above: it is issued
by the credential type's own `test` block, not by a node executing, so nothing
in `mock-handler.ts` or the pin-data path sees it. Eval credentials carry
placeholder tokens, so those tests fail for real — and the product refuses to
apply a workflow setup card whose credential failed one
(`isCredentialComplete` → `isCredentialTestedOk` in the frontend). That makes
"the simulated user completed the setup card" unreachable without help.

`bypassCredentialTest` on `POST /eval/thread-credential-allowlist` names
credential ids whose test the credential adapter resolves as successful without
contacting the provider (`instance-ai.adapter.service.ts`, `test()`). Two
properties are deliberate:

- **Only `test()` is synthesized, never `isTestable()`** — the product still
  runs its real test-invocation path; only the network result is substituted.
  Faking testability would skip the code we want covered.
- **The result is indistinguishable from a real pass.** No marker reaches the
  agent: a hint that a test was bypassed makes it hedge about the credential,
  which is the behaviour the cases using this exist to rule out. The harness
  records the bypass on its own side (`credential-test-bypassed` proxy decision
  stat) so a case can assert it deterministically.

The bypass is queried per test rather than snapshotted into the adapter: the
harness registers ids mid-run, when the simulated user creates a credential on
a card, long after the run's context was built.

## Agents a workflow calls

A Message an Agent node, or its tool version, runs another agent in-process, so
no HTTP mock reaches it by itself. In an eval run the workflow eval gives that
agent the Agent eval's seams (`prepareCalledAgent` in `execution.service.ts`):
its node and workflow tools, streamable-HTTP MCP servers and fallback web search
are mocked, and each mocked call is recorded under the calling node. The agent's
own model call stays real, so its model needs a credential with a real key. The
eval runs the agent's draft and turns off its memory, vector stores, SSE MCP
servers and chat integrations. A sub-agent keeps only the MCP servers its calling
agent also has; the eval turns off the others and adds a warning.

## Agent model catalogs

The eval credential allowlist also marks Agent Builder sessions as evaluations.
Model catalog requests return one deterministic fake model for each provider.
The lookup still checks that the user can use the stored credential in the project.
It does not decrypt the placeholder credential or contact the model provider.
Production sessions continue to use live model catalogs.

## Simulated services — `execute-with-sim`

`POST /eval/execute-with-sim/:workflowId` runs a workflow against the AI Gym
for the services it simulates, and against the LLM mock for every other
request (the eval CLI's `--mocking sim`). The AI Gym is the `@n8n/ai-gym`
package. It runs in this process (`sim-gym.ts`) and loads on the first sim
call. n8n does not depend on the package yet: the eval deployment installs it
next to n8n's other packages. The eval CLI creates, seeds and reads a run's
gym tenant through `POST /eval/sim-admin`, which passes one request to the
gym's admin API.

The run is a normal execution of the stored workflow, with the caller's node
parameters, on this instance:

- The run's tenant issues the credentials. The run stores them in the
  workflow's project and deletes them afterwards, so credential ids, OAuth2
  refresh and permission checks work as in production.
- The run has a request guard (`sim-request-guard.ts`, set as
  `nodeRequestGuard`). Core asks it just before it sends a node request, after
  auth and signing. For a host a simulated service serves, the guard sends the
  request with n8n's own HTTP client and the options the node used, inside the
  run's tenant (`tenant.run`). The tenant answers it in this process, before a
  connection opens, so the request is the one that production sends. A request
  that leaves the simulated services there is blocked. The guard refuses any
  other host, and the result reports that host as `SIM NOT COVERED`. A
  sub-workflow of the run keeps the guard.
- The run also has the LLM mock (`evalLlmMockHandler`), as in mock mode. Core
  asks it before credential auth. It answers every request except one for a
  host in the caller's `simHosts`: that request goes on to credential auth and
  to the guard. So a request to a host no simulation exists for, and a request
  to an AI model, get the same answer as in mock mode. A node with no issued
  credential gets a mock credential.
- The model turns of a chain or an agent are answered through the wire server,
  as in mock mode.
- Some nodes send no HTTP request the run can route: MCP nodes and Message an
  Agent open their own connections, and mock mode answers database and
  send-and-wait nodes whole. A chain or an agent whose model sub-node the wire
  server cannot stand in for cannot run either. A workflow with one is refused
  before the run, as `SIM NOT COVERED`, and the caller runs it in mock mode.
- Data Tables, static data, Remove Duplicates history and time-based waits are
  prepared as in mock mode.
- A polling trigger polls as a published workflow does (`trigger` mode).
  `POST /eval/poll-with-sim/:workflowId` runs its first poll and returns the
  workflow's static data. The caller adds the records that arrive, then passes
  that state as `pollState`: the trigger polls again before the run, its output
  starts the run, and its poll time is the trigger's first entry in
  `runTimes`. Otherwise the run starts from the caller's trigger items. An error
  the poll itself throws comes back without the `FRAMEWORK ISSUE:` prefix: it is
  the built workflow's error, judged as one.

If the instance stops while a run lasts, the run's credentials stay behind. Their
names start with `[eval-sim]` and they hold simulator secrets only. Delete them,
or recreate the eval instance.

## The rule

`__schema__` describes a node's **output**, not the service's wire format —
nodes reshape responses (simplify, field mapping, envelope unwrapping) before
emitting items. Therefore:

- Never feed `__schema__` into wire-level mock generation.
- Never let API docs override an available `__schema__` for node-output mocks.
- Never reach for a credential bypass to make a *node execution* succeed — that
  is the wire level's job. The bypass only answers the credential's own test.
