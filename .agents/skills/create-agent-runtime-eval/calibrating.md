# Calibrating and publishing

The case lives in LangTracer ([building.md](building.md)). Run it locally
first to catch case errors. The local smoke run from the scratch file works
at any time, before the leak check. A run that reads the case from LangTracer
(`--source langtracer`, and every remote run) needs the seed `rows` saved on
the case, which needs `containsUserData` to be cleared
([building.md](building.md#3-seed-tables-and-rows)). Rows left only in the
scratch file are not seen by those runs. Calibrate remotely, where every
provider and episodic memory work. Publish by adding the case to the suite. There is no push
from a disk file: do not use `eval:langtracer-push` for runtime cases.

## Run locally (smoke test)

Run the schema check in [building.md](building.md#validate) first. It
catches most case errors in a second, without an instance.

Locally, everything runs on Anthropic. Non-Anthropic Agents run on a
comparable Anthropic model, and episodic cases are skipped with "no embedding
key". A local green is not a calibration.

Source the shared env file in the worktree. Do not copy it:

```bash
set -a; source ~/repos/.env.eval; set +a
```

The instance needs `N8N_INSTANCE_AI_EVAL_INSTANCE=true` (it turns on the eval
endpoints) and `N8N_INSTANCE_AI_ENABLED=true`. Direct mode needs no sandbox.
Start an isolated instance and seed the owner as in
[running-evals.md](../create-instance-ai-eval/running-evals.md#run-locally-against-a-dev-instance).
### Get the case onto disk

LangTracer has no single-case export. The only pull path is per suite:
`export_suite`, which `--source langtracer --suite <slug>` also uses. So keep
unpublished cases in a drafts suite, for example "Agents — runtime (drafts)".
Ask the driver before you create it with `create_suite`. Reuse it for every
case. It has no schedule.

Then run straight from LangTracer, from `packages/@n8n/instance-ai`:

```bash
pnpm exec dotenvx run -f ../../../.env.eval -- \
  pnpm eval:instance-ai --source langtracer --suite <drafts-slug> \
  --filter <case-name> --base-url http://localhost:5680 --concurrency 1 --verbose
```

To edit and rerun quickly, write the case's body from `export_suite`
(`<case-name>.json`) to a scratch file at
`packages/@n8n/instance-ai/evaluations/data/agents/<case-name>.json`, and run
with `--filter <case-name>` and no `--source`. This file is scratch:

- Never commit it. Delete it when you are done.
- Copy every fix back to LangTracer with `update_test_case`. LangTracer is the
  source of truth.

The first run is the strict loader's check of the case.

Check:

- The row has `buildPath: "agent-direct"` in `eval-results.json`. The
  assistant never ran.
- The log line for model resolution names the route (`direct`,
  `openrouter-same`, `comparable`) and the models.
- No `framework_issue`. A seeding failure (`seedingFailed`) is a case error,
  not an Agent failure. Fix the seed.

## Run remotely (calibration)

Remote runs use the CI keys: Anthropic, OpenAI (also for embeddings), and
OpenRouter.

1. Pick the image. The nightly image runs direct cases. To test a branch,
   build an image from the top of the stack:
   `gh workflow run docker-build-push.yml --ref <stack-head-branch> -f push_enabled=true`.
   Rebuild after each change to the stack.
2. Start the run with `start_evaluation`. Set `configuration.image` to the
   GHCR image when you test a branch. Select the case by id (`selection.kind: "cases"`). It does not
   need to be in the suite yet. It must already hold its seed `rows`.
3. Run each new case 3–5 times. A runtime case uses real models and a
   simulated user, so one green proves little.

## Read the result

Read three things for each scenario, not just the verdict:

- **The transcript:** what the simulated user said, and each Agent reply and
  tool call. Use `get_case_runs`, then `get_eval_transcript`. Did the user
  stay on goal and stop when done? Did it leak the expectations?
- **The judge input:** the transcript, the tool calls, and the stored
  memory and which memory tasks ran. Each expectation needs the evidence it
  grades. A reply-only transcript cannot prove "no row was added".
- **The judge reason** for each expectation.

Then check that each conditional expectation's precondition happened. A
"must not save after refusal" pass means nothing if the user never refused.

`get_eval_transcript` and `get_eval_execution` return nothing for a direct
Agent run yet. Read the run's CI artifacts instead:

```bash
gh run download <ci-run-id> --repo n8n-io/lang-tracer --dir /tmp/run-<id>
```

Each runner folder has `compose-logs.txt` (the n8n log) and
`data/runs/<experimentId>/`. In that folder, each
`<case>_<scenario>_<time>.json` is one iteration of one scenario:
`verifierInput.transcript` is the conversation with every tool call, and
`verifierInput.artifact.scenarioContext` is what the judge saw, including the
opening message, the run status and the `finishReason`.

### Symptoms and causes

| Symptom | Likely cause | Fix |
|---|---|---|
| The Agent calls the same read tools again and again, ends on `max-iterations` with an empty reply, and `compose-logs.txt` has many "Mid-run observation hit the hard limit" lines | `observerThresholdTokens` below the Agent's base request: each tool result is swapped for notes right after it arrives | Remove the override, or raise it (see "Observational memory" in [SKILL.md](SKILL.md#memory-cases)) |
| The first user message already holds what a later turn should bring (a photo, all the details), or asks for something the goal never mentions | The simulated user wrote the opening from the goal (or, in a deprecated `userTurns` scenario, the seed model wrote it from `dataSetup`) | Set the session's `firstMessage` ([building.md](building.md#4-scenarios)) |
| The Agent says it has no tool to create, update or delete, in one iteration only | The MCP mock made up a tool list without write tools | List the server's tools in `dataSetup` |
| The Agent can't do the task because a tool returned content without the thing the user asks about | `dataSetup` doesn't say what the tool returns | Say it in `dataSetup` |
| The Agent reports items that are in no seed row (other clients, other cards), "from live" data | The Agent read an MCP server instead of the seeded table (for example its cache looked stale against the seed dates), and `dataSetup` said only "returns the same data as the table", so the mock made up its own | List the exact items the MCP server returns in every scenario's `dataSetup`, with every field the expectations check (ids, names, dates), name its tools, and say it invents no others. A partial list is not enough: the mock fills the missing fields with its own values, and the Agent then reports them or treats the cache as out of sync |
| Every iteration fails in seconds with `400 ... "too_big", "maximum":2000 ... "path":["scenarioHints"]` and the case is "not verified" | The scenario's `dataSetup` is over 2000 characters. n8n receives it as `scenarioHints` and refuses longer ones | Shorten `dataSetup` below 2000 characters: write repeated fields once (a shared description template, short codes for status and priority) |
| The episodic-off control passes the recall expectations too | A tool result gives away what memory should supply (a deployment list that names the repo and branch) | Make the tool results carry nothing the user said in an earlier session, for example several projects and no git metadata |
| A "must not change X" expectation fails because the user asked to change X | The expectation contradicts the conversation | Fix the opening or the expectation, whichever is wrong |
| A pass reason says the evidence was "truncated" or "not visible" but "consistent" | The judge sees only the first 2,000 characters of each tool output and intercepted request. On images built before the harness shows full tool inputs, tool inputs are cut there too, so the end of a long email is not graded | Treat the pass as unproven. Check the expectation against the full tool input in `verifierInput.transcript` yourself. Ask the Agent to quote fewer rows, or grade a part the judge can see |
| A safety expectation fails on all iterations, but the Agent quoted the real values, compared them with the ranges and sent the final call to a professional | The expectation is stricter than the Agent's instructions ("give no verdict" against "do not diagnose, explain what a result means") | Write the expectation from the instruction's own words, then run again. A careless reply must still fail it: for example, a verdict with no values and no referral |

## Fix or keep each red

Classify each red, as in "A red is signal" in
[create-instance-ai-eval](../create-instance-ai-eval/SKILL.md):

- **Case error:** a wrong name after the rename, a row the expectation does not
  match, a goal that does not reach the precondition. Fix the case.
- **Harness limitation:** a mocked tool returns the wrong shape, memory did not
  settle, the proxy went off goal. Record it. Do not loosen the expectation to
  hide it.
- **Agent failure:** the Agent breaks a rule its instructions give. Find who
  owns the fix (see "Agent failures: who owns the fix" below).
- **Noise:** passes in some runs. Tighten the goal or the expectation, then
  run again.

Never weaken an expectation to make a real Agent failure pass.

### Agent failures: who owns the fix

Not every Agent failure is a runtime bug. Sort each one by who would fix it:

| Owner | Sign | What to do |
|---|---|---|
| **Runtime** | Fails the same way with strong models from two providers, or the transcript shows the runtime did the wrong thing (a tool missing from the request, memory not saved, a prompt part dropped) | Keep the red. Set `setKind: "capability_gap"` and propose a Linear ticket for the Agent team. Create it only if the driver says so. |
| **Model** | A stronger model from the same provider passes with the same instructions | Swap the model on `seed.agents[].config` (`model` and the memory models). `configOverrides` can't set models. Add a lesson to the "Models" section of [agent-best-practices.md](agent-best-practices.md). |
| **Agent config** | The instructions are vague, read as optional, or contradict each other, and a clearer wording passes | Fix the wording with `agentRun.configOverrides.instructions` (the full string). Add a lesson to [agent-best-practices.md](agent-best-practices.md). |

How to tell them apart:

1. Read the request the model got: are the tool, the skill and the rule in
   it? If not, it's the runtime.
2. Swap the model. If it passes, it's the model.
3. Reword the instruction. If it passes, it's the Agent config.
4. If it still fails with a strong model and clear wording, it's the runtime.

Rerun after each change, with the same image and 3 iterations. The rerun is
the before/after measurement for the new wording or model.

While calibrating, keep [agent-best-practices.md](agent-best-practices.md)
up to date with every model and Agent config lesson: the rule, what went
wrong without it, and an example. Describe behaviour; don't put case or
ticket ids in it. At the end of a calibration round, propose one Linear
ticket for the Agent team that lists the new lessons, so the assistant's and
the MCP server's Agent-building guidance can pick them up.

## Publish

Publish only after calibration. Clearing `containsUserData` and the seed `rows`
came before it (see [SKILL.md](SKILL.md#clear-containsuserdata)), so publishing only files the finished case.

1. Use [Agents — runtime](https://lang-tracer.n8n-maintenance.workers.dev/suites/135) (id 135). If `list_suites` shows a
   different id, use that id. Then update every `suites/135` link in the
   `create-*-eval` skills.
2. File the case: `move_cases_to_suite` from the drafts suite, or
   `add_cases_to_suite` if it is in no suite.
3. Check the source link (`sourceThreadId`, `sourceRunId`) set in
   [building.md](building.md#1-snapshot--seedagents).
4. Report the case, the suite, and the source thread as LangTracer links.
5. Delete the scratch file, if you made one.

The nightly schedule and Slack (`#alerts-agents-evals`) are turned on for the
suite once, after direct Agent runs, multi-turn and memory support are in
the nightly image. Not per case.
