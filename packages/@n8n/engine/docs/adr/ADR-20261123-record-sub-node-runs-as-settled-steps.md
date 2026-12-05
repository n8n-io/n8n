# Record sub-node runs as settled steps

Date: 2026-11-23

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-649

## Context

Some sub-nodes run inside their root node's step, for example the chat model and the memory of an
AI Agent (ADR-20261123-attach-sub-nodes-to-the-graph-outside-its-edges, decision 2). In engine v1,
each call of such a sub-node is a run of its node, with its output and its token usage. The logs
show these runs under the agent.

In engine v2, these sub-nodes are graph nodes, but no step runs them, so nothing stores their
runs. The step table `workflow_step_execution` holds graph steps and spawned steps, and a `kind`
column tells them apart
(ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps). The engine
stores outputs and derives inputs.

## Decision

1. **Each call of a sub-node that runs inside its root's step is one row in the step table.** The
   row has a third kind, `recorded`. It names the sub-node and its declaring step, which is the
   step that made the call.
2. **A recorded step is inserted already settled.** The engine never queues, claims or runs it.
   The executor returns the recorded runs with each step result. The engine writes them in one
   statement before it writes the result, so the rows stay whatever status the step ends in: the
   calls ran and used their tokens. The recorded runs exist only in the worker's memory, so
   reconciliation could not write them later. Recorded runs are not a kind of step result. A
   result of any kind can carry them: outputs, a wait, a sub-execution or actions. The key of a
   recorded step is its declaring step, the declaring step's attempt, the round in which the call
   ran, and its position among the recorded steps of that round. A retried step runs its node
   again, so each attempt keeps its own recorded steps. A run that ends with outputs has a round
   number too, although it writes no round row. The engine sets the position from the order of the
   recorded runs in the step result. A recorded step stores the attempt in the `attempt` column,
   which every step has. The other key columns are those that key a spawned step
   (ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps, decision
   3). So the step table has no column that only a recorded step uses.
3. **A recorded step stores outputs only.** For a chat model, that is the LLM response with its
   token usage. The input, such as the prompt, is not stored.
4. **Every query that counts, plans or continues steps filters on an explicit kind.** So these
   queries never see a recorded step. This extends decision 6 of
   ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps.

## Alternatives Considered

- **A separate table for recorded runs.** Rejected. It needs its own read path, its own deletion
  and its own live events.
- **A JSON column on the declaring step's row.** Rejected. The engine would write the whole value
  again in every round.
- **A JSON column on the round row.** Rejected. Every run of a node with sub-nodes would need a
  round row, also a run that ends with outputs. The read path and the live events would not see
  these runs as steps.
- **A sequence number for each declaring step as the key.** Rejected. It would be a column that
  only recorded steps use, and the engine would have to continue the count from one round to the
  next.
- **Store the input too.** Rejected. It breaks the rule that the engine stores outputs only. The
  engine cannot derive the input either, because the node builds the prompt in memory.

- **Write the recorded steps in the transaction of the step's status change.** Rejected. A
  recorded step would then exist only when the status change wins. No reader needs that: every
  query that counts, plans or continues steps ignores recorded steps. A worker that loses the
  step, or a crash after the node ran, would lose runs that already used tokens. The transaction
  would also need the lock on the execution row for the foreign key of the insert.

## Consequences

- The read path shows chat model and memory runs and their token usage under the root node, as
  engine v1 does.
- The exact prompt of a model call is not shown. The read path can later show what the prompt was
  built from, or the node can build it again on demand.
- The step table grows with each LLM call and each memory call.
- The key needs a round number for every run of node code. A step that awaits a sub-execution
  runs its node again in the same round (ADR-20261020-run-a-sub-workflow-as-its-own-execution).
  The recorded runs of that second run would repeat the keys of the first run. No node with
  sub-nodes can call a sub-workflow, so this does not occur. A record that allows such a call must
  give the second run its own round number.
- The check constraint on the step table covers the third kind.
- Recorded steps are deleted with their execution, as all step rows are.
- A step that fails, is cancelled or is retried keeps the recorded steps of each run. A retry
  applies to one round (ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps,
  decision 8), so the attempts of one step can differ from round to round. For each round, the
  read path shows the recorded steps of the latest attempt that ran it. A token total can sum all
  of them.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261123-attach-sub-nodes-to-the-graph-outside-its-edges, ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps, ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261020-run-a-sub-workflow-as-its-own-execution
