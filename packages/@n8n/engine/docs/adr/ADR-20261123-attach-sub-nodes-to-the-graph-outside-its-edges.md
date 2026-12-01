# Attach sub-nodes to the graph outside its edges

Date: 2026-11-23

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-648

## Context

An engine v2 graph has nodes and edges. Each edge carries data and decides whether its target runs.
About a dozen algorithms read the edges on that basis: validation, loop rules, settlement, input
gathering, completion and successor queries.

In engine v1, sub-nodes such as a chat model, a memory or a tool connect to a root node, such as
an AI Agent, over typed connections (`ai_languageModel`, `ai_tool` and others). The root node
pulls them while it runs. The converter keeps only the nodes that the trigger reaches over `main`
connections, so it drops all sub-nodes, and the agent step fails at run time.

With ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps, a tool node runs as a
spawned step, so it must be a node of the graph.

## Decision

1. **The graph has a list of attachments next to its edges.** An attachment names a sub-node, the
   node it attaches to, a kind and an input index. The kind is the v1 connection type, and the
   engine treats it as an opaque string.
2. **A sub-node is a graph node of the new type `attached`.** It has the same configuration as a
   `v1-node`. The engine never plans it from edges, never uses it as a trigger and never creates
   a step for it when the execution starts. It runs as a step only when an action targets it. Other
   sub-nodes, such as a chat model or a memory, run inside the root node's step, as in engine v1
   (decision 6).
3. **No algorithm that follows the edges changes.** Attachments are not edges. Code that picks nodes
   because no edge leaves them, such as the terminal nodes of a sub-execution, skips `attached`
   nodes.
4. **The engine validates attachments.** Both ends exist. An `attached` node has no edge. Each
   `attached` node leads, through attachments, to a node that the trigger reaches. Attachments
   have no cycles.
5. **An action must target an `attached` node that leads, through attachments, to the declaring
   step's node.** Each attachment on that path must have a kind that the node it attaches to allows
   as a target. For example, a tool that a human approval gates attaches to the approval node, and
   the approval node attaches to the agent. The converter stores the allowed kinds with the graph,
   so the check does not depend on the run that declares the actions. The engine compares the
   strings and does not read them. A node that allows target kinds can also declare actions. For
   a v1 node, the converter infers both from its `ai_tool` attachments. An action can name the
   node that its target attaches to, and that attachment must be on a valid path. Without that
   name, the engine takes the direct attachment to the declaring step's node. If there is none, it
   takes the first valid path in the order of the attachment list. The choice sets where the run
   is shown. It never decides whether an approval runs: the declaring node does.
6. **The converter adds the sub-nodes of every node it keeps, recursively.** It drops disabled
   sub-nodes and every attachment whose node it drops. A node cannot be both a sub-node and a
   node that the trigger reaches over `main`. The converter rejects such a workflow. The shim
   turns attachments back into v1 connections, so a root node reads its sub-nodes as in engine v1.
7. **A graph without attachments has none.** Graphs stored before this decision stay valid.

```mermaid
flowchart LR
  T[Trigger] --> A[AI Agent]
  A --> R[Respond]
  M[Chat model]:::att -. "ai_languageModel 0" .-> A
  S[Search tool]:::att -. "ai_tool 0" .-> A
  C[Calculator tool]:::att -. "ai_tool 0" .-> A
  classDef att stroke-dasharray: 4 4
```

Solid arrows are edges. Dashed arrows are attachments.

## Alternatives Considered

- **Typed edges in the list of edges.** Rejected, because an attachment does not do what an edge
  does. An edge carries data and decides whether its target runs. An attachment does neither.
  With typed edges, every algorithm that reads edges would need a filter on the edge type. A
  missing filter would fail without an error, for example as settlement that waits forever for a
  sub-node. A separate list keeps that difference in the graph type.
- **Keep the sub-nodes inside the root node's configuration.** Rejected, because the engine does
  not read node configuration. A relation that the engine checks must be in the graph. Here, the
  engine could not check action targets, and tool runs would have no graph node to name their
  steps.
- **Sub-nodes as graph nodes without edges, with the connections in the root's configuration.**
  Rejected for the same reason. The relation between the nodes would be outside the graph, so the
  engine could not check an action's target. This option would need fewer changes, and it could
  migrate to attachments.

## Consequences

- The stored graph and the graph type in the API between the control plane and the data plane
  change.
- Chat model and memory nodes become graph nodes, but they are never action targets.
- A sub-node that two roots share is one node with two attachments, for example one chat model
  that two agents use.
- In a manual run, a pinned sub-node that is an action target answers every action with its
  pinned output and does not run. The caller supplies the pinned output with the start request, as
  it does for a seeded node. The engine creates no step from it at the start. Each spawned step
  that targets the node completes with that output. Pinned data on a sub-node that runs inside its
  root's step, such as a chat model or a memory, is not supported.
- The read path shows a spawned step under its declaring node, with the output under the
  attachment kind, as engine v1 does. A spawned step whose target attaches to a node between it
  and the declaring node, such as an approval, is shown under that node's run for the same call.
  Live updates and the read build this view with the same code.
- A sub-node that runs inside its root's step, such as a chat model, records its runs and token
  usage in engine v1. ADR-20261123-record-sub-node-runs-as-settled-steps decides where they go.
- The target check allows any node on a path of allowed kinds. A tool of a nested agent is on such
  a path too, so the check alone cannot stop the outer agent from calling it.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps, ADR-20261123-record-sub-node-runs-as-settled-steps
