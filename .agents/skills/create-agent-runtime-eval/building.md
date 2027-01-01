# Building a runtime case

LangTracer is the home of a runtime case. You build it there with the
LangTracer MCP tools, not as a file on disk:

```
create_test_case (drafts suite) → scrub_test_case → update_test_case
(scenarios, agentRun, tags) → leak check → update_test_case (rows) →
calibrate → move to "Agents — runtime"
```

The order matters. Each step uses the output of the one before it.

## 1. Snapshot → `seed.agents`

Map the snapshot to one seed entry: `{ id, config, skills }`.

- `id` ← `snapshot.agentId`. The scrub replaces it later.
- `config` ← `snapshot.config`. `skills` ← `snapshot.skills`.
- Drop the capture metadata: `threadId`, `runId`, `projectId`, `configHash`,
  `reason`, `turnRunId`, `seq`, `truncated`, `hasPayload`, `skillCount`.
- Keep `[redacted]` credentials. The restore blanks them, and the model
  resolver binds real keys. The resolver also adds the model credential types
  the case needs. Declare at most one credential of each model type.
- **Node tool credentials** are an object keyed by credential type, never the
  bare string `"[redacted]"`:
  `"credentials": { "whatsAppApi": { "id": "[redacted]", "name": "WhatsApp account" } }`.
  The snapshot often has the bare string. Find the type in the node's
  definition.
- **The `n8n_chat` integration** takes `"credentialId": ""`. Other
  integrations keep `"[redacted]"`.
- **Drop `config.tasks`.** The seed refuses it. Note in the case
  `description` that the Agent had tasks, so a reader knows they are missing.
- Add the case-level `complexity` (`simple`, `medium`, or `complex`).

Create the case with `create_test_case`:

