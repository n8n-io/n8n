# Engine v2 glossary

Use these terms in code, comments and reviews. Keep definitions short. Add new terms in the PR that settles them. Record decisions in [ADRs](docs/adr/).

## Planes and processes

| Term | Definition |
| --- | --- |
| **Control plane (CP)** | The n8n main process. It manages workflows, users, credentials and access. It sends work to the data plane. |
| **Data plane (DP)** | The engine. It runs and stores executions and steps, in the main process or separately. |
| **Engine v2** | The execution engine in this package. Write “engine v2”, not “Engine 2.0”. Product versions and workflow execution order are separate. |
| **Engine v1** | The execution engine in `n8n-core`. |
| **Host** | The process that starts the engine and supplies its adapters: `packages/cli` in integrated mode or `serve.ts` in standalone mode. |
| **Role** | A function of an engine process: `api`, `orchestrator` or `step-worker`. One process can have several roles. |
| **Orchestrator** | The role that selects the next steps and decides when an execution ends. |
| **Step worker** | The role that takes steps from the step queue and runs them. |
| **Work queue** | A queue for engine messages. The orchestration queue carries planning messages. The step queue carries `step:ready`. |
| **Sweeper** | A periodic task that ends overdue waits (wait sweeper), repairs stuck records (reconciliation sweeper) or deletes old executions (retention sweeper). |

## Workflows and graphs

| Term | Definition |
| --- | --- |
| **Workflow document** | The full workflow from the control plane, including positions, disabled nodes and settings. The engine stores it as `WorkflowDocument`. |
| **Workflow graph** | The nodes and edges the engine runs, without disabled nodes or UI data (`WorkflowGraph`). Avoid “workflow” for the graph alone. |
| **Stored graph** | The graph with data the engine adds at start (`StoredWorkflowGraph`). It stays fixed throughout the execution. |
| **Node** | A point in the graph with an ID, name and step type. |
| **Step type** | The work a node does: `trigger`, `v1-node`, `wait`, `subworkflow` or `batch`. |
| **Edge** | A connection from one node’s output slot to another node’s input slot. |
| **Slot** | One input or output position in `StepSlots`. An unused output is `null`. An output with zero items is `[]`. |
| **Live edge, dead edge** | An edge is live if its source step completed and filled the output slot. Otherwise it is dead. |
| **Loop** | A cycle in the graph that a batch node controls. |
| **Batch node** | The node that supplies the next items to a loop or ends it. |
| **Pass** | One trip through a loop. Each pass starts after the previous pass is decided. |
| **Iteration** | The zero-based pass number of a step. Outside a loop, the iteration is 0. |

## Executions

| Term | Definition |
| --- | --- |
| **Execution** | One instance of a workflow graph that the data plane processes. Use “execution” for the whole workflow, not “run”. |
| **Execution status** | The state of the execution alone (`ExecutionStatus`): `queued`, `running`, `waiting`, `completed`, `failed` or `cancelled`. |
| **Live execution** | An execution that is `running` or `waiting`. A `queued` execution has no steps yet. |
| **Ended execution** | An execution that is `completed`, `failed` or `cancelled`. |
| **Execution mode** | How the execution started: `production` or `manual` (`ExecutionMode`). |
| **Host mode** | The host’s more specific mode, such as `WorkflowExecuteMode` in v1. |
| **Caller context** | Caller details the host passes to the step executor, such as user and project (`CallerContext`). |
| **Trigger output** | Outputs the caller supplies at start (`TriggerOutputs`). The engine records a completed step without running the trigger. |
| **Seeded steps** | Nodes the engine marks complete using outputs the caller supplies, such as pinned data (`SeededSteps`). |
| **Admittance** | The check that accepts or rejects a request before the engine creates an execution. |
| **Retention** | How long the engine keeps an ended execution. |

## Steps

| Term | Definition |
| --- | --- |
| **Step** | A unit of work in an execution. Each step has a UUID and a kind (`StepKind`). Avoid “task” and “node run” in engine code. |
| **Graph step** | A step for a node that the graph reaches. The execution, node and iteration uniquely identify it. Only graph steps count toward execution completion. |
| **Spawned step** | A step for an action. The declaring step, round and action position uniquely identify it. |
| **Step status** | The state of a step (`StepStatus`): `queued`, `running`, `waiting`, `completed`, `failed`, `skipped` or `cancelled`. |
| **Settled step** | A `completed`, `failed`, `skipped` or `cancelled` step. Its worker is done with it, and the orchestrator applies the outcome. A `failed` step can still change: the orchestrator can give it another run, or complete it and go on past the failure. The name is under review (CET-1593). |
| **Decided step** | A `completed`, `skipped` or `cancelled` step (`DECIDED_STEP_STATUSES`). Its status and outputs are final. Planning reads decided steps only. |
| **Skipped step** | A step the engine creates in the `skipped` state because no incoming edge is live. |
| **Decidable step** | A step whose predecessors are all decided. The engine can now run or skip it. |
| **Announce** | Publish a queue message about a step, such as `step:settled`. |
| **Step executor** | Host code that runs a `v1-node` step. |
| **Shim** | Code in `@n8n/node-engine-compatibility` that runs v1 nodes and translates v1 calls into engine declarations. |
| **Step error** | The name and message of the error that caused a step to fail, with optional stack and details (`StepError`). |
| **Item source** | The source step, slot and offset of output items (`ItemSource`). Only batch nodes specify it. |

