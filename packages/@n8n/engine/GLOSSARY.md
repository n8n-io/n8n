# Engine v2 glossary

This file lists the domain terms of engine v2. Each term has one meaning. Use
the term in code, types, comments, PR text and reviews.

Rules for this file:

- Write a definition, not an implementation. Do not add columns, queries or
  method names unless the term is the name of a type.
- Keep each definition to one to three sentences.
- When a word clashes with a different word, add an _Avoid_ note.
- When a term settles in a review, add it here in the same PR.

The ADRs in [`docs/adr/`](docs/adr/) record the decisions. This file records
only the words.

## Planes and processes

- **Control plane (CP)**: the n8n main process. It owns workflows, users,
  credentials and access control. It sends work to the data plane and reads
  results from it.
- **Data plane (DP)**: the engine. It owns executions and steps, and it stores
  them in its own database. It runs in the control plane process or in its own
  process.
- **Engine v2**: this execution engine. Write "engine v2", with a lowercase
  `v2`. _Avoid:_ "Engine 2.0", "v2.0". Do not confuse it with n8n v2 (the
  product version) or with the execution order versions of a workflow.
- **Engine v1**: the existing n8n execution engine in `n8n-core`. Also "the v1
  engine".
- **Host**: the process that embeds or starts the engine and gives it its
  adapters. In integrated mode, the host is `packages/cli`. In standalone mode,
  it is `serve.ts`.
- **Role**: a part of the engine that a process runs: `api`, `orchestrator` or
  `step-worker`. A process runs one or more roles.
- **Orchestrator**: the role that plans an execution. It reads the
  orchestration queue, decides which steps come next and ends the execution.
- **Step worker**: the role that runs steps. It reads the step queue and calls
  the step executor.
- **Work queue**: a queue of engine messages. The **orchestration queue**
  carries the planning messages (`execution:enqueued`, `step:settled`,
  `round:recorded`). The **step queue** carries `step:ready`.
- **Sweeper**: a timer that finds rows that no message will move, and moves
  them. The **wait sweeper** ends waits whose deadline passed. The
  **reconciliation sweeper** repairs stuck rows. The **retention sweeper**
  deletes old executions.

## Workflows and graphs

- **Workflow document**: the full workflow that the control plane sends at
  start, with positions, disabled nodes and settings. The engine stores it with
  the execution and does not read it. Type: `WorkflowDocument`.
- **Workflow graph**: the executable part of a workflow: nodes and edges,
  without disabled nodes or UI data. The engine runs the graph. Type:
  `WorkflowGraph`. _Avoid:_ "workflow" when you mean the graph.
- **Stored graph**: the workflow graph as the engine stores it with an
  execution, with the data that the engine adds at start. It does not change
  during the execution. Type: `StoredWorkflowGraph`.
- **Node**: a vertex of the workflow graph. A node has an id, a name and a step
  type. Error messages use the node name, not the node id.
- **Step type**: what kind of work a node does: `trigger`, `v1-node`, `wait`,
  `subworkflow` or `batch`.
- **Edge**: a connection from an output slot of one node to an input slot of
  another node.
- **Slot**: one position in the outputs or the inputs of a step. An output slot
  that the step did not fill holds `null`. An empty list (`[]`) is not the
  same: the step ran and produced zero items. Type: `StepSlots`.
- **Live edge, dead edge**: an edge is live when its source step completed and
  filled the output slot of the edge. It is dead when the source settled in a
  different way or left the slot `null`.
- **Loop**: a cycle in the graph that a batch node controls.
- **Batch node**: the node that starts each pass of a loop. It gives the loop
  body its next items, or it ends the loop.
- **Pass**: one run through a loop. Pass `i + 1` starts only after pass `i`
  settled.
- **Iteration**: the number of the pass that a step belongs to. A node outside
  a loop has one step, at iteration 0.

## Executions

- **Execution**: one run of a workflow graph in the data plane. It has an id, a
  status, a stored graph and a set of steps.
- **Execution status**: the lifecycle state of an execution: `queued`,
  `running`, `waiting`, `completed`, `failed` or `cancelled`. Type:
  `ExecutionStatus`. _Avoid:_ "status" for the state of the steps. Use
  **progress** for that.
- **Live execution**: an execution that is `running` or `waiting`. A `queued`
  execution is not live, because it has no steps yet.
- **Ended execution**: an execution that is `completed`, `failed` or
  `cancelled`. It does not change again.
- **Execution mode**: how an execution started: `production` or `manual`. Type:
  `ExecutionMode`.
- **Host mode**: the finer execution mode of the host, for example a v1
  `WorkflowExecuteMode`. The engine stores it and does not read it.
- **Caller context**: facts about the caller that the host gives at start, for
  example the user and the project. The engine passes it to the step executor
  and does not read it. Type: `CallerContext`.
- **Trigger output**: the output of the trigger, which the caller gives at
  start. The engine records it as a completed trigger step. The engine does not
  run triggers. Type: `TriggerOutputs`.
- **Seeded steps**: outputs that the caller already has for some nodes, for
  example from pinned data or a partial manual run. The engine records these
  nodes as completed and does not run them. Type: `SeededSteps`.
- **Admittance**: the check that decides if the engine accepts a new execution.
  A rejected request creates no execution.
- **Retention**: the rule that decides how long the engine keeps an ended
  execution.

## Steps

- **Step**: one run of one node in one execution, at one iteration. A step is a
  row in the data plane database. Its key is `(nodeId, iteration)`. _Avoid:_
  "task" or "node run" in engine code.
