---
name: config-evals
description: >-
  Builds and maintains configuration-based evaluations on a workflow with the
  eval-config tool. Use when the user asks to set up, add, view, change, or
  remove an evaluation, score, grade, or judge a workflow's output, or measure
  answer quality against a test dataset. This is the only eval form Instance AI
  handles — it does not touch on-canvas evaluation nodes.
recommended_tool_groups:
  - tools
  - data_tables
platforms:
  - daytona
---

# Config-based Evaluations

Use this skill to attach a configuration-based evaluation to a workflow with the
`eval-config` tool. A config eval pairs a workflow with a name, a start node, an
end node, one or more metrics (LLM-judged or deterministic), and a Data Table
dataset. Nothing is added to the canvas — the config lives off-canvas via the
evaluation-config API.

Config evals are the only evaluation form you work with. Do not add, read,
rewire, or reason about on-canvas evaluation nodes (EvaluationTrigger,
Evaluation/checkIfEvaluating/setOutputs/setMetrics). If the user asks for those,
build a config eval instead and briefly say that is how you set up evaluations.

## What a Config Eval Needs

- `name` — a human-readable evaluation name.
- `startNodeName` — the node where a run begins; it is fed one test-input row.
  Must be a node with an incoming connection — **never a trigger** (see step 2).
- `endNodeName` — the node whose output is evaluated.
- `dataTableId` — a Data Table holding the test dataset. Create and populate it
  first with one `change_data_tables` call through `call_tool`, then link it here by id.
- `metrics` — one or more LLM-judged or deterministic metrics (see below).

## Default Procedure

1. Identify the target workflow and read it. Trace the main path from trigger to
   the node that produces the answer.
2. Pick the nodes:
   - `startNodeName` is the first node **after** the trigger — the node that
     receives the input the dataset varies. Never use the trigger itself: an
     eval run swaps the trigger for a dataset-driven one, so the start node must
     have an incoming connection or the run fails to compile. For a chat/agent
     workflow this is usually the agent node (often the same as `endNodeName`).
   - `endNodeName` is the node whose output you want scored (usually the AI agent
     or the final response node).
3. Resolve the dataset. Run `list_data_tables` through `call_tool` to find an existing
   dataset, or create and seed one with one `change_data_tables` call through
   `call_tool` before creating the config.
   Never invent a `dataTableId`; use one returned by the data table tools.
4. Choose metrics and build their input expressions (see Metrics). Pick a
   deterministic metric when the check is rule-based (exact match, tool usage,
   or custom expression); pick an LLM judge when quality requires semantic
   grading.
5. Call `eval-config` (`action="create"`), or `update` when changing an existing
   config. The tool shows an approval card automatically — call it and respect
   the result; do not ask for chat approval first.
6. Close with facts: evaluation name, workflow, start/end nodes, dataset name and
   id, and the metrics configured.

## Metrics

Config evals support five metric types, selected by `type`. You can mix
deterministic and LLM-judged metrics in the same config.

### Deterministic metrics (no judge credential or model needed)

Prefer deterministic metrics when the user asks for exact equality, tool checks,
or rule-based assertions. They run without an LLM credential or model.

- **`type: "categorization"`** — exact match (scores 1 when `actualAnswer`
  equals `expectedAnswer`, 0 otherwise). Use for classification labels,
  categories, or exact string equality against a dataset column.
  - Required: `name`, `actualAnswer` (end-node output, e.g.
    `={{ $json.output.category }}`), `expectedAnswer` (dataset column, e.g.
    `={{ $json.expected_category }}`).
- **`type: "string_similarity"`** — normalized edit-distance similarity (0 to 1)
  between `actualAnswer` and `expectedAnswer`.
  - Required: `name`, `actualAnswer`, `expectedAnswer`.
- **`type: "tools_used"`** — compares the tools called in `intermediateSteps`
  against `expectedTools` (comma-separated tool names, either literal like
  `"Search, Calculator"` or a dataset expression like
  `={{ $json.expected_tools }}`).
  - Required: `name`, `expectedTools`, `intermediateSteps` (e.g.
    `={{ $json.intermediateSteps }}`; requires the AI Agent node to return
    intermediate steps).
