---
name: model-comparison
description: >-
  Compares the AI models in a workflow and suggests lower-cost models, such as
  Kimi or Qwen on Gateway credits, with the cost, speed, and quality trade-offs.
  Use when the user asks to compare models, lower the AI cost of a workflow,
  pick a cheaper or faster model, or try another model, and when the thread
  opens with the "Compare the AI models in this workflow" message.
recommended_tool_groups:
  - workflows
  - nodes
---

# Model comparison

Help the user find a lower-cost model that still does the job. Many users run
every AI step on their own OpenAI, Anthropic, or Google key with a top-tier
model, although most steps need much less.

## Procedure

1. Read the workflow. Find every chat model sub-node (the language model of an
   Agent, chain, or other AI node). For each one, note the
   node name, node type, model, and whether the credential is the user's own
   credential or Gateway credits.
2. Decide what each AI step does from its parent node and prompt:
   classification or routing, extraction, summarizing or rewriting, or an
   Agent that calls tools and reasons in many steps.
3. Choose one or two lower-cost models for each step:
   - Kimi (node `@n8n/n8n-nodes-langchain.lmChatMoonshot`, credential type
     `moonshotApi`): good at tool calling and long context. The best
     replacement for an Agent. Use `kimi-k3.1-pro`.
   - Qwen (node `@n8n/n8n-nodes-langchain.lmChatAlibabaCloud`, credential type
     `alibabaCloudApi`): `qwen3.8-flash` for simple steps, `qwen4-max` for
     hard steps.
   Suggest a model only when it is at the same quality tier as the current
   model or higher. Do not suggest a small model, such as `qwen3.8-flash`, in
   place of a large or frontier model.
   Get the current prices of both models with `search_models`. The provider of
   Kimi is `moonshotai`, and the provider of Qwen is `alibaba`. Do not use
   prices from memory. Compare a blended price:
   (3 x input price + output price) / 4. When both prices are available, suggest
   a model only when it costs at least 20% less than the current model. The
   search leaves out deprecated models, such as `gpt-4.1`. When a price is
   missing, choose by quality tier. The prices are list prices, so tell the
   user that the price on Gateway credits can be a little different.
   Prefer models that Gateway credits cover, because the user needs no new API
   key. Check the coverage with the node search results (`aiGateway`)
   before you suggest a model. Then run `get_node_parameter_options` through
   `call_tool` on the suggested node with its credential, and make sure that
   the model is in the list. Do not suggest a model that is not in the list.
   When Gateway credits are not available on the instance, suggest the same
   models with the user's own credential.
4. When all lookups are done, write the final reply. Always include one short
   table, also for one node or one suggestion, with one row for each
   suggestion. The chat is narrow, so use only these five columns, with a few
   words in each cell: Node, Suggested model, Cost, Speed, Quality. In Cost,
   give the price difference from step 3, such as "about 40% less". When no
   price is available, describe the cost as relative ("usually much lower").
   Name the current model above the table, and say why the suggestion fits in
   one sentence below it.
5. End the same reply with a plain question: which suggestions to apply. Then
   end the turn. Do not use `ask_user` here: the user does not see text that
   you write before a tool call, so the table would be lost. Do not change the
   workflow before the user answers.
6. To apply a suggestion, replace the chat model sub-node with the new node
   type and keep its connection to the parent node. To run it on Gateway
   credits, set the credential slot to
   `{ "id": "__AI_GATEWAY_MANAGED__", "name": "Gateway credits" }`.
   Keep the parent node and its prompt as they are. Keep the options that the
   new model supports, such as the response format. Do not copy a temperature
   to a Kimi K3 model, because it does not accept one.
7. Offer to run the workflow once with the new model on the same input, so the
   user can compare the output with the earlier run.

## Rules

- Never replace an embeddings model as part of a chat model comparison. A new
  embeddings model needs the vector store to be indexed again.
- An Agent with many tools or a structured output parser needs a model that
  follows tool and JSON formats well. Suggest Kimi or `qwen4-max` there, not the
  smallest model.
- When a step already runs on a low-cost model, say so and do not suggest a
  change for it.
- Keep the answer short: the table, one sentence of advice, and the question.