- **Step status**: the lifecycle state of a step: `queued`, `running`,
  `waiting`, `completed`, `failed`, `skipped` or `cancelled`. Type:
  `StepStatus`.
- **Settled step**: a step that is `completed`, `failed`, `skipped` or
  `cancelled`. Its status and outputs do not change again.
- **Skipped step**: a step that the engine decided not to run, because no
  incoming edge is live. It settles when the engine creates it.
- **Decidable step**: a step whose predecessors all settled. The engine can
  decide if it runs or is skipped.
- **Announce**: publish the queue message that tells the next handler about a
  step, for example `step:settled` after a step settled.
- **Graph step, spawned step**: a **graph step** runs a node because the graph
  reaches it. A **spawned step** runs an action of a round. Only graph steps
  count for the end of an execution. Type: `StepKind`.
- **Step executor**: the host code that runs a `v1-node` step. The engine calls
  it through an interface and does not know what a v1 node is.
- **Shim**: the code in `@n8n/node-engine-compatibility` that runs a v1 node as
  an engine v2 step. It translates v1 calls, such as `putExecutionToWait`, into
  engine declarations.
- **Step error**: the error that failed a step: a name, a message, an optional
  stack and optional details. Type: `StepError`.
- **Item source**: where items in an output slot came from: a slot of another
  step, at an offset. Only a batch node states it. Type: `ItemSource`.

## Waits, rounds and sub-executions

- **Wait**: the state of a step that ran but has no outcome yet. The step is
  `waiting` until the engine resumes it.
- **Wait declaration**: what a step returns in place of outputs, to say when it
  resumes: at a deadline, on a resume request, or on the first of the two.
  Type: `WaitDeclaration`.
- **Resume**: move a waiting step back to `queued`. The **resume cause**
  records what ended the wait: a deadline, a request or the end of a
  sub-execution.
- **Resume request**: a request from outside n8n that ends a wait, for example
  a webhook call, a form submission or an approval. It carries a resume token.
- **Resume binding**: what a resume request must name: the execution or one
  step. An **execution-bound** resume URL names the execution. A
  **step-bound** resume URL names one step.
- **Approval callback**: a step-bound resume request that Slack or Telegram
  sends when a person presses a button.
- **Round**: one set of actions that a step declares before it continues. The
  step waits until all actions of the round settle.
- **Action**: a request in a round to run a node as a spawned step.
- **Parent execution, sub-execution**: a **sub-execution** is an execution that
  a step of a **parent execution** started, through an Execute Sub-workflow
  node. The **parent step** is that step.
- **Awaited, fire-and-forget**: the parent step waits for an **awaited**
  sub-execution. It does not wait for a **fire-and-forget** sub-execution.
- **Error execution**: an execution of the error workflow that the engine
  starts after an execution failed. Its **error source** is the execution that
  failed.

## Reads

- **Record**: what the execution path reads and writes. Types:
  `ExecutionRecord`, `StepRecord`.
- **View**: what the read path loads from the store. Types: `ExecutionView`,
  `StepView`, `ExecutionProgressView`.
- **Snapshot, detail**: what the engine API sends on the wire. A **snapshot**
  is an execution. A **detail** is a step. Types: `ExecutionSnapshot`,
  `StepDetail`, `ExecutionProgressSnapshot`, `StepProgressDetail`.
- **Progress**: the execution status, and the status and timing of each step.
  It holds no outputs, no errors, no graph and no workflow. Route:
  `GET /executions/:id/progress`. _Avoid:_ "execution status" for this read.
  That term means the `ExecutionStatus` value only.
- **Run data**: the v1 form of the step outputs of an execution, keyed by node
  name. The shim builds it from steps for the v1 read. Type: `IRunData`.
  _Avoid:_ "run data" for a shape that holds no outputs.
- **Run**: this word has two meanings today. Use it only when the meaning is
  clear from the context.
  - **Node run** (recommended meaning): in a v1 read, one entry of the run data
    of a node. It matches one step. Progress keys these runs by node id in
    `runsByNodeId`.
  - **Execution run**: the whole execution, as in "the run is over" in the
    comments of the execution response.

  <!-- Open question for review: keep both meanings, or keep "run" for a node
  run only and write "execution" for the whole execution? -->


## Events and responses

- **Lifecycle event**: a message that the data plane sends to the host when
  something happened, for example `step:failed`. Delivery is at most once. A
  consumer that needs certainty reads the data plane again.
- **Execution response**: a message that an execution sends to a caller that
  waits for it, for example the output of a Respond to Webhook node or a stream
  chunk. _Avoid:_ "event" for a response. An event reports. A response
  answers.
- **Response expectation**: what kind of response the caller waits for: `none`,
  `runEnd`, `stepResponse` or `stream`.

## Recovery

- **Reconciliation**: the engine part that finds stuck rows and repairs them.
  The engine uses reconciliation, not transactions across stores and queues,
  to recover from a crash.
- **Stale**: a row that stayed in one status longer than its threshold. A stale
  row is a candidate for reconciliation.
- **Finding**: one stuck row that a **detector** found. A **repair** fixes one
  kind of finding.

## Tokens

- **Identity token**: a short-lived token that the control plane sends with
  each call to the data plane, to say who calls.
- **Action token**: a short-lived token that the data plane sends to the
  control plane when a step needs a control plane action, for example to read
  a credential. Each token has one scope.
- **Resume token**: the token in a resume URL. It authorizes a resume request
  for one execution or one step. It has no expiry: the status of the step
  decides if the request still applies.
