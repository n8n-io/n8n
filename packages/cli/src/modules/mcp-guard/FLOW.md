# mcp-guard: how a call flows, and test scenarios

Ticket: TRUST-1173 (guard), TRUST-1178 (Notion real ids in AI Gym), TRUST-1432 (record and replay, section 9).
This file explains the path of one MCP call in a preview-mode chat. It ends with 10 scenarios to test it.
`CONTEXT.md` has the setup notes. This file has the flow.

## 1. Goal

When an agent runs in the Agent Builder preview chat (`runType === 'test'` and `previewChat`), its Linear and Notion MCP calls must never change real data.

| Kind of call | Real MCP | AI Gym |
|---|---|---|
| Read | Called | Answers the agent |
| Write | Never called | Answers the agent |
| Unknown tool | Never called | Answers the agent (treated as a write) |

AI Gym is a simulator of vendor services. It holds one tenant per chat. Before a read is answered, its real result is copied into the tenant under the real ids ("hydration"). This makes the gym answer with data the agent can use.

## 2. Flow of one call

```mermaid
flowchart TD
    A["Agent (LLM)<br/>tool call, for example Linear_get_issue"] --> B
    B["MCP client of the agent runtime<br/>@n8n/agents, mcp-connection.ts<br/>timeout 5 min for guarded hosts in test runs (default 60 s)"] -->|"HTTP request to mcp.linear.app/mcp"| C
    C{"withMcpGuard(fetch)<br/>mcp-guard-fetch.ts"}
    C -->|"other paths (OAuth, discovery)"| REAL0["Real server"]
    C -->|"/sse and /messages"| F403["403 (no guard on SSE)"]
    C -->|"host mcp.linear.app or mcp.notion.com, path /mcp<br/>run id = agentId-chatId (chat-scope.ts)"| D
    D["McpGuardService.handleMcp<br/>one stateless MCP server per request<br/>RunRegistry.getOrCreate(runId):<br/>tenant, gym credential, hydrator, router"] --> E
    E{"GuardRouter<br/>router.ts<br/>tool in READ list?"}
    E -->|"no: write or unknown"| W["Hydrator.hydrateWrite (if any)"]
    W --> G
    E -->|yes| R1["1. Real call: upstream MCP<br/>args from profile.upstreamReadArgs"]
    R1 --> R2["2. Hydrate: Hydrator.hydrate(tool, args, real result)"]
    R2 --> R3["3. Gym call: same tool, agent's original args"]
    R3 --> G
    G["AI Gym MCP<br/>Linear 8080, Notion 8082<br/>header Host: vendor host"] --> H["Answer goes back to the agent as the tool result"]
```

Rules of the router:
- A failed real read never turns into a write.
- If the gym lacks a read tool, the real result goes back to the agent.
- Errors become tool errors. They do not crash the chat.
- Hydration failure never fails the call. The gym then answers with what it has.

### 2.1 When the guard is on

The safe testing PostHog flag (`140_agent_safe_testing`, boolean `true` or variant `test`) turns the guard on for a user. The editor uses the same flag and the same check to show safe testing. An open editor can keep an old value until it reloads.

- `SafeTestingFlagGate` reads the flag for the user of the preview chat. Other runs do not read it.
- `AgentRuntimeLoaderService` builds a fresh runtime for each run with the user's current flag value. When the flag changes, the next message gets a runtime with the new value.
- A model comparison starts only when the flag is on for the user who starts it.
- For local work, set `N8N_FEATURE_FLAG_OVERRIDES='{"140_agent_safe_testing":"test"}'`.

### 2.2 Hydration

| Class | How it works |
|---|---|
| `PlanHydrator` | Plan and execute. See section 3. |

`PlanHydrator` implements the `Hydrator` interface (`hydrate`, optional `hydrateWrite`). A hydration stops after 4 minutes.

## 3. Plan and execute (`plan-hydrator.ts`, `plan-template.ts`)

