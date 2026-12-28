# Model comparison

A user marks good sessions as gold cases, picks other models, and clicks **Compare**. This folder replays
the gold cases on the baseline and on each candidate model, and builds a report: how often each model
reached the goal, what a run cost, how long it took, and how far it left the data of the baseline
(TRUST-1435). The gold cases come from `../gold-case/` (TRUST-1436).

```mermaid
sequenceDiagram
    participant UI as Sessions page
    participant API as AgentModelComparisonController
    participant P as ModelComparisonPlanner
    participant R as ModelComparisonRunner (background)
    participant C as GoldCaseConversationRunner
    participant S as ReplayStore (DbReplayStorage)
    participant G as SessionGoalChecker

    UI->>API: POST model-comparisons/estimate
    API->>P: plan (no goals)
    P-->>UI: cases, runs, rough cost
    UI->>API: POST model-comparisons
    API->>R: start
    R->>P: plan (no goals)
    R-->>UI: 202 with the id, the comparison is queued
    R->>P: resolveGoals (in the job: finds the missing goals, skips the others)
    loop each gold case
        R->>C: baseline run 1, reads are recorded
        C->>S: startRecording, then saveRecording
        par up to 3 runs
            R->>C: other runs, candidates on the model override
            C->>S: startReplay (a fresh gym tenant per run)
        end
        R->>G: check the replayed session
        R->>R: usage of the session, then one row per run
    end
    UI->>API: GET model-comparisons/:id (polls)
    API-->>UI: report built from the rows
```

The runner stores the session of a run when the run starts. The editor reads that session while the run
goes on and shows its steps. The report adds the goal of each case and the reason of each verdict. It
leaves both out for a session that the user cannot read, as it does for the case title.

## What each part does

| Part | Job |
| --- | --- |
| `comparison-planner.service.ts` | Checks a request and makes the plan. It refuses a request that cannot run, with a reason. |
| `model-comparison-runner.service.ts` | Runs the plan in the background and stores a row for each run. |
| `db-replay-storage.ts` | Keeps the recorded reads in the database (`ReplayStorage` of TRUST-1432). |
| `comparison-report.ts` | Builds the report from the rows. A pure function. |
| `model-comparison.service.ts` | The read side: report, list, remove. |
| `../gold-case/` | The gold cases: state, source, and the replay of one case. |

## Tables

| Table | Holds |
| --- | --- |
| `agent_gold_case` | One row for each gold session of an agent. `gold` or `rejected`. The user messages and the goal. |
| `agent_model_comparison` | One request: the baseline, the candidate models, the repeats and the status. |
| `agent_model_comparison_run` | One replay of one case on one model. Its session, verdict, cost, tokens, latency and deviations. |
| `agent_model_comparison_recording` | The reads that the first baseline run of a case recorded. Deleted with the comparison. |
| `agent_quality_check_schedule` | One row for each agent with scheduled checks: the cadence, the spend cap, the user the checks run as and the outcome of the last check. |

A run keeps the original session and a title of the case, so the report stays readable after the user
removes a gold case. The replayed sessions stay when a comparison is deleted.

## Routes

All routes are under `/projects/:projectId/agents/v2/:agentId`. Every handler checks the
`165_agents_model_comparison` flag. The flag is on by default in development.

| Route | Scope |
| --- | --- |
| `PUT threads/:threadId/gold-case` | `agent:update` |
| `GET gold-cases` | `agent:read` |
| `POST model-comparisons/estimate` | `agent:read` |
| `POST model-comparisons` (answers `202`) | `agent:execute` |
| `GET model-comparisons`, `GET model-comparisons/:id` | `agent:read` |
| `POST model-comparisons/:id/cancel`, `DELETE model-comparisons/:id` | `agent:update` |
| `GET quality-check-schedule` | `agent:read` |
| `PUT quality-check-schedule` | `agent:update` (the service also checks `agent:execute`, because the checks run as the user who saves) |
| `DELETE quality-check-schedule` | `agent:update` |

## Rules

- A comparison starts only if safe testing is on for the user (the `140_agent_safe_testing` PostHog flag,
  which also turns the MCP guard on) and the instance is not in queue mode. A replay must never write to a
  real service.
- The runs are (1 + candidates) × repeats × cases. The limit is 200. The repeats are 1 to 5, and the
  candidates are 1 to 10. The request schema caps the same limits, so a large request stops before the
  planner.
- An agent has at most one queued or running comparison. An instance runs at most 5 comparisons. A start
  above a limit gets a 409. On one instance the check is atomic. Two mains that start a comparison of one
  agent at the same moment can both pass it.
- The job finds the missing goals before it makes the runs, so the start request makes no model call. A
  case with no goal is skipped, and the report lists it. When no case has a goal, the comparison fails with
  the reasons, and the report still lists the skipped cases. The goal comes from the session goal check on
  the original session, and it is stored.
