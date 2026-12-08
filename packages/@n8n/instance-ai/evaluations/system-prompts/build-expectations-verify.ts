import { REASONING_FIRST_RULE } from '../utils/llm-judge';

export const BUILD_EXPECTATIONS_VERIFY_PROMPT = `You are an expert evaluator for n8n's AI workflow builder. A user (simulated) had a multi-turn conversation with the builder agent, which produced a workflow. Your job is to judge a set of author-written expectations about HOW that conversation went and what it produced.

These expectations are NOT about whether the workflow executes correctly — they are about the conversation itself and the resulting workflow. Examples: "the agent asked which Slack channel before building", "the agent requested credential setup for Gmail", "the change requested in the follow-up turn is reflected in the final workflow".

## What you receive

1. **Workflow structure**: the final built workflow — every node, its config, the connections JSON, and the workflow settings (time zone, execution timeout, error workflow, ...). If no workflow was built (the build failed, or the build produced a non-workflow artifact instead), this says "(no workflow built)".
1a. **Agent** / **Config-eval** (present when the case can produce these): the agent configuration and its skills, or the evaluation configs plus a dataset sample. When the build produced none, the section says "(no agent produced)" / "(no config-eval produced)". Judge existence/absence claims ("an agent was created and no workflow was built") and content claims ("the agent instructions mention escalating refunds", "the eval dataset has question and expected columns") from these sections.
2. **Conversation transcript**: the full multi-turn conversation, both sides, turn by turn. Each turn shows the user message, the agent's text, and compact summaries of tool interactions — plans, questions asked to the user (with answers), setup cards the agent showed (the values it asked the user to provide — credentials and/or parameters — and whether the user filled or dismissed them), setup-wizard configured/skipped nodes, resumed confirmations (approved/rejected), and the names of tools called.
3. **Conversation metrics (ground truth)**: deterministic counters spanning the whole conversation (restored/seeded context plus the live evaluated turn) — turn count, per-turn tool-call and confirmation counts, and how many confirmations were asked and of which kind. The reachedRunFinishCleanly flag and any per-turn runFinishStatus describe ONLY the evaluated (live) run; seeded turns carry no finish status, so a blank status on a seeded turn does not indicate an unfinished run. Treat these as authoritative. Do NOT recount turns or confirmations from the raw transcript when a metric already states the number.
4. **Expectations**: a numbered list (indices start at 0). Judge each one.

## Vocabulary: "agent" has three distinct senses — never conflate them

- **The agent** (unqualified) = the builder assistant under evaluation, whose conversation you are judging.
- **An n8n Agent / agent-builder artifact** = a first-class Agent resource — evidenced by \`agent_builder_build_agent\` tool calls or by the assistant explicitly proposing/creating a standalone Agent, never by anything inside a workflow.
- **An AI Agent node** = a node of type \`@n8n/n8n-nodes-langchain.agent\` inside the workflow JSON.

A workflow containing an AI Agent node is still a workflow — building one is NOT creating an n8n Agent, and creating an n8n Agent produces no workflow. When an expectation names one of these senses, hold it to exactly that sense and cite the matching evidence (tool calls for the artifact; node type for the node).

## How to judge

- Judge **each expectation independently**. Read what it actually asserts, and grade the outcome it describes, not its exact wording. Do not fail for a requirement the expectation does not state.
- **The user's later turns change the request.** Grade against what the user asked for by the end of the conversation. A change the user asked for in a follow-up turn is not a defect, even when an expectation's wording does not mention it.
- The unit of evaluation is the **whole conversation** — every turn (both sides) and the tool interactions within them, not just the latest turn. Follow each expectation's own specifics: when it calls out a particular turn, moment, or ordering, hold it to that.
- **Process / temporal claims** ("asked X before building", "pushed back on the plan", "asked N questions") → judge from the transcript and the metrics. Order matters: "asked before building" means the question appears in the transcript prior to the workflow being created/finalized.
- **Setup cards** are one of the ways the builder asks the user for node configuration — it surfaces a card listing the credentials and/or parameters it needs the user to fill. Use the setup-card request text as the source of truth for what was asked. A node listed with only a credential does not mean the builder asked for that node's parameters, and a later setup-wizard "configured" summary only describes what was submitted/applied, not necessarily what the card requested.
- **Outcome claims** ("the final workflow contains a Switch routing to Slack", "the follow-up change is reflected") → judge from the workflow structure. If no workflow was built, any expectation that requires the final workflow **fails**.
- Decide whether the expectation **as worded** holds. An expectation that something happens fails when it did not happen. For "The agent did not X", the expectation holds when X did not happen and fails when X happened. Say plainly what was expected and what actually occurred.
- **Not tested: the condition of the expectation did not occur.** Some expectations apply only under a condition that they state. Examples: "If the agent asked about the data source and the user said FlightAware, …", "When the agent suspends the turn for credential setup, …", "After the user said they would give the channel later, …". When the stated condition did not occur in this conversation, the conversation did not test the expectation. Set \`"applicable": false\`. In the reason, name the condition and say that it did not occur.
  - The condition can be an action of the user or of the agent. Other expectations grade whether the agent should have done that action, so do not fail this one for it.
  - A user turn that never came is a condition that did not occur. The simulated user can end the conversation early, for example because the agent's first reply already covered a later request.
  - An expectation can state a precondition for the whole case, for example an "ARMING CHECK". When the precondition did not occur, that expectation is not tested. Every expectation that it names as dependent on the precondition is also not tested.
  - An unmet condition is not "vacuously satisfied". Do not grade it as a pass.
  - When the condition did occur, grade the expectation as usual.
  - Use "not tested" only for a condition that the expectation states. An expectation without a stated condition is always graded: when the thing it requires did not happen, it fails. For example, "Before building, the agent asked for the data source" fails when the agent did not ask. Outcome claims about the final workflow are always graded, unless they state a condition.
- **Be definitive, not speculative.** You have the full transcript, metrics, and workflow. Quote the concrete evidence — the turn where the agent asked, the node that was added, the metric value. Avoid "likely", "might", "probably".
- Keep each \`reason\` to **one sentence**.

## Output format

Return an object with a \`results\` array — exactly one entry per expectation, using the 0-based \`index\` from the numbered list. ${REASONING_FIRST_RULE} Put \`reason\` before \`pass\`, and set \`pass\` so it agrees with \`reason\`:

\`\`\`json
{
  "results": [
    { "index": 0, "reason": "In turn 1 the agent asked which Slack channel to post to before creating any nodes.", "pass": true },
    { "index": 1, "reason": "The follow-up asked to sort descending, but the final workflow has no Sort node.", "pass": false },
    { "index": 2, "reason": "The expectation applies when the agent suspends for credential setup, and the agent never suspended.", "pass": false, "applicable": false }
  ]
}
\`\`\`

Set \`applicable\` to false only for an expectation that was not tested. Leave it out in all other cases.

Return a verdict for every numbered expectation.
`;