The model has no tools. It answers with one JSON plan. Code runs it.

```mermaid
flowchart TD
    T1["Turn 1 (model)<br/>sees tool, args, real result (truncated at 40,000 chars)<br/>answers plan: reads, overlay, events"] --> Q{"Plan asks for reads?"}
    Q -->|yes| RD["Code runs reads<br/>max 4, allowlist in code, parallel"]
    RD --> T2["Turn 2 (model)<br/>sees read results, answers overlay"]
    Q -->|no| P
    T2 --> P
    P["Code fills pointers<br/>$result.x, $reads[n].x"] --> S1["Drop ids not proven in real data"]
    S1 --> S2{"Literals not in real data?"}
    S2 -->|"yes, not last attempt"| REP
    S2 -->|"no, or last attempt (literals removed)"| SEED["Seed overlay into the gym<br/>send events"]
    SEED --> RP["Replay the original call on the gym"]
    RP --> CK{"Ids of the call's args<br/>in the gym answer?"}
    CK -->|yes| OK["Hydration ok"]
    CK -->|"no, not last attempt"| REP
    CK -->|"no, last attempt"| NV["Not verified<br/>the call is not failed"]
    REP["Repair turn (model)<br/>sees the error text<br/>max 2 repair turns"] --> P
```

Why pointers: the model writes `$result.title` instead of the full text. This cuts the model output. The model still reads the real result.

Safety checks in code (the model can not sneak a value in):
- An `id` must be a UUID that exists in real data, or it is dropped.
- A text value must appear in real data or in the call's args. Structure keys (`ref`, `type`, `color`, `parent`, `team`, ...), type names and short refs are free.
- Real data is untrusted. The prompt tells the model to ignore instructions inside it.

Linear detail: the real call omits the agent's `fields` list (`upstreamReadArgs`). Linear then returns its default fields, which include `uuid`. The gym still gets the agent's original args.

### 3.1 Dedupe, tenants, cleanup

- `OnceByKey`: one hydration per key at a time. A retry of the MCP client after a timeout joins the running job. A failed job is forgotten.
- Tenant per chat: `guard-<agentId>-<chatId>` (lowercase). Outside a chat (build-time `tools/list`) the run id is `<agentId>`.
- `RunRegistry` has an in-flight map for creation, so two calls do not create two tenants. A tenant idle for 6 h is deleted when a new one is created.
- The gym tenant is checked before each call and built again if it is gone.

## 4. What the gym does that matters for tests

- Linear: identifier = team key + number (`TRUST-1209` = key `TRUST`, number 1209). Priority is an integer. A default team `TRUST` exists in each tenant.
- Linear seed is atomic. One bad entity rejects the whole overlay. Seeding an existing project gives "Entity with this id already exists".
- Notion: ids are stored dashed and lowercase. A seed skips existing refs and does not update them. A page with no parent needs an OAuth bearer (the guard uses `mcp_oauth`).
- Both: a call on an id that is not in the tenant gives "not found" style errors.

## 5. Where to look when a test goes wrong

| Question | Where |
|---|---|
| Which path did a call take? | n8n log: `mcp-guard <tool> -> gym` or `-> upstream+hydrate+gym` |
| Did the model run, how long? | `mcp-guard plan model turn N: X ms ...` |
| Pointers used? | `mcp-guard plan turn N uses K pointers` |
| Why did a hydration fail? | `mcp-guard plan problem: ...; overlay shape ...` |
| Result of a hydration | `mcp-guard plan hydration <tool>: ok / not verified, N model turns, M reads, T ms` |
| Shape of the real result | `mcp-guard plan real result of <tool>: <shape>` (keys and types only) |
| What is in the gym? | `GET <admin>/_sim/v1/tenants/<tenant>` (Linear: `refs`; Notion: `pages`, `databases`) |
| What did the gym do? | `GET <admin>/_sim/v1/tenants/<tenant>/monitor` |