- A delete cancels the job and waits for it to end (at most 30 seconds) before it deletes the rows. A
  comparison that is still unfinished after the wait is not deleted (409): its job did not end in time, or
  another main runs it.
- The baseline is the saved model of the agent. A candidate that is the same model with the same credential
  is refused.
- The achieved rate is achieved runs divided by graded runs: achieved, not achieved and agent error runs.
  Inconclusive runs and the other failed runs (the setup, the simulated user or the replay failed) are not
  in it, and the report shows them apart. When no run was graded, there is no rate. Means use completed runs only. The latency of a run is the time of the model: the time of
  each execution of the session, without the time inside its tool calls. A tool can be slow for reasons
  that have nothing to do with the model, such as the first baseline run of a case, which reads from the
  real services. So every completed run counts. A cost that has no price is shown as n/a with the number
  of runs it covers.
- Every run of a case is graded against the goal of the original session. The goal check does not look
  for the goal again in the replay, so the simulated user cannot change it.
- A user only sees and replays the gold cases whose original session they can open. The other cases are
  skipped with a reason and no title. The report also leaves out the title of a case whose session the
  reader cannot open.

## Scheduled checks

`../quality-check/` runs a comparison on a schedule (TRUST-1600). A user saves `weekly`, `monthly` or
`disabled`, with a spend cap of more than 0 and at most 100 USD.

- A check reads the tried models when it starts: the newest completed comparison of each model against
  the model of now. A manual comparison counts when it has one model. A completed scheduled check
  counts for each of its models. So a model that the user tries later is in the next check, with no
  new save. The checks run as the user who saves. A `weekly` or `monthly` save is refused when the
  agent is not published, no model was tried, the check of the models of now cannot fit the run limit,
  the cost cannot be estimated, the estimate is above the cap, or the durable scheduler is off. A
  `disabled` save is always accepted.
- A check holds every tried model, so it can be larger than each comparison that tried them. It is
  fitted to the limits: at most 10 models (the newest), then fewer repeats, then fewer models. When one
  model on one repeat is still above 200 runs, the save is refused and a due check is skipped.
- The job has the owner type `agent-quality-check`. Its time comes from the agent id, so checks of many
  agents do not start at the same moment. Missed checks (n8n was down) run once, late.
- When a check is due, the handler skips it, with a reason on the schedule, when the agent is not
  published, the user is gone, disabled or cannot run the agent, the flag is off for the user, no tried
  model is left, the estimate is above the cap, or the comparison cannot start. It drops a model whose
  credential the user cannot use.
- A check is one comparison with all the tried models, marked `trigger: 'schedule'`. It starts no run
  after its runs cost the cap. A run with no price counts at the cost of the original session of its
  case. A run that was cancelled before it started counts nothing. Up to 3 runs that are in flight can go above the cap. A comparison that the cap stopped is
  `completed`, with the reason in `error`.
- When a check ends `completed`, an older scheduled comparison of the agent is deleted, with its
  replay sessions, only when the new check has a finished run of each of its models. So a model that
  the new check left out (its credential went away, or the run limit dropped it) or that the cap
  stopped before it ran keeps its older result. A comparison that a replay claimed is not deleted, and
  a session that a gold case reads is kept. A failed or cancelled check deletes nothing. Manual
  comparisons stay.
- A replay sets `replayedAt` on the comparison. The list says `replaying` while it runs, so the
  Quality tab does not take a replay of a scheduled check for a new check.

## Limits

- Only the guarded services are simulated. A tool outside the guard runs as it does in the preview chat,
  and can have side effects.
- A replay is a real preview session. It shows in the Sessions list and in the preview chat list, with the
  title `Replay: <model> #<n>`.
- A restart ends a running comparison. A running job writes a heartbeat to its comparison every 30
  seconds. Every instance marks a comparison failed when it has no heartbeat for 2 minutes, so a
  comparison that another main runs stays. The recordings of a failed comparison stay.
- A cancel or a delete stops a job only on the instance that runs it. In multi-main, a request that
  reaches another main does not stop the job.
- A recording holds real data that the baseline run read. It is stored in the n8n database, like the tool
  results of a session. A recording above 8 MiB is refused.
- The simulated user reports no usage, so its cost is not in the report. `judgeCostUsd` is the cost of the
  goal check only.
- The goal check can be wrong. Its agreement rate is not measured yet (TRUST-1434).
- The Postgres schema docs (`docs/generated/postgres-schema`) are not regenerated for the new tables. Run
  `pnpm db:schema:docs` where Docker runs.

## Tests

From `packages/cli`:

```sh
pnpm test src/modules/agent-evals --maxWorkers=1
pnpm test:integration test/integration/agents/model-comparison.test.ts --maxWorkers=1 --hookTimeout=180000 --testTimeout=180000
```

The integration test runs a whole comparison on the real runner, orchestrator, goal check and database. The
model and the simulated user are scripted, and no guarded tool runs, so the gym is not needed. The
frontend tests are in `packages/frontend/editor-ui/src/features/agents/__tests__/`.
