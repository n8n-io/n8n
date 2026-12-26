# Add spawnable sub-nodes to the graph without edges

Date: 2026-12-07

Status: Active

Decision Owner: Core Execution

Source: https://linear.app/n8n/issue/CET-648

## Context

In engine v1, sub-nodes such as a chat model, a memory or a tool connect to a root node, such as
an AI Agent, over typed connections (`ai_languageModel`, `ai_tool` and others). There are two
groups:

- **Inline sub-nodes.** The root node runs them inside its own step, for example a chat model.
- **Spawnable sub-nodes.** The root node asks the engine to run them, for example a tool
  (ADR-20261207-steps-declare-actions-that-the-engine-runs-as-steps).

A sub-node can have sub-nodes of its own.

An engine v2 graph has nodes and edges. An edge carries data and decides whether its target runs.
The converter keeps only `main` connections. So the graph holds no sub-nodes, and a node that
needs sub-nodes cannot run.

## Decision

The engine stays free of the sub-node concept. The converter and the shim carry that complexity.

1. **The engine does not know sub-nodes.** The graph has no typed edge, no attachment and no node
   type for them.
2. **A spawnable sub-node is a plain node of the graph, without edges.** It is in the graph only
   because the engine must run it as a spawned step. It keeps its regular type, usually `v1-node`.
3. **An inline sub-node is not in the graph.**
4. **The converter puts the full sub-node tree into the root node's config.** The tree holds every
   sub-node, inline and spawnable, with its config and its connection type. The shim reads the
   tree and hands the node its sub-nodes in the v1 form. A sub-node with sub-nodes of its own,
   such as a nested agent, has its sub-tree in its own config too.
5. **The converter decides which sub-node is inline and which is spawnable.** It reads the
   connection type for this.
6. **The engine plans only the nodes that the trigger reaches over edges.** A node without edges
   runs only as a spawned step.
7. **The engine checks only that the target of an action is a node of the graph.** Any step can
   declare an action on any node of the graph. Further checks, for example that the target is a
   tool of the declaring node, are in the shim. Engine v1 does not check the target either.
8. **The converter validates the sub-node tree.** It drops disabled sub-nodes. It rejects a
   sub-node that the trigger also reaches over `main`, a sub-node that is a trigger, a cycle,
   and a sub-node type on the denylist of node types that engine v2 does not support.

The converter turns this v1 workflow:

```mermaid
flowchart LR
  T[Trigger] --> A[AI Agent]
  A --> R[Respond]
  M[Chat model] -. ai_languageModel .-> A
  S[Search tool] -. ai_tool .-> A
  P[Approval] -. ai_tool .-> A
  G[Gated tool] -. ai_tool .-> P
```

into this engine v2 graph:

```mermaid
flowchart LR
  T[Trigger] --> A["AI Agent<br/>(config holds the sub-node tree)"]
  A --> R[Respond]
  S[Search tool]
  P[Approval]
  G[Gated tool]
```

The chat model is an inline sub-node, so it is only in the agent's config. The two tools and the
approval are spawnable, so they are nodes without edges.

## Alternatives Considered

- **Attachments: a list next to the edges that links each sub-node to its root.** Rejected. The
  engine would store and validate a relation that it never acts on. The only use would be a check
  of action targets. That check would guard against a faulty converter or shim, and the engine
  trusts both in any case.
- **A list of allowed callers in the graph.** Deferred. The engine could then check that a node
  is allowed to spawn a step for a given node. This would protect against a faulty or malicious
  node. The converter would flatten the sub-node tree into that list. Engine v1 has no such
  check, and no requirement asks for one.
- **Typed edges in the list of edges.** Rejected. An edge carries data and decides whether its
  target runs. A sub-node connection does neither, so every algorithm that reads edges would need
  a filter. A missing filter would fail without an error.
- **All sub-nodes as graph nodes, also the inline ones.** Rejected. The engine never runs an
  inline sub-node.
- **No sub-nodes in the graph.** Rejected. The engine runs a step for a node of the graph. A
  spawned step would need a second source of nodes.

## Consequences

- The stored graph keeps its format. It only gets more nodes.
- The converter must know which connection types lead to spawnable sub-nodes.
- The config of a spawnable sub-node exists twice: in its graph node and in the root node's
  config. The engine runs the graph node. The shim reads the root node's config.
- The shim resolves the expressions of inline sub-nodes.
- A faulty node can make the engine run any node of the graph. Nothing in the engine prevents it.
- Code that picks nodes because no edge leaves them must look only at nodes that the trigger
  reaches. An example is the result of a sub-execution.
- A tool that two agents share is one node of the graph.
- An approval and the tool behind it are two unrelated nodes for the engine. The root node reads
  their relation from its config.
- The read path shows a spawned step under its declaring step. It takes the connection type, and
  the nesting under an approval, from the workflow and not from the graph.
- In a manual run, a pinned spawnable sub-node answers every action with its pinned output and
  does not run. Pinned data on an inline sub-node is not supported.
- An inline sub-node leaves no step. ADR-20261207-store-extra-step-data-in-an-append-only-journal
  decides where its runs and its token usage go.

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261207-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261207-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps, ADR-20261207-store-extra-step-data-in-an-append-only-journal