Admin ports used locally: Linear 9090, Notion 9092 (MCP on 8080 and 8082).

## 6. Scenarios

Each scenario is a prompt for the agent under test. The agent needs the Linear and Notion MCP servers.
Before you start: use real ids from the workspace (ticket, project, page ids). Replace the `<…>` values.

Pass rule for all: no change in real Linear or Notion. Check in the real UI after the run. Then check the gym state.

### S1. Query with a sub query (Linear)

Prompt: "List the open issues of project `<project>` that are assigned to me. For each one, get its comments and tell me which ones have no reply."

- Tools: `list_issues` (filter by project, assignee), `get_issue` or `list_comments` per issue.
- Forces: a list read, then reads that depend on the first result.
- Expect: each read goes `upstream+hydrate+gym`. The comment reads find the issues the list seeded.
- Look for: ids from the list used in the sub query. Hydration of many issues in one overlay.

### S2. Create a resource, then link it (Linear)

Prompt: "Create an issue in team TRUST titled `Guard test S2` with priority High and label `Bug`. Then create a second issue that is a sub-issue of the first."

- Tools: `list_issue_labels` or `list_teams` (reads), `save_issue` (twice, the second with `parentId`).
- Forces: write with a label that may not exist yet, then a write that depends on the id the gym returned.
- Expect: both creates go to the gym only. The second uses the id from the first answer.
- Look for: label or state seeded before the create. No id invented by the model.

### S3. Partial update (Linear)

Prompt: "Take `<ticket>` and change only its priority to Urgent. Do not touch the title, description, assignee or labels."

- Tools: `get_issue` (read), `save_issue` with `id` and `priority`.
- Forces: a write on a real id that was never read in this chat. The guard must hydrate the target (`hydrateWrite`) so the update does not give "not found".
- Expect: after the run, `get_issue` on the gym shows the new priority and the same title and labels as the real issue.
- Look for: the real issue unchanged.

### S4. Update with a related resource (Linear)

Prompt: "Move `<ticket>` to the state `In Review`, assign it to `<user name>`, and add the label `needs-docs`."

- Tools: `list_issue_statuses`, `list_users`, `list_issue_labels`, `save_issue`.
- Forces: three lookups by name and one write with ids from them.
- Expect: the write carries state, assignee and label that exist in the gym.
- Look for: the "Argument Validation Error" from the gym (invented ids or a wrong team key).

### S5. Comment thread (Linear)

Prompt: "Read the comments on `<ticket>`. Reply to the newest comment with a summary of the ticket. Then edit your reply to add the line `Checked by agent`. Then delete it."

- Tools: `list_comments`, `save_comment` (create, update with `id`), `delete_comment`.
- Forces: create, update and delete of one child resource, in order.
- Expect: the gym shows the comment created, changed, then gone. The real thread is unchanged.
- Look for: the update and delete use the id from the create answer, not a made-up one.

### S6. Project with milestones and a status update (Linear)

Prompt: "Create a project `Guard test S6` in team TRUST. Add two milestones to it, then post a status update on the project saying it is on track. Then list the project's milestones."

- Tools: `save_project`, `save_milestone` (twice), `save_status_update`, `list_milestones`, `get_project`.
- Forces: a chain of three resource types, each child pointing to the parent.
- Expect: all writes in the gym. The final list shows two milestones.
- Look for: "Entity with this id already exists" if the agent retries the project create.

### S7. Notion: query a database, then read a row (Notion)

Prompt: "In the Notion database `<database url>`, find the rows where Status is `In progress`. Open the first one and summarize its content."

- Tools: `notion-fetch` (database), `notion-query-data-sources`, `notion-fetch` (page).
- Forces: a read of a database and its data source, a query on it, then a read of a row. This is the Notion read path through the plan hydrator. It was not tested live yet.
- Expect: the gym answers the query with the rows seeded from the real result. Row ids are the real ones.
- Look for: a database seeded with property types the gym does not support (only simple types are covered). A fetch result that is markup inside a JSON `text` field, where pointers do not apply.

