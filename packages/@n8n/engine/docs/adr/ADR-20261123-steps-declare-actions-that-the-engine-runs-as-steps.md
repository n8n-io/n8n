# Steps declare actions that the engine runs as steps

Date: 2026-11-23

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-648

## Context

This record uses these terms:

- **Declaring step:** a step whose node asks the engine to run other nodes for it, for example
  an AI Agent that asks for tool calls.
- **Action:** one such request, for example one tool call.
- **Round:** one run of the declaring step's node, together with the actions that this run
  declares. A declaring step has one or more rounds. A round that ends with actions is followed by
  a new round when its actions have settled. The round that ends with outputs is the last. For an
  agent, a round is usually one LLM call for each input item and the tool calls that the LLM asks
  for.
- **Turn:** in the AI Agent code, one user message and the agent's whole answer to it. A turn
  takes one or more rounds. The engine does not know turns. It stores and counts rounds.
- **Action's position:** the index of an action in its round's list of actions. It identifies the
  action's spawned step and sets the order of the outcomes.
- **Input item:** an n8n item of the declaring step's input. A declaring step runs once for all
  its input items, so one round can hold actions for several items. Each action names its item.
- **Spawned step:** the step that runs one action.

In engine v1, each call of the AI Agent node's `execute` makes one LLM call for each input item.
When the LLM asks for tools, the node returns an `EngineRequest` with the tool calls of all items.
Engine v1 runs each tool node and then calls `execute` again with an `EngineResponse` that holds
the results. Approvals by a human (HITL tools), nested agents and sub-workflow tools use the same
path.

Engine v2 plans steps only for nodes in the graph. An LLM decides at run time which tools run, how
often, and with which arguments. A step result can hold outputs, a wait, or a sub-execution. The
shim refuses an `EngineRequest`, so an agent with tools fails.

## Decision

A declaring step runs as follows:

1. The step returns actions and an opaque round payload. For an agent, each tool call is one
   action.
2. The step worker records the round: its actions and its payload. It sets the declaring step to
   `waiting` and tells the orchestration side.
3. The orchestration side runs one spawned step for each action.
4. When the last spawned step of the round settles, the engine wakes the declaring step. A round
   without actions continues at once.
5. The step worker builds the continuation: every earlier round, with its payload and the outcome
   of each action. It runs the node again, with the same inputs and the continuation.
6. The node returns more actions, and the flow goes back to step 2, or it returns its final
   outputs. Only the final outputs plan graph successors.

We decided:

1. **A step can declare actions.** This is a fourth kind of step result, next to outputs, a wait and
   a sub-execution. The declaration holds a list of actions and an opaque round payload. The shim
   turns a v1 `EngineRequest` into actions.
2. **An action names a target node, its input item, opaque arguments and opaque metadata.** Its
   position is its index in the list of actions. It can carry a call id, which the engine hands
   back to the node and never reads. It can name the node that its target attaches to, which the
   engine reads to check the target (ADR-20261123-attach-sub-nodes-to-the-graph-outside-its-edges,
   decision 5). Only a node that accepts action targets can declare actions. Any other node that
   declares actions fails its step.
3. **The engine runs each action as a spawned step in the same execution.** A spawned step has the
   full step lifecycle. It can complete, fail, wait for a deadline or a resume request, declare its
   own actions, or declare a sub-execution. It follows the retry settings of its node. Its outcome
   never plans graph successors. The step that records a round does not announce its spawned steps
   itself. It tells the orchestration side, which announces them as it announces graph successors.
4. **A step that waits for its actions is `waiting`, as a step that awaits a sub-execution is.**
   The engine writes this wait itself. The wait names the round, and it has no deadline and no
   resume binding. So no resume request and no deadline can end it. Only the engine ends it. The
   engine announces `step:waiting` only for a wait that something outside the execution ends: a
   deadline or a resume request. A wait for actions or for a sub-execution is not announced.
5. **The engine continues the declaring step when every action of the round has settled.** To
   continue is to run the node again, with the same inputs as the first round plus a continuation.
   A continue calls the executor's `execute` again, with the continuation. There is no second
   entry point. The continuation lists every earlier round in order, each with its payload and the
   outcome of each of its actions. Within a round, the outcomes follow the positions of their
   actions, not the order in which the actions settled. The engine derives the continuation from
   stored rows. It never stores it. The last action that settles wakes the declaring step once, the
   way a finished sub-execution wakes its parent: only if the declaring step is still `waiting`. A
   step that was cancelled with its execution is not woken.
