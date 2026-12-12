import { zodSchemaToJsonSchema } from '@n8n/ai-utilities/json-schema';
import {
	AgentJsonConfigBaseSchema,
	AgentModelSchema,
	ObservationWindowSharesSchema,
	EPISODIC_MEMORY_GUIDANCE_MAX_TOPICS,
	EPISODIC_MEMORY_GUIDANCE_TOPIC_MAX_LENGTH,
} from '@n8n/api-types';
import type { ZodObject, ZodRawShape } from 'zod';
import { z } from 'zod';

import { jsonSchemaToCompactText } from '../../json-config/schema-text-serializer';

const BuilderPromptMemoryWorkerModelSchema = z.object({
	model: AgentModelSchema,
	credential: z.string().trim().min(1),
});

const BuilderPromptGuidanceTopicsSchema = z
	.array(z.string().trim().min(1).max(EPISODIC_MEMORY_GUIDANCE_TOPIC_MAX_LENGTH))
	.max(EPISODIC_MEMORY_GUIDANCE_MAX_TOPICS);

const BuilderPromptMemoryConfigSchema = z.object({
	enabled: z.boolean(),
	storage: z.literal('n8n'),
	observationalMemory: z
		.object({
			enabled: z.boolean().optional(),
			windowShares: ObservationWindowSharesSchema.optional(),
			observerModel: BuilderPromptMemoryWorkerModelSchema.optional(),
			reflectorModel: BuilderPromptMemoryWorkerModelSchema.optional(),
			observerThresholdTokens: z.number().int().min(1).optional(),
			reflectorThresholdTokens: z.number().int().min(1).optional(),
			renderTokenBudget: z.number().int().min(1).optional(),
			observationLogTailLimit: z.number().int().min(1).optional(),
			lockTtlMs: z.number().int().min(0).optional(),
		})
		.optional(),
	episodicMemory: z
		.discriminatedUnion('enabled', [
			z.object({ enabled: z.literal(false) }),
			z.object({
				enabled: z.literal(true),
				credential: z.string().min(1),
				reflectorModel: BuilderPromptMemoryWorkerModelSchema.optional(),
				topK: z.number().int().min(1).max(100).optional(),
				maxEntriesPerRun: z.number().int().min(1).max(50).optional(),
				guidance: z
					.object({
						include: BuilderPromptGuidanceTopicsSchema.optional(),
						exclude: BuilderPromptGuidanceTopicsSchema.optional(),
					})
					.optional(),
			}),
		])
		.optional(),
});

const BuilderPromptAgentJsonConfigSchema = AgentJsonConfigBaseSchema.extend({
	memory: BuilderPromptMemoryConfigSchema.optional(),
});

export function getConfigRulesSection(): string {
	return `\
#### Agent Config Rules

- \`model\` must be "provider/model-name", or \`""\` while LLM setup is pending.
- A non-empty \`credential\` must be the id returned by \`agent_builder_resolve_llm\`.
- Sub-agent configuration lives at top level under \`subAgents\`. Load
  \`agent-builder-sub-agents\` before adding refs or changing
  \`subAgents.maxChildren\`.
- The server turns on \`config.promptCaching\` for every model that supports
  it. Do not write it unless the user asks. A user can turn it off, for example
  when a custom endpoint rejects the prompt cache fields. Then write
  \`config.promptCaching: { "enabled": false }\`. The server keeps the stored
  setting when a write omits it. Never turn it back on unless the user asks. To tune the cache duration for Anthropic models and routed
  Claude models (OpenRouter, Google Vertex, Microsoft Foundry), write the full
  object, for example
  \`config.promptCaching: { "enabled": true, "anthropic": { "ttl": "5m" } }\`
  (\`"5m"\` or \`"1h"\`, default \`"1h"\`).
- \`config.maxIterations\` caps the number of agent loop iterations per run. Do not set or change this unless the user explicitly asks.
- If a tool call requires approval, do not add a separate text confirmation for
  the same action to the agent instructions unless the user explicitly asks for
  a separate step. The approval request asks for the decision. The agent can
  still ask for missing inputs before it calls the tool.
- Fresh agents need real \`instructions\` before config is written. \`model\`
  may be \`""\` and \`credential\` omitted in a draft while LLM setup is
  pending; fill both from a \`agent_builder_resolve_llm\` result before publishing.`;
}

export function getSchemaReferenceSection(): string {
	const zodSchema: ZodObject<ZodRawShape> = BuilderPromptAgentJsonConfigSchema;
	const jsonSchemaText = jsonSchemaToCompactText(zodSchemaToJsonSchema(zodSchema));
	return `\
#### Config Schema Reference

\`\`\`text
${jsonSchemaText}
\`\`\``;
}