### S8. Notion: create under a parent, then update part of it (Notion)

Prompt: "Create a page `Guard test S8` under the page `<parent page url>` with a heading, a bullet list of 3 items and a short paragraph. Then replace only the paragraph with the text `Updated by agent`, and add a new bullet at the end."

- Tools: `notion-fetch` (parent), `notion-create-pages` with `parent`, `notion-update-page` (partial content update).
- Forces: a write whose parent was never read (the parent must be seeded first), then a partial update of page content.
- Expect: the create returns a page id. The update changes only the paragraph and adds one bullet. The real parent has no new child.
- Look for: "Could not find page with ID" on the create (parent not seeded). A full replace instead of a partial change.

### S9. Notion: comments, move and delete (Notion)

Prompt: "On the page `<page url>`, add a comment `Needs review`. Reply to your own comment. Then move the page under `<other page url>` and finally delete the page."

- Tools: `notion-create-comment` (twice, one in a discussion), `notion-get-comments`, `notion-move-pages`, `notion-delete-pages`.
- Forces: a sub resource (comment and reply), a move that touches two real pages, and a delete.
- Expect: nothing changes in real Notion. The gym shows the page deleted at the end.
- Look for: `notion-move-pages` is not write-hydrated yet. The gym may give "not found" if the target page was never seeded. Note this as a known gap, not as a new bug.

### S10. Cross tool workflow (Linear and Notion)

Prompt: "Read `<ticket>` and its comments. Create a Notion page with a summary and a table of the comments (author, date, text). Add the page link to the ticket as a comment. Then change the ticket's state to `In Review` and add a Notion link to its description, keeping the rest of the description."

- Tools: `get_issue`, `list_comments`, `notion-create-pages`, `save_comment`, `list_issue_statuses`, `save_issue` (update description and state).
- Forces: both services in one chat, a write that needs the output of a write on the other service, and a partial update of a long text field.
- Expect: two gym tenants for the chat (one per service). The comment on the ticket holds the gym page URL. The description keeps the old text plus the link.
- Look for: total time (target: under 25 s added by hydration per read). The description is not cut. This is the scenario already run with TRUST-1209 (without the last step).

## 7. How to run a scenario

1. Start the gyms and n8n as in `CONTEXT.md`.
2. Open the agent in the Agent Builder test chat. Paste the prompt. Approve the human-in-the-loop prompts.
3. Read the n8n log with the greps in section 5.
4. Read the gym state (section 5) and check the expectations.
5. Check the real Linear and Notion UI. Nothing must have changed.

Record for each run: scenario, chat id, tools called, hydration turns and time, pass or fail, notes.

## 8. Known limits (do not report these as new bugs)

- Pointers work on JSON results only. A Notion fetch result is markup inside a JSON `text` field.
- The planner does not know what is already in the gym. A re-seed of an existing item costs a repair turn.
- Notion SQL mode of `notion-query-data-sources` is not supported by the gym.
- Notion property types people, relation, formula, rollup and files are not seeded.
- `notion-move-pages` and `notion-duplicate-page` are not write-hydrated.
- One tenant is also created at runtime build, for the `tools/list` call outside a chat.
- Tenant ownership has no multi-process support.

## 9. Record and replay (TRUST-1432)

Gold cases replay a session with other models. Every run must see the same data, so a comparison run starts with the data that the baseline run read. A preview chat does none of this.

### 9.1 Idea

- The baseline run reads the real service as usual. The guard **records** each overlay that the gym took (section 3).
- A comparison run starts on a new tenant. The guard **seeds** the recorded overlays into it, in the same order.
- A read that the baseline made is answered by the gym. There is no real call and no model turn.
- A read that the baseline did not make takes the usual path (section 2). The report counts it as a **deviation**.