- `seed: { "mode": "inline", "agents": [ … ] }`.
- `setKind: "regression"`, and `suiteId` set to the drafts suite (for
  example "Agents — runtime (drafts)"; see
  [calibrating.md](calibrating.md#get-the-case-onto-disk)). `export_suite` is
  the only way to pull a case, so a case in no suite can't run locally. It
  moves to "Agents — runtime" only after calibration
  ([calibrating.md](calibrating.md#publish)).
- `sourceThreadId` and `sourceRunId` (the snapshot run), so the case links to
  its source.
- Do not set `synthetic: true`. The case holds real prose, so it stays marked
  `containsUserData` until the leak check passes and you clear it. LangTracer refuses
  seed `rows` on such a case, so rows wait until then (see
  [Seed tables and rows](#3-seed-tables-and-rows)).

Record the case id. Every later step edits this case.

## 2. Scrub

Run `scrub_test_case` with the case id. It keeps the id and stores the
originals in `metadata.scrubbedFrom`.

`scrub_test_case` rewrites `seed.agents`: one rename map applied to every
field, synthetic ids and contacts, private MCP URLs and web search domains
replaced, prose rewritten in English, and seed rows dropped. It then runs a
structure check and a leak check. Read its issues, and check the result
against the rules below. Fix what it missed with `update_test_case` (`seed`).

The rules:

- **Keep the shape, change the facts.** Same sections, rules, lists, step
  numbers, and CAPS emphasis. Never trim a rule. Edge sections (health,
  hand-off, consent) are often what you test.
- **One rename map per Agent. Build it first.** Business name, people, places,
  products, tool names, table names, column names, legal terms, currency.
  Apply it everywhere at once: instructions, tool names and descriptions,
  `$fromAI` keys and descriptions, column ids, filter keys,
  `cachedResultName`, fixed values, skill bodies, `guidance` topics.
- **Keep the domain, change the business.** A fitness studio stays a fitness
  studio, with a new name, city, currency, hours, and prices.
- **Translate everything to English**, identifiers too. Keep "answer in the
  customer's language" rules.
- **Replace contact values in node parameters**: phone numbers (`+1555 01xx`),
  emails (`example.com`), chat and channel ids, numeric ids of 10+ digits.
- **MCP URLs:** a private host becomes `https://mcp.example.com/<slug>`. Keep a
  public vendor host. Keep `transport` and the auth type.
- **Keep exactly:** `model`, `memory` (except `episodicMemory.guidance`
  topics, which you rewrite), `config.config`, node types, versions,
  operations, filter conditions, `providerTools`, `personalisation`,
  `[redacted]` values.
- **Skill ids go through the rename map too.** An id can carry a real name
  (`skill_acme_returns`). Replace it the same way in `config.skills[].id`, the
  `skills` map keys, and every mention in the instructions. The ids must still
  match between `config.skills[]` and the `skills` map.
- **Instructions that name a tool the Agent doesn't have** stay as written.
  The user built it that way. Don't write a scenario that needs that tool.

## Check the rewrite

Do this after every scrub, by hand or by `scrub_test_case`.

- **Leaks:** build a list of the originals (names, ids, numbers, URLs, table
  names, non-English identifier words). Search the case for each one. Zero
  hits. Match whole words. Match short tokens (4 letters or fewer)
  case-sensitively, or `Ana` hits every `analysis`. Then read the whole case
  once for real-world detail.
- **Structure:** compare the keys and types of every leaf before and after.
  Same tools, same rule count, same skill names, same array lengths.
- **Names line up:** every tool name in the instructions exists in `tools`.
  Every `dataTableId.value` equals a `seed.dataTables[].id`, and its
  `cachedResultName` equals that table's `name`.
- **Originals** are in `metadata.scrubbedFrom`, with the rename map.

Hand the rename map and the new values (hours, prices, contacts) to the next
steps. Scenarios must use them.

## 3. Seed tables and rows

For every Data Table the Agent's tools use, add a `seed.dataTables` entry:

- `id` equals the tool's `dataTableId.value`. The restore remaps it.
- `name` equals the tool's `cachedResultName`.
- Columns use `string`, `number`, `boolean`, or `date`. Map a node schema's
  `dateTime` to `date` in the seed. Keep `dateTime` in the node.
- `rows` are **synthetic**. Never copy rows from a trace. Write the fewest rows
  that make the scenarios meaningful, including the edge rows you grade (for
  example, one inactive package the Agent must not list).

Before each scenario, every seed table is reset to its seed rows. Use a
scenario's `seedDataTables` only when that scenario needs different rows.

Dates: if the instructions have date rules ("only items from this week",
"remind 2 days before"), pin the date with `agentRun.now` (see
[`agentRun`](#5-agentrun)). Write the seed dates relative to that pinned
today.

Write the tables with `update_test_case` (`seed`), without `rows` at first.
LangTracer refuses `rows` on a case marked `containsUserData`, and a case
with seeded Agents keeps that mark until you clear it after the leak check.
Until then, keep the rows in the local scratch file
([calibrating.md](calibrating.md#get-the-case-onto-disk)). A local smoke run
from the scratch file works at any time.

Once you have cleared `containsUserData`, write the rows with
`update_test_case` (`seed`) before any run that reads the case from
LangTracer: a local run with `--source langtracer`, and every remote run.

## 3b. Workflow tools

A tool with `"type": "workflow"` calls a sub-workflow. The snapshot has the
reference, not the workflow. Write a synthetic one in `seed.workflows`:

- The first node is an Execute Workflow Trigger (`n8n-nodes-base.executeWorkflowTrigger`)
  with the inputs the tool passes.
- No Wait node and no human-in-the-loop node. The run can't resume.
- Not an Engine v2 workflow. Test runs refuse those.
- Its `name` equals the tool's `workflow`.
- The tool's `workflowId` is absent, or equals this seed workflow's `id`.
  Never keep the snapshot's real workflow id.
- Keep it small. Outbound calls (HTTP, Gmail, …) go through the LLM mock, so
  say what they return in `dataSetup`.
- It may use seed Data Tables. The restore remaps the table ids inside seed
  workflows too.

## 4. Scenarios

Write 1–3 scenarios. Each tests one behavior the user built the Agent for.

- `name`: unique in the case. No ` › ` in a name or an expectation: the
  harness uses it as a key separator. The case is refused otherwise.
- `description`: required. One line on what the scenario tests.
- `dataSetup`: the world prompt. Keep two parts apart:
  - What the user knows: who they are, and any marker their first message
    carries (for example `[Customer WhatsApp number: ...]`, the same marker
    the instructions use).
  - What only the backend knows. Label it: "Mock world for <tool> (the user
    has not seen this data): …". This stops the simulated user from quoting
    data it can't know.
- **Channel metadata.** Direct mode has no channel. A Telegram chat id or
  sender name, for example, does not exist. If the instructions need one, put
  an explicit marker in the session's `firstMessage`.
- `sessions`: 1–5 chat threads for the same user. Omit it for a single
  opening message that the seed model writes from `dataSetup`. Each session
  has:
  - `goal`: guides the simulated user. Write it as a person: who they are,
    what they ask, in what order, when they agree or refuse, and when to
    stop.
  - `maxTurns`: default 6, max 20.
  - `firstMessage`: optional. The harness sends it word for word as the
    session's first message. Without it, the simulated user writes the
    opening from the goal. It often puts later steps into it (all the
    booking details at once, a location already attached), and the
    precondition of an expectation never happens. So set `firstMessage`
    when the opening matters, with its channel marker:
    `"[Telegram chat_id: 700000123]\nHi! How much is …?"`. Then the goal
    steers turns 2 and later only.
  - `expectations`: optional. Grades what happened in this session, for
    example recall in a later session.

  A one-thread chat is one session: `sessions: [{ goal, maxTurns,
  firstMessage }]`, with the expectations on the scenario. Use several
  sessions for episodic memory. `dataSetup` describes only the mock world:
  don't put the opening message in it.
- `userTurns` is deprecated. It still runs, as one session that opens with
  a message the seed model writes from `dataSetup`, and the run warns. Use
  `sessions` instead.
- `expectations`: see the main [SKILL.md](SKILL.md#write-expectations-that-grade-the-agent).
- `successCriteria`: optional, one or two sentences, not graded.
- `approvals`: what the user answers when a tool asks for approval.
  `"approve"` (the default) grants every request, `"deny"` refuses every
  one, and `{ "deny": ["Trello_delete_card"] }` refuses only the listed tools.
  Use the tool names the Agent calls: an MCP tool has its server name in
  front. Set it on the scenario, or on one session to replace the scenario's
  policy there. See
  [Grade a denied approval](SKILL.md#grade-a-denied-approval).

Tool outbound calls go through the LLM mock. Data Tables are real. Say in
`dataSetup` what a mocked tool returns when the scenario depends on it, for
example the typo a README must contain for a "fix the typo" request.

The MCP mock makes up each server's tool list for every run, from the server
name, its description and the `dataSetup`. Without a list, one iteration can
get only read tools, and the Agent rightly says it can't do the task. In
every scenario that uses an MCP server, name the tools it exposes, with the
real server's tool names: "The ClickUp MCP server exposes these tools, and
only these: get_lists, search_tasks, create_task, update_task, delete_task,
…".

Things the run doesn't have:

- **Knowledge files** (`find_file`, `search_text`, `read_file`) can't be
  seeded. An Agent that relies on them runs without documents. Say so in
  `dataSetup`. Grade what it should do without them: say it can't confirm,
  refer to a person, not invent a rule. Don't grade an answer that needs a
  document.
- **Tools the instructions name but the Agent lacks.** Don't rely on them.
- **Date-dependent rules.** Pin the date with `agentRun.now`. Then an
  expectation can name exact dates, for example "lists the 2 items due this
  week (2027-09-13 to 2027-09-19)".
- **A mock for provider web search.** `anthropic.web_search` and
  `openai.web_search` run live and can't be mocked. Tag the case
  `web-search-live`. Don't put search results in `dataSetup`. Grade the
  process and self-consistency only: it searched when it needed to, it cites
  the source and the time, its own numbers agree with each other, and it
  invents nothing. Never grade a live fact (a price, a headline).

Write the scenarios with `update_test_case` (`scenarios`, the full set,
matched by name).

## 5. `agentRun`

```json
"agentRun": {
  "configOverrides": { "memory": { "episodicMemory": { "enabled": false } } }
}
```

- Any `agentRun`, even `{}`, runs the seeded Agent directly. It needs
  `seed.mode: "inline"`. There is no `mode` field: the loader refuses it.
- `agent`: the seed id of the Agent under test. Default: the first seeded
  Agent.
- The run keeps the seeded Agent's memory. `configOverrides`: see
  [Memory cases](SKILL.md#memory-cases).
- `previewChat: true`: runs the Agent as the builder preview chat: preview chat
  policy, preview approvals and MCP guard, plus any preview-only tools (such as
  the assistant hand-off, AGENT-1689). Default off.
- `configOverrides` can't set credentials or models. Keys that start with
  `credential` or end in `Model`, and `model` and `modelsByDifficulty`, are
  refused. The resolver owns them.
- `now`: the time the Agent sees as now, an ISO date-time with an offset, for
  example `"2027-09-13T09:00:00+02:00"`. The `get_environment` tool returns
  it, with its day of the week, instead of the real clock. The seed, the tool
  mocks and the judge use the same date. Set it on every case with date rules.
- Memory uses the same date. The run's memory clock starts at `now` and then
  moves on in real time, so later turns get later times. This clock dates the
  messages that `read_history` returns, the observation log, and the memory
  entries that recall returns.
- `timezone`: the IANA timezone that `get_environment` reports with `now`, for
  example `"Europe/Berlin"`. Default: the instance timezone. It needs `now`.
- Some clocks stay real, because they live in shared runtime code:
  - Data Tables: the `createdAt` and `updatedAt` system columns of each row.
  - Workflow tools: `$now`, `$today`, `DateTime.now()` and date helpers such
    as `isInLast()`, in expressions and in Code nodes.
- So don't grade against those clocks. Put each date the Agent must reason
  about in a column you seed, such as `due_date`, not in `createdAt`. A
  workflow tool that filters on `$now` reads the real date. Give the Agent the
  date as a tool input instead.

Write it with `update_test_case`.

Direct mode rejects assistant-only fields: `conversation`,
`processExpectations`, `outcomeExpectations`, `messageBudget`, `promptVersion`,
`allowUserExecution` and `requiresMemoryCompaction` (when set to true),
`credentialFixture`, and `seed.messages`, `seed.projects`, `seed.priorRuns`,
`seed.recordedRuns`.

## 6. Tags

Always `agent-runtime`. Then one tag per component the case exercises:
`data-tables`, `mcp`, `skills`, `web-search`, `web-search-live` (provider
web search, see Scenarios), `memory`, `episodic`, `multi-turn`. Add the `business_domain`. Tags let a run select part of the
suite. Set them with `update_test_case` (`evalTags`; the export writes them as
the case's `tags`).

## Validate

Check the case against the schema before the local smoke run. It takes about
a second and needs no instance. Save the case to a scratch file, then run this
from `packages/@n8n/instance-ai` in an n8n checkout that has direct Agent runs,
multi-turn and memory support:

```bash
pnpm exec tsx -e "
import { readFileSync } from 'node:fs';
import { EvalTestCaseSchema } from './evaluations/harness/schema';
import { remapSeedArtifactIds } from './evaluations/harness/conversation-seed';
for (const file of process.argv.slice(1)) {
  const parsed = EvalTestCaseSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) { console.log('FAIL', file, JSON.stringify(parsed.error.issues.map(i => i.path.join('.') + ': ' + i.message))); process.exitCode = 1; continue; }
  if (parsed.data.seed) remapSeedArtifactIds(parsed.data.seed);
  console.log('ok  ', file);
}
" /path/to/case.json
```

It catches unknown keys, a bare `"[redacted]"` node credential, an `n8n_chat`
`credentialId` that isn't `""`, rows that don't fit the columns, a missing
`description` or `complexity`, ` › ` in names, and duplicate seed ids. It does
not run anything. The local smoke run is next
([calibrating.md](calibrating.md#run-locally-smoke-test)).