6. **A failed action is data, unless its error is marked fatal.** Its error goes into the
   continuation, with its name and details. It does not fail the declaring step or the execution.
   The node decides what the error means. A fatal error fails the declaring step, and so the
   execution, and the engine cancels the pending actions of the round. The engine reads only the
   flag. The shim marks an error fatal when the target node has an explicit on-error setting of
   "stop workflow", and for its own "not supported on engine v2" errors.
7. **A continue runs node code. A resume after a deadline or a resume request does not.** The rule
   of ADR-20260902-steps-declare-waits stays true for waits. A continue is the second case that
   runs node code again, after the sub-execution resume of
   ADR-20261020-run-a-sub-workflow-as-its-own-execution.
8. **All rounds share one step row and one iteration.** `step:started` is published when a step
   first runs, and again only after a wait that was announced with `step:waiting`. A resume from a
   wait for actions or for a sub-execution publishes nothing. So the editor shows one run of the
   node, as engine v1 does. A retry or a timeout of a declaring step applies to one round, and the
   time it waits for its actions does not count. The declaring step's graph successors run only
   after its final outputs.
9. **The engine and the shim know no AI library.** All AI knowledge stays in the node. The node
   counts its own rounds (for example `maxIterations`). The engine caps the number of rounds and
   spawned steps in one execution. A step that goes over the cap fails. The engine checks a cap
   with a count, so the caps are soft: rounds that run at the same time can exceed a cap slightly.
10. **A round can have no actions.** The engine records the round, suspends the step and continues
    the node at once, because no spawned step exists to wake it. The continuation shows that round
    without outcomes, and the node decides what it means. The shim hands a v1 node an empty
    response, as engine v1 does.
11. **A step that has declared actions cannot declare a wait or a sub-execution.** Such a step
    fails. A spawned step can still wait or call a sub-workflow.
12. **The declaring node, not the engine, enforces an approval.** An approval is a spawned step of
    the declaring step. It runs the approval node, which waits for a human. Example: the LLM asks
    for the gated tool A and the tool B. The node declares the round `approval(A), B`. After the
    human approves, the node declares the round `A`. It does this with code and without an LLM call,
    and A runs with the arguments from before the approval. The next LLM call gets `output(A)` and
    `output(B)`. So the node must get `output(B)` together with `output(A)`, and it must not see the
    approval again.

```mermaid
sequenceDiagram
  participant E as Engine
  participant A as Declaring step (agent)
  participant T as Spawned steps (tools)
  E->>A: run the first round with the gathered inputs
  A-->>E: actions [search(a), search(b)] and a round payload
  E->>E: record the round, set the agent step to waiting
  E->>T: run one spawned step for each action
  T-->>E: each one settles (an error is data)
  E->>E: last action settled: wake the agent step once
  E->>A: continue with the same inputs and the continuation
  A-->>E: final outputs
  E->>E: plan the agent step's graph successors
```

## Alternatives Considered

- **One sub-execution for each action.** Rejected, mainly because tool parameters use expressions
  such as `$('Webhook').item.json.email`. Those read the steps of the current execution, and a
  sub-execution has only its own steps. Also, the sub-execution path starts stored workflows, which
  a tool node is not. An execution for each tool call costs much more than a step, and it shows in
  the executions list. A sub-execution is still right for a tool that calls a stored workflow.
- **One mechanism for actions and sub-workflow calls.** Deferred, not rejected. An action would
  have a kind, which says what runs it: a spawned step, or a sub-execution. A sub-workflow call
  has the same shape as a round: the step suspends, a sub-execution runs, and the node runs again
  with the result. This option would need two decisions that this record does not make. The first
  is where the result of a sub-execution is stored, because a sub-execution has its own retention.
  The second is how a v1 node that runs again from its start makes more than one call. A
  sub-workflow call keeps its own declaration
  (ADR-20261020-run-a-sub-workflow-as-its-own-execution).
- **A dedicated continue method on the executor.** Deferred, not rejected. It would give a
  v2-native node a separate entry point for the rounds after the first. The shim would still call
  the `execute` method of a v1 node, which is the only method that a v1 node has for this. So a
  v1 node would gain nothing, and the step worker and every executor would need a second code
  path.
- **Run the whole agent loop inside one step.** Rejected. A HITL tool cannot pause one tool call,
  the step holds a worker for the whole agent run, and tool runs do not appear as steps.
- **A new step status for waits that only the engine ends.** Rejected. A step that awaits a
  sub-execution is already `waiting` (ADR-20261020-run-a-sub-workflow-as-its-own-execution), and
  one status for both keeps the status machine and its consumers as they are. The wait declaration
  already tells an engine-internal wait from a wait for something outside the execution.
