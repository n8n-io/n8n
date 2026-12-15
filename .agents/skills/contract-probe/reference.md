# Contract probe reference

Templates for the workflows the [contract probe skill](SKILL.md) creates.
Replace the angle-bracket placeholders; keep the Code nodes as they are.

## Probe kinds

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

## Read probe

Schedule Trigger, Config, node under test, Assert shape.

```json
{
  "name": "Probe: <Provider> <Node> <resource> <operation>",
  "nodes": [
    {
      "name": "Every 30 min",
      "type": "n8n-nodes-base.scheduleTrigger",
      "typeVersion": 1.2,
      "position": [0, 0],
      "parameters": { "rule": { "interval": [{ "field": "cronExpression", "expression": "<minute>,<minute+30> * * * *" }] } }
    },
    {
      "name": "Config",
      "type": "n8n-nodes-base.set",
      "typeVersion": 3.4,
      "position": [220, 0],
      "parameters": {
        "assignments": { "assignments": [{ "id": "required", "name": "required", "type": "object",
          "value": "{\"id\": \"string\", \"displayName\": \"string\", \"createdDateTime\": \"string\", \"body\": \"object\", \"body.content\": \"string\", \"from\": \"object|null\"}" }] },
        "options": {}
      }
    },
    {
      "name": "<Node>",
      "type": "<node type>",
      "typeVersion": "<the version the node reports on the target instance, a number>",
      "position": [440, 0],
      "parameters": { "resource": "<resource>", "operation": "<operation>", "returnAll": false, "limit": 5 },
      "credentials": { "<credential type>": { "id": "<credential id>", "name": "<credential name>" } },
      "retryOnFail": true,
      "maxTries": 3,
      "waitBetweenTries": 5000,
      "alwaysOutputData": true
    },
    {
      "name": "Assert shape",
      "type": "n8n-nodes-base.code",
      "typeVersion": 2,
      "position": [660, 0],
      "parameters": { "jsCode": "<the Assert shape code below>" }
    }
  ],
  "connections": {
    "Every 30 min": { "main": [[{ "node": "Config", "type": "main", "index": 0 }]] },
    "Config": { "main": [[{ "node": "<Node>", "type": "main", "index": 0 }]] },
    "<Node>": { "main": [[{ "node": "Assert shape", "type": "main", "index": 0 }]] }
  },
  "settings": {
    "executionOrder": "v1",
    "errorWorkflow": "<id of Alerts: <provider>>",
    "saveManualExecutions": true,
    "saveDataSuccessExecution": "all",
    "saveDataErrorExecution": "all"
  }
}
```

On the local stack remove `errorWorkflow` from `settings`: a local probe
posts to no channel and opens no ticket.

Types in `required`: `string`, `number`, `boolean`, `object`, `array`, or a
union like `object|null`. Nested fields with dots.

## Assert shape (Code node)

```js
// Contract probe: assert the response SHAPE, not the values.
// New fields pass. Missing or retyped fields fail the execution, which fires the error workflow.
const required = $('Config').first().json.required;
const items = $input.all().filter((item) => item.json && Object.keys(item.json).length > 0);
if (items.length === 0) throw new Error('PROBE FAIL: provider returned no items (seed data missing or the operation returned empty)');
const problems = [];
for (const [i, item] of items.entries()) {
  for (const [field, type] of Object.entries(required)) {
    const v = field.split('.').reduce((o, k) => (o == null ? undefined : o[k]), item.json);
    const actual = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    if (v === undefined) problems.push(`item ${i}: missing "${field}"`);
    else if (!type.split('|').includes(actual)) problems.push(`item ${i}: "${field}" is ${actual}, expected ${type}`);
  }
}
if (problems.length) throw new Error('PROBE FAIL: ' + problems.join('; '));
return [{ json: { probe: $workflow.name, items: items.length, checked: Object.keys(required), ok: true, at: new Date().toISOString() } }];
```

Start every thrown message with `PROBE FAIL:` so the ticket title says what
broke. A probe that pins one exact value (a registry row, a count) writes its
own checks in the same style instead of the generic map.

## Write probe

Schedule Trigger, Config, Setup (create a `probe-{{ $workflow.id }}-{{ $execution.id }}`
entity), node under test, Assert shape, Teardown (delete it). The node under
test has `"onError": "continueErrorOutput"`, which is what gives it an error
output; connect Teardown to both outputs, so the probe fails after teardown,
not instead of it, and fail the run after Teardown when the error output
fired. One `Sweep:` workflow per project deletes anything with the probe
prefix older than 2 h.

## Chain probe (write surface)

Schedule Trigger, Create (`probe-{{ $workflow.id }}-{{ $execution.id }}`),
Wait (15 s or more where the vendor lists lag), Get, Get Many (assert the new
entity is listed), Update, Delete, Assert. Every step after Create has
`"onError": "continueErrorOutput"` and its error output connected to the
Delete node, so a failed step still tears down. Get, Update and Delete read
the id of the created entity from the Create step, for example
`{{ $('Create').first().json.id }}`, not from the step before them, so the
teardown works whichever step failed. The sweeper relies on the name prefix,
not on a recorded id.

## Unhappy probe

Same shape as a read probe, but the Config node holds the expected error:

```js
// Assert error: the node must fail, and fail the way users rely on.
const expected = $('Config').first().json.expectedError; // substring of the error text
const out = $input.first().json;
const text = out.error ? JSON.stringify(out.error) : '';
if (!out.error) throw new Error('PROBE FAIL: the call succeeded, expected an error containing ' + expected);
if (!text.includes(expected)) throw new Error(`PROBE FAIL: error changed: ${text.slice(0, 200)}`);
return [{ json: { probe: $workflow.name, ok: true, at: new Date().toISOString() } }];
```

