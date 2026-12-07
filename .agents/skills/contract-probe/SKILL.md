---
name: n8n:contract-probe
description: >-
  Builds, checks and publishes a contract probe on the node contract testing
  instance: a scheduled workflow that calls one node operation against the real
  vendor API, asserts the response shape and alerts the owning team when the
  vendor changes something under the node. Use when the user asks to add a
  probe, cover a node or an operation with contract tests, watch a vendor API
  for drift, or wire a provider project into the alert chain. Needs a public
  API key for the instance or its MCP server; the UI is the fallback.
---

# Contract probe

A probe is not a unit test and not a CI job. It runs on the team's contract
testing instance, off the merge path, with real credentials, forever. One
node, one operation per probe. The guidance page in Notion ("Node contract
testing: how to add probes for your nodes", EN&P Documents) names the
instance, the Slack channel and the Linear ids; this skill holds the pattern.

## Prerequisites

- Access to the instance: a public API key (`X-N8N-API-KEY`) or its MCP
  server. Without either, do every step in the UI.
- A provider project on the instance that holds the credential for the node
  (`Microsoft`, `Google`, `Relational engines`, ...). Credentials never live
  in a personal project. No credential, no probe: ask the project owner.
- The project's `Alerts: <provider>` error workflow. If it is missing, build
  one from [reference.md](reference.md) before the first probe.

## The rules

1. One node, one operation per probe. Failure attribution must be unambiguous.
2. Scheduled: reads every 30 min, writes every 2 h, triggers always on.
   Offset the minute so one provider's probes do not fire together.
3. The node under test has Retry On Fail (3 tries, 5 s) and Always Output
   Data on. A vendor hiccup is not drift; an empty answer still runs the assert.
4. Assert shape, not values: required fields and their types. New fields pass,
   missing or retyped fields fail, an empty result fails.
5. Minimal calls: `limit` 1 to 5, never "return all".
6. Independent and contained: read probes read seed data only; write probes
   create `probe-<workflow id>-<execution id>` entities and delete them in the
   same run, teardown on both outputs; one `Sweep:` per project as backstop.
7. The error workflow is the project's `Alerts: <provider>`. No error
   workflow, no probe.
8. Build in the draft, publish when green. Manual runs never reach the error
   workflow. A published red probe opens a ticket on its first scheduled run.
9. No secrets in workflows. Credentials only through credential objects.
10. Name: `Probe: <Provider> <Node> <resource> <operation>`. Other prefixes:
    `Sweep:`, `Fixture:`, `Capture:`, `Repro:`, `Alerts:`.

## Steps

1. Find the provider project, its credential and its `Alerts:` workflow
   (public API `GET /projects`, `GET /workflows?projectId=`; MCP
   `search_projects`, `list_credentials`).
2. Build the workflow JSON from the read, write or trigger template in
   [reference.md](reference.md). Keep the Assert shape code as it is; only the
   `required` map in the Config node changes.
3. Create it: `POST /api/v1/workflows`, then
   `PUT /api/v1/workflows/{id}/transfer` with `destinationProjectId`, then
   move it into the subdomain folder. Set `settings.availableInMCP: true` if
   you run it through MCP.
4. Run it by hand until green: MCP `execute_workflow` with
   `executionMode: "manual"`, or Execute workflow in the UI. Read the
   execution and pin any shape surprise into `required`.
5. Publish: `POST /api/v1/workflows/{id}/activate`. The schedule starts, the
   error workflow is live.
6. Add the node to the coverage matrix (section 6 of the "Enterprise nodes
   list" page): project, credential, probe count, triage owner.

A trigger probe needs two workflows: the trigger with a node that records each
delivery, and a check probe every 6 h that asserts the vendor-side
subscription exists and has more than an hour left. An instance restart can
drop a subscription without any error.

## What a failure does

The project's `Alerts: <provider>` workflow (Error Trigger, Execute Workflow)
calls the shared `Probe failure handler` with the project's Slack channel id,
Linear team id, Linear state id and the error payload. The handler posts to the
channel and keeps one open `[probe] <workflow name>: <error>` ticket per probe
in the team's Backlog, label `probe`. Inside 6 h a repeat does nothing, after
6 h it comments and posts again. The project owner triages within 2 working
days: fix the node, fix the probe, or unpublish the probe and cancel the
ticket. Leave `linearTeamId` empty in the adapter for Slack-only alerts while
a project is in bring-up.

## Gotchas

- `POST /credentials` accepts only a credential type's visible fields. Read
  `GET /credentials/schema/{type}` first; hidden fields like `scope` are
  rejected. OAuth2 credentials still need one Connect in the UI by the person
  who owns the grant.
- `PUT /workflows/{id}` merges `settings` and republishes a published
  workflow. `DELETE` needs the workflow unpublished first.
- The instance keeps executions for about a week. Older failures live only in
  their tickets.
- HTTP Request probes: `responseFormat: text` plus `fullResponse: true` puts
  the body under `data` and the headers under `headers`.
- On n8n Cloud an own-app OAuth2 credential needs the central callback URL
  (shown in the credential modal) registered on the vendor app, not the
  instance URL.
- Graph list endpoints refuse `$top` above 50; the To Do lists endpoint
  refuses `$top` and `$select` entirely.
