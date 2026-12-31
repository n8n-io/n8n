# Gold case replay: simulated user

This folder replays a gold case over several turns. A simulated user plays the user. The agent runs on
the preview path, so its reads go through the guard and its writes go to the gym. The result has the
stop reason, the turns and the session that the goal check reads (TRUST-1433).

```mermaid
flowchart TD
    G["Gold case<br/>goal + original user messages"] --> R["GoldCaseConversationRunner.run"]
    R --> H["beforeFirstTurn(sessionId)<br/>ModelComparisonRunner records or replays reads here"]
    H --> L["runSimulatedConversation"]
    L -->|"turn 1: the first original message, as it was"| E["Preview turn executor<br/>executeDraftRun (every turn)<br/>previewChat: true"]
    E -->|reply| L
    L -->|"next message"| U["Simulated user<br/>createAgentUserProxy<br/>goal + transcript + guidance"]
    U -->|"message or done"| L
    L --> S["Stop reason + turns"]
    S --> T["Read the thread: AgentSessionDetail<br/>for SessionGoalChecker"]
```

## What was reused

| Part | Where it comes from |
| --- | --- |
| The simulated user (`createAgentUserProxy`) and its prompts | The Agent evals of `@n8n/instance-ai`. They moved from `evaluations/` into `src/simulated-user/`, because `evaluations/` is not built or shipped. The old files re-export them, so the eval harness is unchanged. |
| The model call of the simulated user (`createEvalAgent`) | `@n8n/instance-ai`. It already accepted a `resolvedModel` for in-product use. |
| The run of one turn | `AgentTestRunService.executeDraftRun` for every turn, with `previewChat: true`, the same path as the preview chat. |
| The choice of the model | `CheckerModelResolver` and `AgentOwnModelResolver` of the session goal check. |
| The session for the goal check | `AgentExecutionService.getThreadDetail` and `toAgentSessionDetail`. |

## What is new

- `AgentUserProxyConfig.resolvedModel`: the simulated user runs with the credential of the user and not
  with an environment key.
- `AgentUserContext.guidance`: the messages that the real user sent in the original conversation. The
  prompt gets a section only when guidance is set, so the Agent evals build the same prompt as before.
- `conversation.ts`: the loop and its stop reasons.
- `preview-turn-executor.ts`: one turn on the preview path. The executions of a replay have the source `chat`. The orchestrator checks the thread gate of the preview chat on every turn, and the gate accepts only the sources in `PREVIEW_THREAD_SOURCES`. A replay session therefore shows in the preview chat list of its user. The integration test `test/integration/agents/gold-case-replay.test.ts` runs two turns on the real orchestrator and pins this.
- `simulated-user.ts`: builds the simulated user with the model of the resolver.
- `gold-case-conversation.service.ts`: ties them together and reads the session.
- `options.modelOverride` of the runner (TRUST-1435): every turn of the agent runs on this model and credential
  instead of the saved ones. The simulated user keeps the saved model, so it is the same for every candidate.
  The override reaches the draft run (`ExecuteDraftRunInput.modelOverride`) and the runtime cache key.

## Stop reasons and limits

| Stop reason | When |
| --- | --- |
| `goal_reached` | The simulated user says it is done. |
| `turn_limit` | The conversation ran `maxTurns` turns. Default 8. |
| `stuck` | The agent gave the same reply `maxRepeats` times in a row (default 2, ignoring case and spacing, an empty reply counts), or the simulated user repeated its last message. |
| `agent_error` | The agent hit its iteration limit, or its model hit its output limit. It counts against the model. |
| `setup_error` | The turn could not be measured: the provider failed, the agent is not runnable, the session was not found, or the cause is not known. |
| `needs_approval` | The agent run waits for a tool approval. A replay has no human. |
| `user_error` | The simulated user could not be built, or its model call failed. |

Pass limits as `options.limits` of `GoldCaseConversationRunner.run`.

## How a replay starts with recorded reads

The runner makes the session id first and calls `options.beforeFirstTurn(sessionId)` before the first
call of the agent. The guard makes the tenant of a chat on the first call, and its run id is
`${agentId}-${sessionId}` (`mcp-guard/mcp-guard-fetch.ts`, `agent-turn-execution.service.ts`).
`ModelComparisonRunner` uses the hook (see `../model-comparison/README.md`): the first baseline run of a
case calls `ReplayStore.startRecording(runId)`, and every other run calls
`ReplayStore.startReplay(runId, recording)` (TRUST-1432).

## Open points

- The simulated user and the goal check use the model of the agent. If that is the model under test, the
  user and the grader share it. A later `CheckerModelResolver` changes this in one place.
- No tool approval is given. A run that needs one stops with `needs_approval`. The comparison keeps it as a
  completed run with that stop reason, and the goal check grades what the session holds.
- The simulated user reports no usage, so its cost is not in the report.
- The stuck check is simple on purpose. A smarter check can replace `agentIsStuck`.