- **`type: "expression"`** — custom rule-based n8n expression returning a number
  or boolean (`outputType`: `"numeric"`, the default, or `"boolean"`, which
  coerces `true`/`false` to `1`/`0`). Use this when a built-in deterministic
  metric does not fit — for example, checking whether a named tool appears in
  `intermediateSteps` against a boolean dataset column.
  - Required: `name`, `expression`. Optional: `outputType`.
  - In `expression`, `$json` is the end node's output. To read a dataset column
    inside `expression`, reference the workflow's trigger node by name (e.g.
    `$("Chat Trigger").item.json.<column>`); the compiler rewrites that trigger
    reference to the eval trigger. For `outputType: "boolean"`, write one single
    `={{ ... }}` expression segment.

### LLM-judged metrics (`type: "llm_judge"`, default when `type` is omitted)

An LLM-judged metric needs a judge model: a `credentialId`, a `model`, and an
`outputType` (`numeric`, the default, or `boolean`). Reuse an LLM credential the
workflow already uses when one fits.

Do **not** set `provider` unless you know the exact chat-model node type — it is
derived automatically from the credential you pass (each credential type maps to
one provider). Just pick the credential and the model.

Two presets are available:

- **`correctness`** — compares the produced answer to a ground-truth answer.
  Requires `expectedAnswer` (an n8n expression resolving to the ground-truth
  value, typically a dataset column, e.g. `={{ $json.expected_output }}`).
- **`helpfulness`** — judges the produced answer against the user's query.
  Requires `userQuery` (an n8n expression for the input the user asked, e.g.
  `={{ $json.input }}`).

Every LLM-judged metric also needs `actualAnswer`: an n8n expression resolving
to the workflow's produced answer at the end node, e.g. `={{ $json.output }}`.

For `llm_judge`, `categorization`, `string_similarity`, and `tools_used`:
`userQuery`, `expectedAnswer`, and `expectedTools` name **dataset columns** (or
a literal tool list for `expectedTools`). `actualAnswer` and `intermediateSteps`
name fields of the workflow's **produced output**. Write dataset column
references on those fields as `={{ $json.<name> }}` — the evaluation reads
dataset columns from the dataset row and output fields from the end node
automatically. Do not reference the trigger or any node by name on those fields.
(Only `type: "expression"` uses the trigger name to read dataset columns.)

### Expression fields must begin with `=`

`actualAnswer`, `userQuery`, `expectedAnswer`, `intermediateSteps`, `expression`,
and dataset-driven `expectedTools` are n8n **expressions** — they read a value
out of each test row at runtime. The leading `=` is what tells n8n to evaluate
the `{{ … }}` template. **Without it the string is stored as literal text**: the
field shows `{{ $json.output }}` verbatim and the metric scores that raw string
instead of the resolved value.

- Correct: `={{ $json.output }}`, `={{ $json.expected_output }}`
- Wrong: `{{ $json.output }}` (no `=` → treated as fixed text)

Only add `=` when the value references workflow data via `{{ … }}`. A genuinely
fixed constant (such as `expectedTools: "Search, Calculator"`) is written as
plain text without `=`.

Pick `categorization`, `tools_used`, `string_similarity`, or `expression` for
deterministic checks; pick `llm_judge` (`correctness` or `helpfulness`) when
grading needs an LLM. Use `prompt` only to override the default judge prompt.

## Dataset Boundary

- Build the dataset with one `change_data_tables` call through `call_tool` (a `create` and an `insert-rows` change): one column for each input the
  evaluation varies, plus a ground-truth column when using `correctness`.
- The config only references the dataset by `dataTableId`; the `eval-config` tool
  does not create or populate rows. If no suitable dataset exists, create one
  first, then create the config.
- Do not weaken the evaluation to fit a thin dataset — seed the dataset to match
  the metrics, or ask the user for the expected answers.

## More Detail

Load the `config-eval-playbook` reference for tool-call recipes, worked
examples, and output shapes.
