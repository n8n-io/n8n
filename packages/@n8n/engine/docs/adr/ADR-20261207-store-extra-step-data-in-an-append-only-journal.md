# Store extra step data in an append-only journal

Date: 2026-12-07

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-649

## Context

A step row stores the outputs of its step and nothing else about the run.

Some nodes produce more data that users must see. An AI Agent runs its chat model and its memory
inside its own step (ADR-20261207-add-spawnable-sub-nodes-to-the-graph-without-edges). In engine
v1, each call of such a sub-node is a run of its node, with its output and its token usage, and
the logs show these runs under the agent.

In engine v2, these sub-nodes are not in the graph and no step runs them. So nothing stores their
runs.

## Decision

The engine gets one simple, general store for such data: the journal. It is restricted on
purpose.

1. **A new table, `workflow_step_journal`, holds one row for each entry.** Each entry belongs to
   one step.

   | Column | Meaning |
   | --- | --- |
   | `id` | Ordered. It gives the order of the entries. |
   | `execution_id` | The execution. The entry is deleted with it. |
   | `step_id` | The step that wrote the entry. |
   | `attempt` | The attempt of the step in which the entry was written. |
   | `round` | The round of the step in which the entry was written. 0 for a step without rounds. |
   | `payload` | JSON. Opaque to the engine. |
   | `created_at` | |

2. **The payload is opaque.** The writer decides its shape. For a v1 agent, the shim writes one
   entry for each chat model call and each memory call.
3. **The engine hands the executor an append function with each step request.** The function
   takes a list of payloads. The executor can call it at any time during the run.
4. **The engine sets the step, the attempt and the round of an entry.** The writer passes only the
   payload, so it cannot label an entry wrongly.
5. **For the engine, the journal is write-only and append-only.** The engine never reads or
   changes an entry. No rule that plans, counts or continues steps depends on the journal. Only
   the read API of the data plane reads it, to show the entries in the UI.
6. **Each call of the append function is one insert.** It is not part of the transaction that
   writes the step result. So an entry stays, whatever status the step ends in.
7. **A failed append rejects the promise of the append function.** The executor decides what that
   means for the step. The v1 shim logs a warning and does not fail the step, because the journal
   only feeds the logs.
8. **The attempt and the round are labels, not a key.** The journal has no unique index. The `id`
   gives the order.

## Alternatives Considered

- **Recorded steps: one row in the step table for each sub-node call, with its own kind.**
  Rejected. The engine would learn a concept that it never acts on. Every query that plans or
  counts steps would need a filter for that kind, and the rows would need key rules for round,
  attempt and position.
- **Return the entries with the step result.** Rejected. A failed step throws and has no result,
  so its entries would be lost. An executor also could not write during the run.
- **A JSON column on the step row or on the round row.** Rejected. The engine would write the
  whole value again for each new entry, and not every run has a round row.
- **The writer puts the attempt and the round into the payload.** Rejected. The executor does not
  know the attempt, and the read path could not trust the labels.
- **Typed columns, such as the sub-node or the token usage.** Rejected. They would put AI concepts
  into the engine.
- **A failed append fails the step.** Rejected. A retry would repeat the LLM calls and the side
  effects of the node, only to write data for the logs.

## Consequences

- The logs can show chat model runs, memory runs and token usage under the agent, as engine v1
  does.
- The read path must know the payload shape of each writer. The shim and the read path agree on
  it. The engine does not check it.
- An entry is visible as soon as it is written. The shim can write at the end of a round or
  during the run.
- A retried step appends new entries. The read path can show the latest attempt of each round. A
  token total can sum all attempts.
- A crash loses only the entries that the executor has not yet appended.
- If an append fails, the logs can miss entries of a step that succeeded. A retry does not repeat
  the calls of the node only to write its journal.
- A node that runs two times in one round and attempt appends more entries with the same labels.
- The engine cannot use the journal for its own decisions.
- The journal grows with each LLM call and each memory call. Payloads stay inline.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261207-add-spawnable-sub-nodes-to-the-graph-without-edges, ADR-20261207-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261207-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps
