---
name: config-eval-playbook
description: >-
  Load after config-evals when you need exact `eval-config` action fields,
  config shapes, or worked examples to list, create, change, run, or remove a
  config evaluation.
---

# Config Eval Playbook

Recipes and worked examples for the `eval-config` tool. All actions are
discriminated by `action` and always take a `workflowId`.

## Actions

| Action   | Purpose                                  | Extra fields |
| -------- | ---------------------------------------- | ------------ |
| `list`   | List config evals on a workflow          | — |
| `get`    | Read one config eval                     | `configId` |
| `create` | Attach a new config eval                 | config fields |
| `update` | Replace an existing config eval          | `configId` + config fields |
| `delete` | Remove a config eval                     | `configId` |

Config fields (create/update): `name`, `startNodeName`, `endNodeName`,
`dataTableId`, `metrics`.

`startNodeName` must be a node **with an incoming connection** — the first node
the trigger feeds into, never the trigger itself. An eval run replaces the
trigger with a dataset-driven one, so naming the trigger as the start node fails
to compile. For a single-agent workflow, `startNodeName` and `endNodeName` are
usually the same agent node.

`create`, `update`, and `delete` show an approval card automatically. Call the
tool and act on the result; do not ask for chat approval beforehand.

## Metric Fields

Each metric selects a `type`: `llm_judge` (default when omitted),
`categorization`, `string_similarity`, `tools_used`, or `expression`.
Deterministic types do not require `credentialId` or `model`.

### `type: "categorization"` (exact match) and `type: "string_similarity"`

| Field | Required | Notes |
| --- | --- | --- |
| `type` | always | `"categorization"` (exact equality, 1/0) or `"string_similarity"` (edit distance, 0–1) |
| `name` | always | e.g. `"Category exact match"` |
| `actualAnswer` | always | expression for the produced output, e.g. `={{ $json.output.category }}` |
| `expectedAnswer` | always | expression for the dataset column, e.g. `={{ $json.expected_category }}` |

### `type: "tools_used"`

| Field | Required | Notes |
| --- | --- | --- |
| `type` | always | `"tools_used"` |
| `name` | always | e.g. `"Tools used"` |
| `expectedTools` | always | comma-separated tool names (`"Search, Calculator"`) or dataset expression (`={{ $json.expected_tools }}`) |
| `intermediateSteps` | always | expression for the agent's intermediate steps, e.g. `={{ $json.intermediateSteps }}` |

### `type: "expression"` (custom rule-based check)

| Field | Required | Notes |
| --- | --- | --- |
| `type` | always | `"expression"` |
| `name` | always | e.g. `"Escalation tool called"` |
| `expression` | always | n8n expression using `$json` for end-node output and `$("<trigger name>").item.json.<col>` for dataset columns |
| `outputType` | defaults to `numeric` | `numeric` or `boolean` (single `={{ ... }}` expression, coerced to 1/0) |

### `type: "llm_judge"` (default)

| Field          | Required                | Notes |
| -------------- | ----------------------- | ----- |
| `type`         | optional                | `"llm_judge"` (default when omitted) |
| `name`         | always                  | e.g. `"Correctness"` |
| `preset`       | always                  | `correctness` or `helpfulness` |
| `credentialId` | always                  | credential id for the judge model; also determines the provider |
| `model`        | always                  | model ID supported by the judge credential |
| `outputType`   | defaults to `numeric`   | `numeric` or `boolean` |
| `actualAnswer` | always                  | expression for the produced answer, e.g. `={{ $json.output }}` |
| `expectedAnswer` | `correctness` preset  | expression for ground truth, e.g. `={{ $json.expected_output }}` |
| `userQuery`    | `helpfulness` preset    | expression for the user's query, e.g. `={{ $json.input }}` |
| `prompt`       | optional                | overrides the default judge prompt |
| `provider`     | omit                    | chat-model node type; leave unset — derived from `credentialId`. Set only if you know it (e.g. `@n8n/n8n-nodes-langchain.lmChatOpenAi`) |