The node under test runs with On Error set to continue (regular output) and
no retries, so the error reaches the Assert node as `json.error`.

## Trigger probe and its check

- `Probe: <Provider> <Trigger> <event>`: the trigger node, then a node that
  records the delivery (a Data Table row with id and time is enough). Pass
  means published with a vendor-side subscription plus a delivery from a poke.
- `Probe: <Provider> <Trigger> subscriptions`: every 6 h, lists the
  subscriptions on the vendor side with an HTTP Request on the same
  credential, asserts the one for this instance exists and expires in more
  than 60 minutes.
- A poke workflow creates an event the trigger listens for, waits, reads the
  trigger's last execution, deletes the event.
- Batch replay: a `Probe helper:` sub-workflow posts N events fast, a check
  reads the Data Table and asserts N deliveries. If the vendor never batches
  at that rate, replay a saved batched payload against the trigger's webhook
  with the real shared secret instead.

## Ticket text the handler writes

```
Contract probe failed on <instance>.

* Probe: <name> (link)
* Node: <lastNodeExecuted>
* Error: <message>
* Execution: <link>

Triage, pick one:
- [ ] Vendor drift, the contract changed under the node: move to Triage, fix the node
- [ ] Our regression, a release broke the node: move to Triage, fix the node
- [ ] Transient, a vendor hiccup that survived 3 retries: close, watch the next run
- [ ] Broken probe, seed data, credential or assertion: fix the probe

Repeat failures are added as comments (6 h cooldown). Opened by the Probe failure handler.
```

The handler looks up an open ticket whose title starts with
`[probe] <workflow name>:` in the team, adds the `probe` label (create it once
per team), creates in the configured state, comments after the cooldown.

## Alerts adapter (one per provider project)

```json
{
  "name": "Alerts: <Provider>",
  "nodes": [
    { "name": "Error Trigger", "type": "n8n-nodes-base.errorTrigger", "typeVersion": 1, "position": [0, 0], "parameters": {} },
    {
      "name": "Probe failure handler",
      "type": "n8n-nodes-base.executeWorkflow",
      "typeVersion": 1.2,
      "position": [300, 0],
      "parameters": {
        "source": "database",
        "workflowId": { "__rl": true, "mode": "id", "value": "<id of the shared Probe failure handler>" },
        "workflowInputs": {
          "mappingMode": "defineBelow",
          "value": { "slackChannel": "<channel id>", "linearTeamId": "<team uuid or empty for Slack only>", "linearStateId": "<state uuid>", "payload": "={{ $json }}" },
          "matchingColumns": [],
          "schema": [
            { "id": "slackChannel", "displayName": "slackChannel", "required": false, "defaultMatch": false, "display": true, "canBeUsedToMatch": true, "type": "string" },
            { "id": "linearTeamId", "displayName": "linearTeamId", "required": false, "defaultMatch": false, "display": true, "canBeUsedToMatch": true, "type": "string" },
            { "id": "linearStateId", "displayName": "linearStateId", "required": false, "defaultMatch": false, "display": true, "canBeUsedToMatch": true, "type": "string" },
            { "id": "payload", "displayName": "payload", "required": false, "defaultMatch": false, "display": true, "canBeUsedToMatch": true, "type": "object" }
          ],
          "attemptToConvertTypes": false,
          "convertFieldsToString": false
        },
        "options": { "waitForSubWorkflow": true }
      }
    }
  ],
  "connections": { "Error Trigger": { "main": [[{ "node": "Probe failure handler", "type": "main", "index": 0 }]] } },
  "settings": { "executionOrder": "v1" }
}
```

The handler lives in the shared project and is published; its ids are on the
guidance page. The Error Trigger payload carries `workflow { id, name }` and
either `execution { id, url, error, lastNodeExecuted, mode }` or
`trigger { error, mode }` for a trigger that failed at activation.

## Smoke test of the alert chain

Publish a throwaway probe whose only node after a Webhook (GET) throws
`PROBE FAIL: alert chain self-test`, with the project's adapter as error
workflow. Call the webhook once, confirm the Slack post and the ticket, then
cancel the ticket and delete the workflow. Manual runs never alert, so this is
the only way to test the chain.

## Public API recipe

```bash
H="X-N8N-API-KEY: $N8N_API_KEY"; B="https://<instance>/api/v1"
ID=$(curl -s -H "$H" -H 'Content-Type: application/json' -X POST "$B/workflows" -d @probe.json | jq -r .id)   # create (lands in the key owner's personal project)
curl -s -H "$H" -H 'Content-Type: application/json' -X PUT "$B/workflows/$ID/transfer" -d '{"destinationProjectId":"<project id>"}'
curl -s -H "$H" -X POST "$B/workflows/$ID/activate"                                                   # publish once green by hand
curl -s -H "$H" "$B/executions?workflowId=$ID&limit=20"                                              # recent runs
```

Keys come from the environment, never from the command line of a logged
shell. Move a workflow into a folder with the MCP tool
`move_workflows_to_folder`; the public API has no folder parameter on
transfer.

## HTTP Request probes

For an API without a node (a registry row, a raw MCP handshake), use HTTP
Request nodes with `authentication: predefinedCredentialType` and the
credential type the node family uses. Set `options.response.response` to
`{ "fullResponse": true, "responseFormat": "text" }` when the answer may be
JSON or an SSE stream, and parse in the Assert node: a body that starts with
`{` is JSON, otherwise take the last `data:` line that parses.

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
