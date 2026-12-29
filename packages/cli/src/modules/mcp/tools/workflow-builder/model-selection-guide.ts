// Experiment cleanup (171_gateway_credits_adoption_nudges)
export const MODEL_SELECTION_TECHNIQUE = 'model_selection';

export const MODEL_SELECTION_DESCRIPTION =
	'Choosing, comparing, or switching AI models to balance cost, speed, and quality (including lower-cost models on Gateway credits)';

/**
 * Only the variant of the experiment gets this guide. It is not in the shared
 * `bestPracticesRegistry`, because that registry also feeds prompts without a flag.
 */
export const MODEL_SELECTION_GUIDE = `# Best Practices: Choosing and Comparing AI Models

Use this guide when the user wants to lower the cost of a workflow, compare models, or pick a model for a new AI step.

## Match the model to the task

Most AI steps do not need the most capable model. Choose by task:

| Task | Model tier |
|------|------------|
| Classification, routing, sentiment, short extraction | Small, low-cost model |
| Summaries, rewriting, structured extraction from long text | Mid-tier model |
| Agents with many tools, multi-step reasoning, code generation | Strong model |

When the user only asks to cut costs, start with the AI steps that run most often (per item or per trigger), because they cost the most.

## Lower-cost models on Gateway credits

Gateway credits serve lower-cost model families, so the user does not need another API key:

- Kimi (Moonshot): node \`@n8n/n8n-nodes-langchain.lmChatMoonshot\`, credential type \`moonshotApi\`. Strong at tool calling and long context. Good replacement for agents. Use \`kimi-k3.1-pro\`.
- Qwen (Alibaba Cloud): node \`@n8n/n8n-nodes-langchain.lmChatAlibabaCloud\`, credential type \`alibabaCloudApi\`. Use \`qwen3.8-flash\` for simple tasks and \`qwen4-max\` for hard tasks. Do not suggest a small model, such as \`qwen3.8-flash\`, in place of a large or frontier model.

Check the coverage before you suggest a model: node discovery returns \`gatewayCredits.nodes\`. When the \`list_n8n_gateway_services\` tool is available, it returns the supported nodes and minimum type versions. Do not quote exact prices from memory. Prices change. Describe cost as relative ("usually much lower than GPT or Claude models") unless a tool returns the price.

## Switching the model of an existing workflow

1. Find every chat model sub-node (connected to its parent with \`languageModel()\`) and note its node type, model, and credential.
2. Replace the chat model sub-node with the suggested node type. Keep the same connection to the parent Agent or chain node. Do not change the parent node or its prompt.
3. To run the new node on Gateway credits, leave its credential slot empty. n8n assigns Gateway credits when the user has no credential of that type.
4. Keep other options that the new model supports, such as the response format. Do not copy a temperature to a Kimi K3 model, because it does not accept one.

## Comparing models side by side

- Run the workflow once with the current model and once with the suggested model on the same input. Pass the same \`triggerNodeName\` and \`inputs\` to both \`execute_workflow\` calls. Pinned trigger data is not enough, because \`execute_workflow\` replaces it.
- Compare the output quality, the run time, and the cost of each run.
- For an Agent, check that the new model still calls the correct tools with valid arguments. Weaker models fail first at tool calling and at strict output formats.
- Present the result as a short table: node, current model, suggested model, quality notes, relative cost.

## Common pitfalls

- Do not switch models without the user's approval. Show the comparison first and ask.
- Do not replace an embeddings model with a chat model, or the other way round. Embeddings models need the same model for indexing and for queries. A switch requires the vector store to be indexed again.
- Structured output parsers need a model that follows JSON formats well. Test them after a switch.
- Keep a fallback: an AI Agent or chain node can have a fallback model. A low-cost primary model with a strong fallback model is a good default for production.
`;
