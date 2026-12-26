# Store rounds in their own table and spawned steps with the graph steps

Date: 2026-12-07

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-648

## Context

With ADR-20261207-steps-declare-actions-that-the-engine-runs-as-steps, one step runs many rounds,
and each round can spawn steps. The terms in this record come from that record.

The table `workflow_step_execution` holds one row for each node and iteration of an execution.
Its `outputs` column means "the step settled", and successors and expressions read it. The engine
overwrites `wait_declaration` and `resume_cause` on each wait. Planning, the completion count and
fail-fast expect each row to be the run of a node that the graph planned. The engine stores
outputs and derives inputs.

## Decision

1. **Each round that ends with actions is one row in a new table, `workflow_step_round`.** The key
   is the step and the round number. The row holds the actions and the opaque round payload. The
   engine never updates it. A round that ends with outputs writes no row.
2. **The step worker writes the round row and sets the step to `waiting` in one transaction.** The
   round exists only in the worker's memory until then. A duplicate write does nothing.
3. **Spawned steps live in `workflow_step_execution`.** A `kind` column tells a graph step from a
   spawned step. A spawned step also has its declaring step, its round and its position in the
   list of actions of the round. These three are its key, with a unique index. The existing unique
   index on execution, node and iteration applies to graph steps only. A tool that runs two times
   in one iteration gives two spawned steps with the same node and iteration.
4. **The orchestrator creates the spawned steps of a round.** It creates them as it creates graph
   steps, so the engine adds no step to an execution that has ended. The unique index makes a
   repeat harmless.
5. **A spawned step's node is the action's target node.** Its iteration is the declaring step's
   iteration. Its declaring step can be a graph step or another spawned step.
6. **A spawned step stores no input.** Its action in the round row refers to one input item of
   the declaring step. The input of an action has a kind. The only kind is `inputItem`: the index
   of an item in the first input of the declaring step. The round row stores no copy of the item,
   so the rule "store outputs, derive inputs" holds. The step worker reads the input of a graph
   step from its predecessors. For a spawned step, it reads the referenced item of the declaring
   step. This is the one place where the step worker
   tells the two kinds apart. A spawned step sees expressions as its declaring step does.
7. **The engine builds the continuation from all round rows of the step and their spawned
   steps.** The outcome of an action is stored one time, in its spawned step. So a round payload
   needs only what is new in that round. The engine does not read the payload.
8. **Every query that must see graph steps only is a named store method that filters on `kind`.**
9. **Round rows and spawned steps are deleted with their execution.**

A row of the new table `workflow_step_round`:

```jsonc
{
  "step_id": "<uuid>",       // key, part 1: the declaring step
  "round": 0,                // key, part 2: the number of the round, from 0
  "execution_id": "<uuid>",
  "actions": [               // in declared order. The index is the position of the action
    {
      "nodeId": "<id>",      // the target node. The engine reads it
      "inputs": {
        "kind": "inputItem", // the engine reads it. "inputItem" is the only kind
        "itemIndex": 0       // the item of the declaring step's first input that the spawned
                             // step gets as its input
      },
      "context": {}          // opaque. The spawned step gets it as `actionContext`
    }
  ],
  "payload": {},             // opaque: what the node needs in later rounds
  "created_at": "<time>"
}
```

The new columns of `workflow_step_execution`:

```jsonc
{
  "kind": "spawned",                // "graph" or "spawned". The default is "graph"
  "declaring_step_id": "<uuid>",    // null for a graph step
  "round": 0,                       // null for a graph step
  "position": 0                     // null for a graph step
}
```

## Alternatives Considered

- **A separate table for spawned steps.** Rejected. A spawned step needs the whole step
  lifecycle: claim, status changes, waits, cancellation and events. Each of these would have to
  handle two tables.
- **Keep the rounds in the step row's existing columns.** Rejected. `outputs` means "settled", and
  the other columns hold one value, while rounds are a history.
- **A JSON list of rounds on the step row.** Rejected. The engine would write the whole list again
  in each round.
- **One row for each action instead of each round.** Rejected. A round also holds data that
  belongs to no action, such as the assistant's text. A round can also have no action.
- **One transaction for the round row, the status and the spawned steps.** Rejected. It would
  leave no state in between, but the step worker would have to create the spawned steps. A stuck
  round is repaired by reconciliation instead.
- **Store the input on the spawned step.** Rejected. The step worker would not need to know the
  kind, but the engine would store the same data two times.
- **An action carries its input itself (kind `raw`).** Deferred. A node could give a spawned
  step data that it builds, but the round row would store an input item again for each action.
  It can be a second kind of input later.
- **Tell spawned steps apart by a null declaring step.** Rejected. An explicit `kind` makes each
  filter visible in the code.

## Consequences

- A step row keeps its meaning: one row is one run of a node. Workflows without agents do not pay
  for rounds.
- A graph-only query that forgets the filter breaks without an error. Tests guard the completion
  count and fail-fast.
- For a moment, a round row can exist without its spawned steps.
- The step table grows with each action.
- To continue a step, the engine reads all its round rows and their spawned steps. That cost
  grows with the number of rounds.
- A node that repeats earlier rounds in its payload stores them more than one time. The engine
  does not prevent this.
- A round payload must be JSON. The node serialises its own state. Payloads and outputs stay
  inline.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261207-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261207-add-spawnable-sub-nodes-to-the-graph-without-edges, ADR-20261207-store-extra-step-data-in-an-append-only-journal
