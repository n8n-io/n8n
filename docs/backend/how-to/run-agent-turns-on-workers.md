---
title: Run agent turns on workers
last_reviewed: 2026-12-30
---

# Run agent turns on workers

In [queue mode](../how-n8n-runs.md#workers), workers can run agent turns as well as workflow executions. For now this is opt-in: set `N8N_AGENTS_RUN_ON_WORKERS=true` on every main and every worker. A main with the setting sends agent turns to the `agent-turns` queue whenever a worker with the setting can take them.

`N8N_AGENTS_RUN_ON_WORKERS` is temporary. It will be removed once agent turns on workers is the default. Without it, mains run every agent turn, as before.

## What runs where

| Work | Main | Worker | Webhook process |
|---|---|---|---|
| Accept chat messages, app chats and webhook channel calls | yes | no | no |
| Run agent turns from n8n Chat, the editor preview, apps, the Responses API and webhook channels | only without workers | yes | no |
| Run agent turns from Slack, Teams, Telegram and Linear | only without workers | yes | no |
| Run scheduled tasks, wakes, tool approvals and workflow tool resumes | only without workers | yes | no |
| Run n8n Assistant turns, with the cloud browser | yes | no | no |
| Run Discord and WhatsApp turns | yes | no | no |
| Run evaluations and simulations | yes | no | no |

An agent turn inside a workflow, such as a Message an Agent node, runs where the workflow execution runs.

A worker with the setting advertises that it runs agent turns once it pulls jobs. When no worker advertises it, or a main does not have the setting, that main runs every turn itself. During a rollout, a main and its workers that differ in the setting never leave turns waiting: the turns run on mains.

The limits and busy rejections below apply with or without the setting.

Discord and WhatsApp stay on mains because their connections live there. The Assistant and its cloud browser only exist on mains.

## Settings

| Variable | Where | Default | Meaning |
|---|---|---|---|
| `N8N_AGENTS_RUN_ON_WORKERS` | every main and worker | `false` | Temporary. Lets agent turns run on workers. |
| `N8N_AGENTS_WORKER_CONCURRENCY` | every worker | `30` | Agent turns that one worker runs at the same time, with `N8N_AGENTS_RUN_ON_WORKERS` set. Background sub-agents count too. `0` means this worker runs no agent turns. |
| `N8N_AGENTS_MAIN_MAX_TURNS` | every main | `20` | Agent turns that one main runs at the same time. It also limits the chat messages that one main accepts at the same time. |

These limits are fixed:

- The limit is 200 waiting turns per main, or 200 waiting jobs in the shared queue for workers. At the limit, n8n rejects new chats and channel calls as busy, with a `Retry-After` time.
- A main waits up to 10 seconds for room to accept a chat message. Once saved, the message can wait longer than 60 seconds.
- An app chat or a webhook channel call waits up to 60 seconds for its turn to start. Scheduled tasks and workflow runs wait up to 5 minutes.
- One main keeps at most 200 live chat streams. Over that, the chat loads the reply when it is ready.
- At or above `N8N_MEMORY_GUARD_HOLD_LEVEL` (default `0.8`), a main opens no new live streams. If it already runs a turn, it also holds new turns. This check runs even when the memory guard is off.

`N8N_AGENTS_TURN_TIMEOUT` stops a turn that runs longer than the given number of seconds. The default of `0` means no limit.

Use database or S3 storage for binary data, so that workers can read agent files.

## Sizing

A turn spends most of its time waiting for the model. A worker with one CPU core and 1 GB of memory runs 30 turns with room left for tools. Give workers more CPU before you raise their concurrency.

Add workers when turns wait. Check `n8n_agent_turn_queue_jobs{state="waiting"}` for jobs that wait in the shared queue. Mains need little room for agent work once workers run the turns.

## Restarts

On shutdown, a worker stops pulling agent jobs and waits for its running turns. A main waits for the turns that its callers still follow on a worker. Turns that do not finish in 70% of `N8N_GRACEFUL_SHUTDOWN_TIMEOUT` are marked interrupted, and n8n Chat tells the user to send the message again.

## Metrics

With Prometheus metrics on, each metric name starts with `N8N_METRICS_PREFIX`. A process reports job counts if it has the agent queue open.

| Metric | Meaning |
|---|---|
| `agent_turns_started_total{location}` | Turns that started, on a main or a worker |
| `agent_turns_rejected_total{reason}` | Turns that a main rejected as busy |
| `agent_turns_held_total{reason}` | Checks in which a main left a turn in the queue |
| `agent_turn_queue_jobs{state}` | Jobs that wait or run in the agent queue |
| `agent_active_turns` | Turns that run in this process now |
