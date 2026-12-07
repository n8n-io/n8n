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

## Targets and access

Three instances exist and the user names the one they mean; if they name
none, ask. Before any build, say what access the target needs and stop if it
is missing, with the exact place to get it:

| Target | When | Access |
| --- | --- | --- |
| Local stack (`http://localhost:5678`) | the change is still on a branch | the local instance's API key (Settings, n8n API) or the UI |
| Beta twin | the change is in a beta release; the authoring instance once Environments sync exists | its public API key (`X-N8N-API-KEY`) or its MCP server (Settings, MCP access on, a server entry in the agent's MCP config, OAuth on first use) |
| Production | receives probes through the Environments pull when a beta becomes stable; authored by hand only until the sync exists | same as the twin |

Both hosted instances alert into the same channel and the same tickets; the
execution link in a ticket says which one fired. The guidance page names the
instances and their project and credential ids.

## Prerequisites

- Access to the target as in the table above. Without an API key or MCP,
  do every step in the UI.
- A provider project on the instance that holds the credential for the node
  (`Microsoft`, `Google`, `Relational engines`, ...). Credentials never live
  in a personal project. No credential, no probe: ask the project owner.
- The project's `Alerts: <provider>` error workflow. If it is missing, build
  one from [reference.md](reference.md) before the first probe.

## When a probe gets added

There is no backlog of probe tickets. The agreement: whoever changes a node
adds a probe for the operation they touched, if none exists. The probe runs
in two places, in this order:

1. **On the local stack, while the change is open.** The same workflow JSON on
   the developer's own n8n (`http://localhost:5678`, public API or UI), with
   a copy of the provider credential (values from the project owner, or a
   dev app of your own; a local stack is personal by nature, so the
   no-personal-project rule does not apply there), no error workflow, run
   by hand. It checks
   the change against the real vendor before review. Keep the JSON with the
   branch notes. A trigger probe needs the vendor to reach the local stack:
   start a tunnel (`cloudflared tunnel --url http://localhost:5678` or
   ngrok), set `N8N_WEBHOOK_URL` to the tunnel URL before starting n8n so the
   subscription registers with a public address, and unpublish the trigger
   when done so n8n deletes the vendor-side subscription. An own-app OAuth2
   credential on the local stack uses the local or tunnel callback, not the
   Cloud one.
2. **On a hosted instance, after the change shipped.** A probe for behaviour
   the instance's release does not have yet goes red there. Author on the
   beta twin once the change is in a beta; production gets it through the
   Environments pull at the stable release. Until that sync exists, author on
   production once the stable release that carries the change is on it.

Check the instance version before publishing: the About dialog, or the
`versionCli` field of `/rest/settings` while logged in.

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
   workflow, no published probe. A `Repro:` stays unpublished and has none.
8. Build in the draft, publish when green. Manual runs never reach the error
   workflow. A published red probe opens a ticket on its first scheduled run.
9. No secrets in workflows. Credentials only through credential objects.
10. Name: `Probe: <Provider> <Node> <resource> <operation>`. Other prefixes:
    `Sweep:` (janitor), `Fixture:` (a listener a probe needs), `Capture:`
    (records a real output once), `Repro:` (a known defect, unpublished, no
    error workflow), `Setup:` and `Check:` (one-time, deleted after),
    `Alerts:`. Never rename a published probe while its ticket is open: the
    handler finds the ticket by the workflow name.

## Probe kinds that earned their place

- **Read probe**: seed data, one list or get, shape assert. The default.
- **Chain probe**: create, get, get many, update, delete in one run for a
  write surface, teardown on both outputs. The one exception to rule 1: the
  unit is one write surface, since a created entity is needed to test the
  rest. Vendor lists lag after a write
  (Graph needs 15 s or more), so wait before the list step and treat a
  one-off miss as flaky, not drift: raise the wait, rerun, republish.
- **Unhappy probe**: the wrong secret, an unknown id, a missing app, pinned
  so the error text the user sees stays stable. Daily is enough. A credential
  that is wrong on purpose says so in its name.
- **Trigger probe plus check**: the trigger records each delivery in a Data
  Table; a check probe asserts the vendor-side subscription every 6 h; a poke
  creates the event. Batched deliveries are tested by replaying a saved
  payload with the real shared secret, vendors rarely batch at low volume.
- **Token refresh**: for OAuth2 tokens that live an hour, a 2 h schedule
  exercises the refresh path on every run.
- **API without a node**: HTTP Request nodes on the same credential type
  (registry rows, raw MCP handshakes).

## Steps

1. Work out the targets from the node, do not ask for what you can infer:
   the provider project is the provider in the node's name (`Microsoft
   Outlook` lives in `Microsoft`), the credential is the one in that project
   whose type the node declares (`list_credentials` with the project id, or
   `GET /credentials/schema/{type}` plus the project's credential list), the
   `Alerts:` workflow is the project's error workflow, and the operations
   are the ones the branch diff touches when the user names none. Ask only
   when two credentials match or the project does not exist.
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

A trigger probe needs three workflows: the trigger with a node that records
each delivery, a check probe every 6 h that asserts the vendor-side
subscription exists and has more than an hour left, and a poke that creates
the event, waits, asserts the delivery was recorded and deletes the event.
The check alone passes a subscription that never delivers. An instance
restart can drop a subscription without any error.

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

## Seed data and shared tenants

Seed data is created once by a `Setup:` workflow (deleted after) or by hand,
named with the project's prefix, documented in the project, never modified by
a probe. On a shared tenant the project owns its containers (a team, a site, a
list, a mailbox folder) and touches nothing else: other people's tests run
there too. Entities a write probe creates carry the run id, so a sweeper can
tell them from seed data; a key without a run id is a bug in the probe.

## When a probe finds something

A red probe on its first green-by-hand run is usually a probe bug. A red probe
after weeks of green is one of four things, and the ticket carries that
checklist: vendor drift, our regression, a transient that survived three
retries, or a broken probe. Confirmed drift or regression becomes a bug ticket
with the execution as evidence; the probe stays published and red until the
fix ships, or gets unpublished with a note. A vendor outage opens one ticket
per probe (dedupe is per probe), cancel them together afterwards.

## Gotchas

- Check which node version the instance runs before you pick the credential:
  a node's v2 may use a different credential type than its v1 (SharePoint v2
  talks to Graph through the generic Microsoft OAuth2 credential).
- The instance schedules in its own timezone, not UTC. Check the instance
  settings before you read a cron minute as UTC.
- A Cloud instance upgrades itself. A restart can drop a trigger's
  vendor-side subscription silently; the check probe is what catches it.
- Credit-metered vendors: read the usage after a day of scheduled runs
  before you trust the schedule.
- Throwaway work cleans up after itself: cancel the ticket it opened,
  unpublish, delete the workflow.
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
