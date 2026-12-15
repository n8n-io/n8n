---
title: Agent publication
last_reviewed: 2026-12-03
contact: bjorger
---

# Agent publication

On [Start here](README.md), you clicked **Publish** on your agent. On this page, we follow that click through the backend.

```mermaid
sequenceDiagram
    autonumber
    participant E as Editor<br/>(browser)
    participant M as Any main
    participant DB as Database
    participant O as Other mains
    E->>M: POST<br/>.../agents/v2/:id/publish
    M->>M: check user, lock,<br/>agent version
    M->>DB: publish agent version
    M-)O: ask to clear cached agent
    M->>M: start triggers
    M-->>E: 200
```

## Versions

Like a workflow, an agent has a **draft** and a **published version**, which answers messages in production. The draft can follow the latest version of a skill without creating a saved agent version. If the skill versions change, publishing the draft saves a new agent version. Republishing an older version keeps the skill versions of that agent version.

## Checks

Before the publication, the main runs these checks:

- The user may publish agents in the project, and no other browser tab is editing the agent.
- No policy refuses the agent version, and its configuration (e.g. tools) is valid.
- Each **chat integration** of the agent version can start. A chat integration allows the users of a chat app, e.g. Slack, to send messages to the agent. A chat integration cannot start if, say, another agent is already using the same credential.

If any check fails, the previous version stays published.

## Save

The main saves the agent version as the published version. If another user published the agent at the same moment, the main answers 409, and the user must try again.

Each main keeps the agents that it ran recently in a cache, ready to answer. The main therefore asks the other mains over pubsub to clear the agent from their caches. The next message on any main then reaches the new version.

## Agent triggers

Three kinds of **triggers** can start a published agent: chat integrations, the API channel, and schedules. A chat integration starts the agent when a user of the chat app sends a message. The API channel starts it on an HTTP request. A schedule starts it at set times.

The main starts the triggers of the published version, and asks the other mains to start their chat integrations. Then the main answers the editor.

### One-time task schedules

When you create a task at `POST /projects/:projectId/agents/v2/:agentId/tasks`, supply either a five-field `cronExpression` or a future `runAt`. Use an ISO 8601 timestamp with `Z` or a UTC offset. For example, `2026-12-25T14:00:00+01:00` with `timezone: "Europe/Berlin"` runs at `13:00 UTC`. The API returns the instant in UTC and keeps the IANA timezone for display. On PATCH, setting one schedule clears the other. Omit both fields to edit an expired task.

Publish the agent to apply a new time or a change to the task's `enabled` flag. Deleting a one-time task or unpublishing the agent cancels the pending run. **Run now** uses the draft and does not consume the scheduled run.

On startup and publication, n8n schedules only future instants. It does not catch up after downtime. A running scheduler can dispatch within the scheduler's misfire grace window (60 seconds by default). Before dispatch, the main records a unique claim for the agent, task and instant. A crash after this write can prevent execution, but no main retries the same instant. `GET .../tasks` returns `lastRunAt` for the latest one-time dispatch, not successful completion or manual runs. An expired time without a corresponding dispatch was missed. The task and its threads remain available.

| Trigger | Where it runs |
|---|---|
| Chat integration | On every main, or only on the leader if the integration polls or keeps a connection open |
| API channel | On the main that receives the HTTP request |
| Schedule | On the leader |

In your session from [Start here](README.md), your agent had no triggers, so the main started nothing.

## Outcome

If a chat integration fails to start (e.g. because the chat app is down), the publication still succeeds, and the main answers 200. A 200 therefore means that the agent version is published, not that every chat integration runs.

Each main regularly compares the chat integrations that run on the main with the published version, and starts any that are missing.

## Quiz

1. Two users publish the same agent at the same moment. What happens?
   - A. Both publications succeed, and the last one wins.
   - B. One succeeds, and the other gets 409.
   - C. The leader merges the two versions.
   - D. Both fail, and the agent stays unpublished.
2. A user publishes an agent with a Slack chat integration, and Slack is down. What happens?
   - A. The publication fails.
   - B. It succeeds, and Slack connects later.
   - C. The main waits until Slack is back.
   - D. n8n removes the chat integration from the agent.
3. How does a workflow publication differ from an agent publication?
   - A. Only a workflow publication uses an outbox.
   - B. Only an agent publication runs policy checks.
   - C. Only a workflow publication uses a transaction.
   - D. They do not differ.

<details>
<summary>Answers</summary>

1. B. The main detects the second publication, so the second request fails.
2. B. A failed chat integration does not make the publication fail. Each main starts the missing chat integrations later.
3. A. Agent publication does not go through an outbox. The main starts the triggers, and then answers.

</details>