Expression fields (`actualAnswer`, `expectedAnswer`, `userQuery`,
`intermediateSteps`, `expression`, and dataset-driven `expectedTools`) **must
begin with `=`** (e.g. `={{ $json.output }}`). Without the `=` the value is
stored as literal text instead of being evaluated. Only omit `=` for a fixed
constant string such as `expectedTools: "Search, Calculator"`.

## Worked Example — deterministic exact-match + tool-usage eval

No judge credential or model is required for deterministic metrics:

```
eval-config(
  action="create",
  workflowId="<wf_id>",
  name="Feedback triage deterministic checks",
  startNodeName="AI Agent",
  endNodeName="AI Agent",
  dataTableId="<dt_id>",
  metrics=[
    {
      type: "categorization",
      name: "Category exact match",
      actualAnswer: "={{ $json.output.category }}",
      expectedAnswer: "={{ $json.expected_category }}"
    },
    {
      type: "tools_used",
      name: "Expected tools called",
      expectedTools: "={{ $json.expected_tools }}",
      intermediateSteps: "={{ $json.intermediateSteps }}"
    }
  ]
)
```

For a boolean dataset column checking whether one named tool was called, use
`type: "expression"` with `outputType: "boolean"`:

```
{
  type: "expression",
  name: "Escalation tool check",
  expression: "={{ ($json.intermediateSteps ?? []).some(s => s.action?.tool === 'escalate') === $('Chat Trigger').item.json.expect_escalate }}",
  outputType: "boolean"
}
```

## Worked Example — correctness eval on an agent workflow

1. Ensure a dataset exists with an input column and a ground-truth column:

   ```
   list_data_tables()
   // if none fits:
   change_data_tables(changes=[
     { action: "create", name: "Support agent eval dataset",
       columns: [{ name: "input", type: "string" },
                 { name: "expected_output", type: "string" }] },
     { action: "insert-rows", table: "Support agent eval dataset",
       rows: [{ input: "...", expected_output: "..." }] }])
   ```

2. Create the config eval, linking the dataset by id:

   ```
   eval-config(
     action="create",
     workflowId="<wf_id>",
     name="Support agent correctness",
     startNodeName="AI Agent",        // first node after the trigger — not the trigger itself
     endNodeName="AI Agent",
     dataTableId="<dt_id>",
     metrics=[{
       name: "Correctness",
       preset: "correctness",
       credentialId: "<cred_id>",   // provider is derived from this credential
       model: "<model_id>",
       actualAnswer: "={{ $json.output }}",
       expectedAnswer: "={{ $json.expected_output }}"
     }]
   )
   ```

3. Report: evaluation name, workflow, start/end nodes, dataset name + id, metric.

## Worked Example — helpfulness eval (no ground truth)

Use `helpfulness` when there is no single correct answer. The dataset needs only
the input column; no ground-truth column is required.

```
eval-config(
  action="create",
  workflowId="<wf_id>",
  name="Assistant helpfulness",
  startNodeName="AI Agent",        // first node after the trigger — not the trigger itself
  endNodeName="AI Agent",
  dataTableId="<dt_id>",
  metrics=[{
    name: "Helpfulness",
    preset: "helpfulness",
    credentialId: "<cred_id>",   // provider is derived from this credential
    model: "<model_id>",
    userQuery: "={{ $json.input }}",
    actualAnswer: "={{ $json.output }}"
  }]
)
```

## Changing or Removing

- To change metrics, nodes, or the dataset, use `update` with the `configId` from
  `list`/`get`. `update` replaces the full config — resend every field you want
  to keep, not only the changed ones.
- To read current state before editing, use `get` with the `configId`.
- To remove an eval, use `delete` with the `configId`.

## Boundary Reminder

This tool never touches the canvas. Do not add EvaluationTrigger or Evaluation
nodes; config evals are attached through the evaluation-config API only. Build
and seed datasets exclusively through the data table tools.