## Waits, rounds and sub-executions

| Term | Definition |
| --- | --- |
| **Wait** | A pause while a step has no outcome. Its status is `waiting`. |
| **Wait declaration** | A condition that ends a wait (`WaitDeclaration`). Executors can specify a deadline, a request or whichever comes first (`ExecutorWaitDeclaration`). Only the engine declares waits for sub-executions, rounds or retries. |
| **Retry wait** | The wait of a failed step before its next run (`RetryWaitDeclaration`). Only the engine declares it. Its deadline runs the node again. |
| **Resume** | Move a waiting step back to `queued`. |
| **Resume cause** | A `ResumeCause` records a deadline, a request or the end of a sub-execution. Round completion has no separate `ResumeCause` variant. |
| **Resume request** | An external request with a resume token, such as a webhook call, form submission or approval. |
| **Resume binding** | The target of a resume URL: an execution (execution-bound) or a specific step (step-bound). |
| **Approval callback** | A step-bound request from Slack or Telegram when someone clicks an approval button. |
| **Round** | A set of actions a step declares together. The step waits until all actions settle. |
| **Action** | A request to run a node as a spawned step in a round. |
| **Action context** | Opaque data that the declaring step writes on one action. The spawned step gets it as `actionContext`, and the declaring step gets it back in its continuation. Not the same as the round **payload**, which only the declaring step gets back. |
| **Sub-execution** | An execution that a **parent step** starts through Execute Sub-workflow. The **parent execution** contains that step. |
| **Awaited, fire-and-forget** | The parent step waits for an awaited sub-execution to end. It continues immediately for a fire-and-forget sub-execution. |
| **Error execution** | An error workflow execution that the engine starts after a failure. The failed execution is the **error source**. |

## Reads

| Term | Definition |
| --- | --- |
| **Record** | Data the execution path reads and writes (`ExecutionRecord`, `StepRecord`). |
| **View** | Data the read path loads from storage (`ExecutionView`, `StepView`, `ExecutionProgressView`). |
| **Snapshot, detail** | The engine API returns an execution as a snapshot (`ExecutionSnapshot`, `ExecutionProgressSnapshot`) and each step as a detail (`StepDetail`, `StepProgressDetail`). |
| **Progress** | Execution status plus status and timing for graph steps only. It excludes spawned steps, outputs, errors, the graph and the workflow document. Avoid “execution status” for this read. |
| **Engine progress** | `GET /api/workflow-executions/:id/progress` returns an `ExecutionProgressSnapshot`. |
| **CLI progress** | `GET /executions/:id/progress` under the CLI REST prefix returns `runsByNodeId`, which groups progress entries by node ID. |
| **Run data** | The v1 representation of step outputs by node name (`IRunData`). Avoid “run data” for progress, which has no outputs. |
| **Node run** | A v1 entry for one node iteration. The adapter can insert an empty entry for a missing iteration. |

## Events and responses

| Term | Definition |
| --- | --- |
| **Lifecycle event** | A notification from the data plane to the host, such as `step:failed`. Delivery is at most once. Read the data plane to confirm state. |
| **Execution response** | A reply to a waiting caller, such as webhook output or a stream chunk. An event reports a change. A response answers a caller. |
| **Response expectation** | What the caller expects: `none`, `runEnd`, `stepResponse` or `stream`. |

## Recovery

| Term | Definition |
| --- | --- |
| **Reconciliation** | How the engine detects and repairs stuck records after a failure. |
| **Stale** | A record is stale when it stays in one state past its threshold. It may need reconciliation. |
| **Finding** | A stuck record that a **detector** identifies. A **repair** corrects one kind of finding. |

## Tokens

| Term | Definition |
| --- | --- |
| **Identity token** | A short-lived token that identifies the caller on each control plane request to the data plane. |
| **Action token** | A short-lived token that authorizes one scope of control plane work for the data plane, such as reading a credential. |
| **Resume token** | A token in a resume URL that authorizes a request for one execution or step. Step status determines validity, not time. |