- **Put the results into the declaring step's resume cause or its inputs.** Rejected. Many actions
  settle at the same time and would race on one column, a later resume overwrites the cause, and
  inputs that change for each round would change what `$json` and paired items see.
- **Add one step row or one iteration for each round.** Rejected. Expressions such as `$('Agent')`
  and `$runIndex`, and loop passes, would see each round as a run of the node. Engine v1 also keeps
  one run index for all rounds.
- **A failed action is always data.** Rejected. A tool that the user set to stop the workflow
  would not stop it, and a tool that engine v2 does not support would read as a success.
- **Run an approval and its tool as one spawned step.** Deferred, not rejected. The engine would
  run the tool after the human approves, and the node would get the tool's output or a refusal in
  one round. The engine would own the gate. This option would need node code on a resume, which
  ADR-20260902-steps-declare-waits rules out, or an engine that reads the approval from the
  approval node's output. A v1 agent node would also need a new version, or a shim that hides the
  difference. The step from approval to tool is code without an LLM call, so it can move out of
  the node later.
- **Fail a step whose round has no actions, or let the shim run the node again in process.**
  Rejected. Failing the step stops an agent that engine v1 lets recover. A run inside the shim
  takes the decision away from the node, and it is a round that the engine neither stores nor
  counts.

## Consequences

- The number of steps in an execution no longer follows from the graph. Every rule that counts
  graph steps, or keys a step by node and iteration, must leave spawned steps out or handle them
  apart: the completion count, fail-fast, the final status, the expression data loader, successor
  planning and the read path. Without that, an execution can end early, a failed action can fail
  the execution, and two calls of one tool overwrite each other.
- Expressions cannot read the outputs of a spawned step, as in engine v1, where a tool's output
  is not on its `main` output.
- A `waiting` step does not always wait for something outside the execution. The `step:waiting`
  event already tells the two apart. Other code that reacts to a waiting step, for example to
  close a chat stream, must read its wait declaration.
- A worker that stops during a round leaves the declaring step `running`. Reconciliation fails a
  stale running step and does not run it again, as for a graph step. So a crash during a round
  fails the declaring step.
- Two open approvals in one execution need step-bound resume tokens
  (ADR-20260904-a-derived-token-authorizes-a-resume-request).
- The actions of one round can run in any order. The continuation lists their outcomes in the
  order that the node declared them.
- The wake must see every settlement of the round. Two actions that settle at the same time must
  not both miss it, because nothing from outside can end the wait. So each action checks for the
  wake after its own settlement has committed, and not in the same transaction. Before the engine
  wakes a declaring step, it checks the round for a fatal error. So a fatal error cannot lose
  against the last action that settles. The engine wakes the declaring step before it refreshes
  the live status of the execution.
- A crash can leave a round stuck in two windows: after the round commits and before its spawned
  steps are announced, and after the last action settles and before the wake. Reconciliation
  repairs both, not a wider transaction. It announces stale queued spawned steps again, and it
  wakes a waiting declaring step whose round's actions have all settled.
- A crash after a fatal error fails a declaring step, and before the engine cancels the pending
  actions of the round, leaves those actions unsettled. Reconciliation cancels a queued or waiting
  spawned step whose declaring step has settled. A running spawned step finishes, as on a cancel.
- An engine error before the run leaves a spawned step `running`, as it does a graph step.
  Reconciliation fails a stale running spawned step, and that failure wakes the declaring step.
- A tool that calls a stored workflow fails until a record allows its node type to call a
  sub-workflow (ADR-20261020-run-a-sub-workflow-as-its-own-execution, decision 3). The converter
  and `@n8n/workflow-engine-check` reject the tool types that engine v2 does not support.
- Cancelling an execution cancels its pending spawned steps. A spawned step that already runs
  finishes, as a graph step does, until steps can be aborted.
- The engine does not enforce an approval. The target check lets a node target a gated tool
  directly, and the node decides if the approval runs first. An approval costs one extra round,
  which makes no LLM call but counts against the round caps.
- The continuation grows with each round. The node's own round limit and the engine cap bound it.
- A node can move from one AI library to another without a change in the engine or the shim.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20260902-steps-declare-waits, ADR-20261020-run-a-sub-workflow-as-its-own-execution, ADR-20260904-a-derived-token-authorizes-a-resume-request, ADR-20261123-attach-sub-nodes-to-the-graph-outside-its-edges
