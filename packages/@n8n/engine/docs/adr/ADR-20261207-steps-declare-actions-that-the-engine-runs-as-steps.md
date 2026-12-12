# Steps declare actions that the engine runs as steps

Date: 2026-12-07

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-648

## Context

This record uses these terms:

- **Declaring step:** a step whose node asks the engine to run other nodes for it, for example an
  AI Agent that asks for tool calls.
- **Action:** one such request, for example one tool call.
- **Spawned step:** the step that runs one action.
- **Round:** one run of the declaring step's node. A round ends with actions or with outputs. For
  an agent, a round is usually one LLM call for each input item.
- **Continuation:** the list of all earlier rounds of a declaring step, each with its payload and
  the outcome of each of its actions.

In engine v1, each call of the AI Agent node's `execute` makes one LLM call for each input item.
When the LLM asks for tools, the node returns an `EngineRequest`. Engine v1 runs each tool node
and calls `execute` again with an `EngineResponse`. Approvals by a human and nested agents use the
same path.

Engine v2 plans steps only from the edges of the graph. An LLM decides at run time which tools
run, how often, and with which arguments. The shim refuses an `EngineRequest`, so an agent with
tools fails.

## Decision

```mermaid
sequenceDiagram
  participant W as Step worker
  participant O as Orchestrator
  W->>W: run the agent node (round 0)
  W->>W: the node returns actions: write the round, set the step to waiting
  W->>O: round:recorded
  O->>O: create one spawned step for each action
  O->>W: step ready, for each spawned step
  W->>W: run each tool node, settle its step
  W->>O: step settled
  O->>O: all actions of the round settled: wake the agent step
  O->>W: step ready: agent
  W->>W: run the agent node again, with the continuation (round 1)
  W->>O: step settled, with final outputs
  O->>O: plan the graph successors
```

1. **A step can declare actions.** This is a fourth kind of step result, next to outputs, a wait
   and a sub-execution. The declaration holds a list of actions and an opaque round payload. The
   shim turns a v1 `EngineRequest` into actions.
2. **An action names a target node and carries the input of its spawned step.** The input and the
   metadata are opaque. The declaring node decides what the spawned step gets: one of its items,
   all of them, or data that it builds. For a v1 agent, the shim merges the agent's item with the
   tool arguments, as engine v1 does. The position of an action in the list identifies it. The
   engine does not check the target
   (ADR-20261207-add-spawnable-sub-nodes-to-the-graph-without-edges).
3. **The step worker only records the round.** It writes the round, sets its step to `waiting` and
   publishes `round:recorded` to the orchestrator. It does not read the actions and it creates no
   spawned step. It runs a spawned step as it runs any step. Only the input differs
   (ADR-20261207-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps).
4. **The orchestrator owns the round.** One handler runs on `round:recorded` and when a spawned
   step settles. It creates the spawned steps that are missing and announces them. When every
   action of the round has settled, it wakes the declaring step. The handler is safe to repeat.
5. **A spawned step has the full step lifecycle.** It can retry, wait, declare its own actions or
   call a sub-workflow. This is how a human approval and a nested agent work. It never plans graph
   successors.
6. **The declaring step is `waiting` while its actions run.** The engine writes this wait itself.
   It has no deadline and no resume binding, so only the engine ends it. The engine does not
   announce it with `step:waiting`.
7. **To continue is to run the node again.** The node gets the same inputs as in the first round,
   plus the continuation. The engine calls the executor's `execute` again for this. There is no
   second entry point. The continuation holds every earlier round, in order. The outcomes of a
   round are in the order of its actions.
8. **A failed action is data, unless its error is marked fatal.** The error goes into the
   continuation, and the node decides what it means. A fatal error fails the declaring step and
   the execution, and the engine cancels the pending actions of the round. The engine reads only
   the flag. The shim sets it when the target node has an explicit on-error setting of "stop
   workflow".
9. **All rounds share one step row and one iteration.** So the editor and expressions see one run
   of the node, as in engine v1. A retry or a timeout applies to one round. The graph successors
   run only after the final outputs.
10. **A round can have no actions.** The orchestrator wakes the declaring step at once, and the
    node decides what the empty round means.