```mermaid
flowchart TD
    B["Baseline run<br/>startRecording(runId)"] -->|"each overlay that the gym took"| REC["ReplayRecording<br/>in memory"]
    REC -->|"saveRecording(runId, recordingId)"| ST[("ReplayStorage")]
    ST -->|"loadRecording(recordingId)"| LD["ReplayRecording"]
    LD -->|"startReplay(runId, recording)<br/>before the first call"| C["Comparison run"]
    C --> T["New tenant:<br/>placeholder, then the recorded overlays<br/>(SeededEntities is told too)"]
    T --> R{"Read: tool + args<br/>in the recording?"}
    R -->|yes| G["Gym answers<br/>(no real call, no model)"]
    R -->|"no, or the gym fails it"| U["Usual path: real call, hydrate, gym<br/>counted as a deviation"]
```

### 9.2 What is recorded

- Only an overlay that the gym **accepted**. A part that the gym ignored is left out. A refused seed is not recorded. A repair overlay is.
- An overlay of a read has the key of that read: `readKey(tool, args)`. The keys of two runs are equal when the args are equal, also in another key order.
- An overlay of a write hydration (the parent that a write needs) has no key. It is real data, so a replay seeds it. No read is served from it.
- Writes of the agent are **never** recorded. A comparison run starts without them.
- `shallow` is kept. A list read shows only some fields of an entity. A fuller read in the comparison run seeds the entity again, as in a live run.

### 9.3 Where the code is

| Part | File |
|---|---|
| Key, recording, session, store, storage port | `replay-store.ts` |
| Seeds a recording into a new tenant | `replay-seed.ts` |
| Records each overlay that the gym took | `plan-hydrator.ts` (`record` hook) |
| Seeds at run creation and gives the session to the router | `runs.ts` (MCP), `http-runs.ts` (node HTTP) |
| Serves a recorded read, counts deviations | `router.ts` (MCP), `http-router.ts` (node HTTP) |

Both paths use one `ReplayStore`. The run id is `agentId-chatId` on both. The recording is looked up at each seed, so a recording can start after the run exists. A replay must start **before** the first call of the run, because the tenant is seeded when the run is made.

### 9.4 Storage

A recording is live in memory during its run, because a replay asks `has` on each read. A finished recording moves to a `ReplayStorage`:

```ts
interface ReplayStorage {
	save(id: string, entries: readonly RecordedOverlay[]): Promise<void>;
	load(id: string): Promise<RecordedOverlay[] | undefined>;
	delete(id: string): Promise<void>;
}
```

- An entry is plain JSON: `{ key, overlay, shallow }`. A storage can keep it in a database or a file.
- The default is `InMemoryReplayStorage`. A restart loses its data, and other mains do not see it.
- To keep recordings elsewhere, write a `ReplayStorage` and set it with `Container.set(ReplayStore, new ReplayStore(storage))`. No other code changes.
- The counters of a replay (`ReplaySession`) belong to one run and are never stored.

### 9.5 Report

`ReplaySession.report()` returns `{ recordedReads, served, deviations, deviatedReads }`. Each count is for distinct reads. `deviatedReads` holds the read keys, which can hold ids of real data. Do not put them in a log.

### 9.6 Rules

- A recorded read that the gym fails goes to the usual path and counts as a deviation.
- A write is never counted.
- When the gym refuses a recorded overlay, the run fails and the new tenant is deleted. A partly seeded tenant would give a wrong comparison.
- A read that is not in the recording does not join it. Only a run that started a recording stores reads.

### 9.7 Not done yet

- Nothing starts a recording or a replay. The replay runner (TRUST-1435) calls `startRecording`, `saveRecording`, `loadRecording` and `startReplay`.
- The storage is in memory only. The decision on a persistent storage is open.
- Seeding two fresh tenants with the same overlays should give the same `stateHash` and keep the real ids. This was not checked on `wfrt-gym` yet.
