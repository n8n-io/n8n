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
an AI Agent, over typed connections (`ai_languageModel`, `ai_tool` and others). There are
**inline sub-nodes** that the root node runs directly inline (for example `ai_languageModel`) and
**spawnable sub-nodes** for which the root node returns an `EngineRequest` to run them via the
engine (for example `ai_tool`). Certain sub-nodes can have further sub-nodes.

The converter only keeps main edges and hence the engine v2 graph does not contain
information about sub-nodes and their relationships. Nodes that rely on sub-nodes cannot run.

With ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps, a sub-node can run as a
spawned step, so it must be a node of the graph.

## Decision

1. **The engine knows only about spawnable sub-nodes.** Inline sub-nodes are not in the graph.
   The sub-nodes keep their regular type, usually `v1-node`. The converter filters out connections 
   to inline sub-nodes based on the connection type.
2. **Spawnable sub-nodes are connected to their root node via an attachment.** Not via a regular
   edge. An attachment links a spawnable sub-node to the nearest node above it that declares
   actions. The converter flattens through nodes that do not declare actions, such as approvals.
   An attachment simply names its sub-node and its root node.
3. **The engine checks that a root node is allowed to spawn a given sub-node step.** It reads
   the attachments for this. It does not need to walk the graph.
4. **The converter adds the full sub-node graph information into the root node's config.** The
   shim can then pass this on to the node in a v1 compatible format including the hierarchical
   structure. Sub-nodes with sub-nodes get the respective sub-tree into their config, too.
5. **Attachments are not regular edges.** Edge walking algorithms do not follow them. Nodes
   that are only connected to via attachments are not considered as terminal nodes.
6. **The converter validates the sub-node graph. NOT the engine.** The converter drops disabled
   sub-nodes. The converter rejects the following cases:
    - A node reached over a sub-node and a main connection.
    - A sub-node relation that does not match the allowed kinds of connections of its parent and
      child.
    - A sub-node cannot be a trigger.
    - Cyclic sub-node graphs.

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
  S[Search tool] -. attachment .-> A
  P[Approval] -. attachment .-> A
  G[Gated tool] -. attachment .-> A
```

Solid arrows are edges. Dashed arrows are v1 sub-node connections in the first diagram and
attachments in the second. The chat model is an inline sub-node, so it is only in the agent's
config. The approval does not declare actions, so the gated tool attaches to the agent.

## Alternatives Considered

- **Store all sub-nodes and the full sub-node relations inside the graph.** Rejected, because
  the engine would store and validate a hierarchy it never acts on, and the shim needs the
  sub-node tree in a v1 shape anyway.
- **Typed edges in the list of edges.** Rejected, because an attachment does not do what an edge
  does. An edge carries data and decides whether its target runs. An attachment does neither.
  With typed edges, every algorithm that reads edges would need a filter on the edge type. A
  missing filter would fail without an error, for example as settlement that waits forever for a
  sub-node. A separate list keeps that difference in the graph type.
- **Keep the sub-nodes only inside the root node's configuration.** Rejected, because the engine
  does not read node configuration. A relation that the engine checks must be in the graph. Here,
  the engine could not check action targets, and tool runs would have no graph node to name their
  steps.
- **Sub-nodes as graph nodes without edges, with the connections in the root's configuration.**
  Rejected for the same reason. The relation between the nodes would be outside the graph, so the
  engine could not check an action's target.

## Consequences

- The converter needs to be aware of which sub-node connection types lead to sub-nodes that
  can run on the engine as spawned steps and which don't.
- The stored graph and the graph type in the API between the control plane and the data plane
  change.
- The configuration of a spawnable sub-node exists twice: in its graph node and in the root
  node's config. The shim uses the root node's config. The engine uses the graph node's config.
- The shim needs to resolve expressions inside inline sub-nodes.
- Chat model and memory nodes are not in the graph and hence never action targets.
- A sub-node that two roots share is one node with two attachments, for example one tool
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

## Links

RFC: -

Documentation: -

Related ADRs: ADR-20261123-steps-declare-actions-that-the-engine-runs-as-steps, ADR-20261123-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps, ADR-20261123-record-sub-node-runs-as-settled-steps