11. **A step that has declared actions cannot declare a wait or a sub-execution.** Such a step
    fails. No node needs this, and the engine would have to define how a resume and a
    continuation combine.
12. **The declaring node, not the engine, enforces an approval.** An approval is a spawned step
    that waits for a human. After it settles, the node declares the gated tool in a new round.
13. **The engine and the shim know no AI library.** The node counts its own rounds. The engine
    caps the number of rounds and spawned steps in one execution, and a step that goes over a cap
    fails. The caps are soft.

## Alternatives Considered

- **One sub-execution for each action.** Rejected. Tool parameters use expressions such as
  `$('Webhook').item.json.email`, which read the steps of the current execution. An execution for
  each tool call also costs much more than a step.
- **Run the whole agent loop inside one step.** Rejected. An approval could not pause one tool
  call, the step would hold a worker for the whole agent run, and tool runs would not be steps.
- **The step worker creates the spawned steps in the transaction that writes the round.**
  Rejected. The step worker would have to know spawned steps, and the logic of a round would be in
  two places. With this decision, the step worker only runs steps and records what they return.
  The orchestrator is the one that creates steps.
- **One step row or one iteration for each round.** Rejected. Expressions such as `$('Agent')`
  and `$runIndex`, and loop passes, would see each round as a run of the node.
- **A new step status for a wait that only the engine ends.** Rejected. A step that awaits a
  sub-execution is already `waiting`, and the wait declaration tells the two cases apart.
- **A failed action is always data.** Rejected. A tool that the user set to stop the workflow
  would not stop it.
- **One mechanism for actions and sub-workflow calls.** Deferred. A sub-workflow call has the
  shape of a round with one action. It keeps its own declaration for now
  (ADR-20261020-run-a-sub-workflow-as-its-own-execution).
- **A continuation that holds the last round only.** Rejected. A node would have to keep its
  whole history in each payload. The engine stores every round in any case, so it can hand all
  of them to the node.
- **A dedicated continue method on the executor.** Deferred. It would give a v2-native node a
  separate entry point for the rounds after the first. A v1 node would gain nothing, because the
  shim calls its `execute` in any case. The method can be added later without a change to
  storage.
- **Run an approval and its tool as one spawned step.** Rejected. The engine would own the gate,
  but it would need node code on a resume, which ADR-20260902-steps-declare-waits rules out.

## Consequences

- The number of steps in an execution no longer follows from the graph. The orchestrator knows
  two kinds of step. When a graph step settles, it plans the successors. When a spawned step
  settles, it checks the round.
- A continue runs node code. It is the second case that does, after the resume from a
  sub-execution. A resume after a deadline or a resume request still does not.
- Between the round write and the first spawned step, the execution has a waiting step and no
  queued step. So the status of the execution can read `waiting` for a moment. The step worker
  does not refresh that status for a round. The orchestrator refreshes it after it creates the
  spawned steps.
- A crash or a lost message can leave a round stuck. Reconciliation publishes `round:recorded`
  again for a declaring step whose `round:recorded` message was not handled. The same handler
  then creates what is missing or wakes the step.
- Reconciliation treats a stale spawned step as it treats a stale graph step. It also cancels a
  pending spawned step whose declaring step has settled.
- A worker that stops during a round leaves the declaring step `running`. Reconciliation fails it
  and does not run the round again, because a second run can repeat side effects.
- A `waiting` step does not always wait for something outside the execution. Code that reacts to
  a waiting step must read its wait declaration.
- The actions of one round can run in any order.
- Cancelling an execution cancels its pending spawned steps. A spawned step that already runs
  finishes, as a graph step does.
- Two open approvals in one execution need step-bound resume tokens
  (ADR-20260904-a-derived-token-authorizes-a-resume-request).
- An approval costs one extra round. It makes no LLM call, but it counts toward the caps.
- A tool that calls a stored workflow is not supported. The converter rejects it.
- A node can move from one AI library to another without a change in the engine or the shim.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20260902-steps-declare-waits, ADR-20261020-run-a-sub-workflow-as-its-own-execution, ADR-20260904-a-derived-token-authorizes-a-resume-request, ADR-20261207-add-spawnable-sub-nodes-to-the-graph-without-edges, ADR-20261207-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps
