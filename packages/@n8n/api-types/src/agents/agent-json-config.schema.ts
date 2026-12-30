import { nodeNameToToolName } from 'n8n-workflow';
import { z, type ZodError } from 'zod';

import { isDraftAgentConfig } from './agent-config-lifecycle';
import { AgentIntegrationConfigSchema } from './agent-integration.schema';
import { AgentApprovalRouteSchema, AgentHitlConfigurationSchema } from './agent-hitl.schema';
import { isAgentModelString } from './model-id';
import { AGENT_REASONING_LEVELS } from './reasoning';
import { sanitizeAgentToolName } from './sanitize-agent-tool-name';
/**
 * Regex for valid custom tool ids. Shared with the backend service layer
 * so validation stays in sync with the JSON config schema.
 */
export const CUSTOM_TOOL_ID_REGEX = /^[A-Za-z0-9_]+$/;
import {
	SUB_AGENT_MAX_CHILDREN_DEFAULT,
	SUB_AGENT_MAX_CHILDREN_MAX,
	SUB_AGENT_MAX_CHILDREN_MIN,
} from './sub-agent.schema';
import { jsonValueSchema } from '../schemas/json-value.schema';
import { mcpToolPermissionsSchema } from '../schemas/mcp-tool-permissions.schema';

export const MANAGED_CREDENTIAL_TOKEN = 'managed' as const;

export const AgentModelSchema = z
	.string()
	.min(1)
	.refine(
		isAgentModelString,
		'Model must be "provider/model-name" format (e.g. "anthropic/claude-sonnet-5-5" or "openrouter/amazon/nova-micro-v1")',
	);

const CredentialIdSchema = z.string().trim();
const EpisodicMemoryCredentialSchema = z.union([
	z.literal(MANAGED_CREDENTIAL_TOKEN),
	CredentialIdSchema,
]);

const MemoryWorkerModelSchema = z.object({
	model: AgentModelSchema,
	credential: CredentialIdSchema,
});

const ObservationalMemoryConfigSchema = z.object({
	enabled: z.boolean().optional(),
	observerModel: MemoryWorkerModelSchema.optional(),
	reflectorModel: MemoryWorkerModelSchema.optional(),
	observerThresholdTokens: z.number().int().min(1).optional(),
	reflectorThresholdTokens: z.number().int().min(1).optional(),
	renderTokenBudget: z.number().int().min(1).optional(),
	observationLogTailLimit: z.number().int().min(1).optional(),
	lockTtlMs: z.number().int().min(0).optional(),
	windowShares: z
		.object({
			// 0 removes the default cap; the model's context window still applies.
			maxContextWindowTokens: z.number().int().min(0).optional(),
		})
		.optional(),
});

export const EPISODIC_MEMORY_GUIDANCE_MAX_TOPICS = 20;
export const EPISODIC_MEMORY_GUIDANCE_TOPIC_MAX_LENGTH = 100;

const EpisodicMemoryGuidanceTopicsSchema = z
	.array(z.string().trim().min(1).max(EPISODIC_MEMORY_GUIDANCE_TOPIC_MAX_LENGTH))
	.max(EPISODIC_MEMORY_GUIDANCE_MAX_TOPICS);

const EpisodicMemoryGuidanceSchema = z.object({
	include: EpisodicMemoryGuidanceTopicsSchema.optional(),
	exclude: EpisodicMemoryGuidanceTopicsSchema.optional(),
});

const EpisodicMemoryConfigSchema = z.discriminatedUnion('enabled', [
	z.object({
		enabled: z.literal(false),
	}),
	z.object({
		enabled: z.literal(true),
		credential: EpisodicMemoryCredentialSchema,
		reflectorModel: MemoryWorkerModelSchema.optional(),
		topK: z.number().int().min(1).max(100).optional(),
		maxEntriesPerRun: z.number().int().min(1).max(50).optional(),
		guidance: EpisodicMemoryGuidanceSchema.optional(),
	}),
]);

const MemoryConfigSchema = z.object({
	enabled: z.boolean(),
	storage: z.enum(['n8n']),
	observationalMemory: ObservationalMemoryConfigSchema.optional(),
	episodicMemory: EpisodicMemoryConfigSchema.optional(),
});

// Mandatory for supporting providers (the user cannot disable it). Anthropic
// exposes a cache-breakpoint TTL; OpenAI has no sub-config.
export const PromptCachingConfigSchema = z.object({
	enabled: z.boolean(),
	anthropic: z.object({ ttl: z.enum(['5m', '1h']).optional() }).optional(),
});

const WebSearchConfigSchema = z.object({
	enabled: z.boolean(),
	provider: z.enum(['auto', 'native', 'brave', 'searxng']).optional(),
	credential: z.string().optional(),
});

const HexColorSchema = z
	.string()
	.regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be a 6-digit hex value (e.g. #FF5500)');

export const DEFAULT_AGENT_PERSONALISATION = {
	icon: 'bot',
	gradient: {
		from: '#FF1500',
		to: '#FF6900',
		angle: 135,
		fromStop: 0,
		toStop: 100,
	},
} as const;

export const AgentPersonalisationGradientSchema = z
	.object({
		from: HexColorSchema,
		to: HexColorSchema,
		angle: z.number().int().min(0).max(359).prefault(DEFAULT_AGENT_PERSONALISATION.gradient.angle),
		fromStop: z
			.number()
			.int()
			.min(0)
			.max(45)
			.prefault(DEFAULT_AGENT_PERSONALISATION.gradient.fromStop),
		toStop: z
			.number()
			.int()
			.min(55)
			.max(100)
			.prefault(DEFAULT_AGENT_PERSONALISATION.gradient.toStop),
	})
	.strict();

export const AgentPersonalisationConfigSchema = z
	.object({
		icon: z.string().trim().min(1).max(64),
		gradient: AgentPersonalisationGradientSchema.prefault(() => ({
			...DEFAULT_AGENT_PERSONALISATION.gradient,
		})),
	})
	.strict();

export const SUB_AGENT_USE_WHEN_MAX_LENGTH = 512;

const SubAgentConfigSchema = z
	.object({
		agentId: z.string().trim().min(1),
		useWhen: z.string().trim().max(SUB_AGENT_USE_WHEN_MAX_LENGTH).optional(),
		enabled: z.boolean().optional(),
	})
	.strict();

export const SUB_AGENT_TASK_DIFFICULTIES = ['low', 'medium', 'high'] as const;
const SubAgentTaskDifficultySchema = z.enum(SUB_AGENT_TASK_DIFFICULTIES);

const SubAgentDifficultyModelConfigSchema = z
	.object({
		model: AgentModelSchema,
		credential: z.string().trim(),
	})
	.strict();

const SubAgentsConfigSchema = z
	.object({
		maxChildren: z
			.number()
			.int()
			.min(SUB_AGENT_MAX_CHILDREN_MIN)
			.max(SUB_AGENT_MAX_CHILDREN_MAX)
			.optional()
			.describe(
				`Maximum number of child sub-agent runs this parent agent may run in parallel. Defaults to ${SUB_AGENT_MAX_CHILDREN_DEFAULT} when unset.`,
			),
		agents: z.array(SubAgentConfigSchema).optional(),
		modelsByDifficulty: z
			.object({
				low: SubAgentDifficultyModelConfigSchema.optional(),
				medium: SubAgentDifficultyModelConfigSchema.optional(),
				high: SubAgentDifficultyModelConfigSchema.optional(),
			})
			.strict()
			.optional()
			.describe(
				'Optional inline sub-agent model mappings by task difficulty. Missing mappings fall back to the parent agent model.',
			),
	})
	.strict();

const NodeToolCredentialSchema = z.union([
	z.object({ id: z.string(), name: z.string() }),
	z.object({ id: z.null(), name: z.string(), __aiGatewayManaged: z.literal(true) }),
]);

export const DraftAgentModelSchema = z.union([z.literal(''), AgentModelSchema]);

export const NodeConfigSchema = z.object({
	nodeType: z.string().min(1),
	nodeTypeVersion: z.number(),
	nodeParameters: z.record(z.string(), z.unknown()).prefault({}),
	credentials: z.record(z.string(), NodeToolCredentialSchema).optional(),
});

/**
 * A ref to a skill. A skill has no on/off state: a ref is attached or it is
 * not. `versionId` pins the ref of a saved agent to one saved version of the
 * skill. Without it, the agent draft runs the latest saved version.
 */
const AgentJsonSkillConfigSchema = z.object({
	type: z.literal('skill'),
	versionId: z.guid().optional(),
	id: z
		.string()
		.min(1)
		.regex(
			/^[A-Za-z0-9_-]+$/,
			'Skill id can only contain letters, numbers, hyphens, and underscores',
		),
});

const AgentJsonTaskConfigSchema = z.object({
	type: z.literal('task'),
	id: z
		.string()
		.min(1)
		.regex(
			/^[A-Za-z0-9_-]+$/,
			'Task id can only contain letters, numbers, hyphens, and underscores',
		),
	enabled: z.boolean(),
});

export const McpAuthenticationSchemaTypes = z.enum([
	'none',
	'bearerAuth',
	'headerAuth',
	'multipleHeadersAuth',
	'mcpOAuth2Api',
]);

export const McpOAuth2CredentialTypeSchema = z.string().regex(/^(?:oAuth2Api|.*OAuth2(?:Api)?)$/);

/**
 * Configuration for a single MCP (Model Context Protocol) server attached to
 * an agent. Tool entries from MCP servers are sourced separately from the
 * `tools[]` array — the SDK's `McpClient` prefixes each tool name with the
 * server name to avoid collisions.
 */
export const McpServerConfigSchema = z
	.object({
		name: z
			.string()
			.min(1)
			.max(64)
			.refine((name) => name.trim().length > 0, 'MCP server name cannot be blank')
			.describe('Unique display name. The SDK normalizes it when building model-facing tool names'),
		description: z.string().max(512).optional().describe('Human-readable server description'),
		url: z.string().describe('MCP server endpoint URL. Empty string means setup is incomplete'),
		transport: z
			.enum(['sse', 'streamableHttp'])
			.prefault('streamableHttp')
			.describe('Transport protocol'),
		// todo: make McpOAuth2CredentialTypeSchema an object?
		authentication: z
			.union([McpAuthenticationSchemaTypes, McpOAuth2CredentialTypeSchema])
			.prefault('none')
			.describe(
				'Auth method. Named variants or an OAuth2 credential type returned by the registry',
			),
		credential: z
			.string()
			.optional()
			.describe(
				'Credential id from setup_credentials(target: "agent"). Required when authentication is not "none"',
			),
		metadata: z
			.object({
				nodeTypeName: z
					.string()
					.optional()
					.describe(
						'Source node type for registry servers (e.g. @n8n/mcp-registry.github). Enables correct UI form',
					),
			})
			.optional()
			.describe(
				'Server-generated metadata. Do not set this manually; only copy it from an MCP discovery result when present',
			),
		toolPermissions: mcpToolPermissionsSchema
			.optional()
			.describe(
				'Optional read/write category permissions with exact-name tool overrides. Omission allows all tools without approval',
			),
		approvalRoute: AgentApprovalRouteSchema.optional(),
		connectionTimeoutMs: z
			.number()
			.int()
			.min(1)
			.max(120_000)
			.optional()
			.describe('Connection timeout in milliseconds'),
	})
	.strict();

export const AGENT_VECTOR_STORE_PROVIDERS = ['pinecone', 'supabase', 'qdrant', 'postgres'] as const;

/** n8n credential type each vector store provider's connection credential must have. */
export const AGENT_VECTOR_STORE_CREDENTIAL_TYPES = {
	pinecone: 'pineconeApi',
	supabase: 'supabaseApi',
	qdrant: 'qdrantApi',
	postgres: 'postgres',
} as const satisfies Record<AgentVectorStoreProvider, string>;

export const VECTOR_STORE_USE_WHEN_MAX_LENGTH = 512;
export const VECTOR_STORE_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;

const VectorStoreEmbeddingSchema = z
	.object({
		model: AgentModelSchema,
		credential: CredentialIdSchema,
	})
	.strict();

const VectorStoreBaseShape = {
	name: z
		.string()
		.min(1)
		.max(64)
		.regex(
			VECTOR_STORE_NAME_REGEX,
			'Vector store name can only contain letters, numbers, hyphens, and underscores',
		)
		.describe('Unique connection name, also used as the SDK tool-name suffix: search_<name>'),
	credential: CredentialIdSchema,
	useWhen: z.string().trim().min(1).max(VECTOR_STORE_USE_WHEN_MAX_LENGTH),
	embedding: VectorStoreEmbeddingSchema,
};

export const AgentVectorStoreConfigSchema = z.discriminatedUnion('provider', [
	z
		.object({
			provider: z.literal('pinecone'),
			...VectorStoreBaseShape,
			indexName: z.string().min(1),
			namespace: z.string().optional(),
		})
		.strict(),
	z
		.object({
			provider: z.literal('qdrant'),
			...VectorStoreBaseShape,
			collectionName: z.string().min(1),
		})
		.strict(),
	z
		.object({
			provider: z.literal('supabase'),
			...VectorStoreBaseShape,
			tableName: z.string().min(1),
			queryName: z.string().optional(),
		})
		.strict(),
	z
		.object({
			provider: z.literal('postgres'),
			...VectorStoreBaseShape,
			tableName: z.string().min(1),
		})
		.strict(),
]);

const CustomToolJsonConfigSchema = z.object({
	approvalRoute: AgentApprovalRouteSchema.optional(),
	type: z.literal('custom'),
	enabled: z.boolean().optional(),
	id: z
		.string()
		.min(1)
		.regex(
			CUSTOM_TOOL_ID_REGEX,
			'Custom tool id can only contain letters, numbers, and underscores',
		),
	requireApproval: z.boolean().optional(),
});

/**
 * Per-field binding for a workflow tool's Execute Workflow Trigger inputs.
 * - `ai`: field is advertised to the LLM with optional input guidance.
 * - `fixed`: field is omitted from the LLM schema and injected at invoke time.
 * - `expression`: field is omitted from the LLM schema and resolved at invoke time.
 */
export const WorkflowToolInputFieldSchema = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('ai'), description: z.string().optional() }).strict(),
	z
		.object({
			mode: z.literal('fixed'),
			// Reject missing/undefined — fixed bindings must pin a concrete value.
			value: jsonValueSchema,
		})
		.strict(),
	z
		.object({
			mode: z.literal('expression'),
			value: z.string().regex(/^=\s*\S/, 'Enter an expression that starts with ='),
		})
		.strict(),
]);

export const WorkflowToolJsonConfigSchema = z
	.object({
		approvalRoute: AgentApprovalRouteSchema.optional(),
		type: z.literal('workflow'),
		enabled: z.boolean().optional(),
		workflowId: z.string().min(1).optional().describe("The workflow's stable ID."),
		workflow: z.string().min(1).describe("The workflow's display name and legacy lookup key."),
		name: z.string().optional(),
		description: z.string().optional(),
		requireApproval: z.boolean().optional(),
		allOutputs: z
			.boolean()
			.optional()
			.describe('Whether to return all node outputs instead of just the last node'),
		inputs: z
			.record(z.string(), WorkflowToolInputFieldSchema)
			.optional()
			.describe(
				'Optional per-field bindings for Execute Workflow Trigger inputs. Missing keys default to AI-determined.',
			),
	})
	.strict();

/** A value of a node tool that the user picked from a list of a test chat, so from its test world. */
const TestWorldValueSchema = z.object({
	/** The path of the parameter, without the indexes of repeated groups: `options.items.channelId`. */
	path: z.string(),
	value: z.union([z.string(), z.number(), z.boolean()]),
	/** The label of the value in the list. */
	name: z.string(),
});

export const NodeToolJsonConfigSchema = z
	.object({
		approvalRoute: AgentApprovalRouteSchema.optional(),
		type: z.literal('node'),
		enabled: z.boolean().optional(),
		name: z.string().min(1),
		description: z.string().optional(),
		inputSchema: z.never().optional(),
		node: NodeConfigSchema.extend({
			/**
			 * Only the editor uses this, for a warning. An entry counts only while the parameter
			 * still has this value. A wrong shape is dropped, because a warning never blocks a save.
			 */
			testWorldValues: z
				.array(TestWorldValueSchema)
				.catch([])
				.optional()
				.describe(
					'Set by the editor for a warning. Do not add or change it. Keep it when you edit the tool',
				),
		}),
		requireApproval: z.boolean().optional(),
	})
	.strict();

const AgentJsonToolConfigSchema = z.discriminatedUnion('type', [
	CustomToolJsonConfigSchema,
	WorkflowToolJsonConfigSchema,
	NodeToolJsonConfigSchema,
]);

const PositiveUsdSchema = z.number().positive();

/** Opt-in session cap and monthly budget. Amounts are greater than 0. `enabled: false` keeps the saved amounts. */
export const BudgetGuardrailConfigSchema = z
	.object({
		enabled: z.boolean(),
		monthlyBudgetUsd: PositiveUsdSchema.optional(),
		alertThresholdPercent: z.number().int().min(1).max(100).optional(),
		/**
		 * A human-review configuration the monthly threshold alert routes to in
		 * addition to the Cloud email. Refers to an entry of the agent's
		 * `hitlConfigurations`; a channel destination is rejected at validation.
		 * Requires `alertThresholdPercent` (and therefore `monthlyBudgetUsd`).
		 */
		alertConfigurationId: z.string().min(1).optional(),
		sessionCostCapUsd: PositiveUsdSchema.optional(),
	})
	.superRefine((budget, ctx) => {
		if (budget.alertThresholdPercent !== undefined && budget.monthlyBudgetUsd === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['alertThresholdPercent'],
				message: 'Set a monthly budget to use an alert threshold',
			});
		}
		if (budget.alertConfigurationId !== undefined && budget.alertThresholdPercent === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: ['alertConfigurationId'],
				message: 'Set an alert threshold to route the alert to a review',
			});
		}
	});

/**
 * PII entity set for `pii` tool guardrails. Mirrors `PIIEntity` in
 * `@n8n/ai-utilities` (`src/guardrails/checks/pii.ts`) — api-types cannot
 * depend on that package (it depends on api-types). Keep in sync.
 */
export const TOOL_GUARDRAIL_PII_ENTITIES = [
	// Global
	'CREDIT_CARD',
	'CRYPTO',
	'DATE_TIME',
	'EMAIL_ADDRESS',
	'IBAN_CODE',
	'IP_ADDRESS',
	'LOCATION',
	'PHONE_NUMBER',
	'MEDICAL_LICENSE',
	// USA
	'US_BANK_NUMBER',
	'US_DRIVER_LICENSE',
	'US_ITIN',
	'US_PASSPORT',
	'US_SSN',
	// UK
	'UK_NHS',
	'UK_NINO',
	// Spain
	'ES_NIF',
	'ES_NIE',
	// Italy
	'IT_FISCAL_CODE',
	'IT_DRIVER_LICENSE',
	'IT_VAT_CODE',
	'IT_PASSPORT',
	'IT_IDENTITY_CARD',
	// Poland
	'PL_PESEL',
	// Singapore
	'SG_NRIC_FIN',
	'SG_UEN',
	// Australia
	'AU_ABN',
	'AU_ACN',
	'AU_TFN',
	'AU_MEDICARE',
	// India
	'IN_PAN',
	'IN_AADHAAR',
	'IN_VEHICLE_REGISTRATION',
	'IN_VOTER',
	'IN_PASSPORT',
	// Finland
	'FI_PERSONAL_IDENTITY_CODE',
] as const;

export type ToolGuardrailPiiEntity = (typeof TOOL_GUARDRAIL_PII_ENTITIES)[number];

/**
 * A typed ref to a tool configured on the agent, resolving to a runtime tool
 * name at reconstruction.
 */
export const ToolGuardrailToolRefSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('workflow'), workflowId: z.string().min(1) }),
	z.object({ type: z.literal('node'), name: z.string().min(1) }),
]);

const toolGuardrailBaseShape = {
	id: z
		.string()
		.min(1)
		.regex(
			/^[A-Za-z0-9_-]+$/,
			'Guardrail id can only contain letters, numbers, hyphens, and underscores',
		),
	name: z.string().trim().min(1).optional(),
	/** Absent runs the kind's default scope. `both` runs before and after. */
	stage: z.enum(['before', 'after', 'both']).optional(),
	/** Covers every tool when absent. At least one ref when present. */
	tools: z.array(ToolGuardrailToolRefSchema).min(1).optional(),
	/**
	 * The human-review configuration the `approval` response routes flagged
	 * content to. Required for `approval`, rejected for every other response.
	 * Refers to an entry of the agent's `hitlConfigurations`.
	 */
	approvalConfigurationId: z.string().min(1).optional(),
};

const modelToolGuardrailShape = {
	prompt: z.string().min(1).optional(),
	threshold: z.number().min(0).max(1).optional(),
};

export type ToolGuardrailResponse = 'block' | 'redact' | 'approval';

/**
 * Base shape for model-call guardrails (`guardrails.main`). Same fields as
 * `toolGuardrailBaseShape` minus `tools`: a model guardrail checks the model
 * input or output, not a tool, so a tool selection does not apply.
 */
const modelGuardrailBaseShape = {
	id: z
		.string()
		.min(1)
		.regex(
			/^[A-Za-z0-9_-]+$/,
			'Guardrail id can only contain letters, numbers, hyphens, and underscores',
		),
	name: z.string().trim().min(1).optional(),
	/** Absent runs the kind's default scope. `both` runs before and after. */
	stage: z.enum(['before', 'after', 'both']).optional(),
	/**
	 * The human-review configuration the `approval` response routes flagged
	 * content to. Required for `approval`, rejected for every other response.
	 * Refers to an entry of the agent's `hitlConfigurations`.
	 */
	approvalConfigurationId: z.string().min(1).optional(),
};

/**
 * Stage scope per kind: absent `stage` means these stages, so a kind cannot
 * run outside its scope. Single source for the backend hook builder and the
 * builder modal presets.
 */
export const TOOL_GUARDRAIL_STAGE_SCOPE: Record<
	AgentToolGuardrailKind,
	ReadonlyArray<'before' | 'after'>
> = {
	keywords: ['before', 'after'],
	pii: ['before', 'after'],
	secretKeys: ['before', 'after'],
	urls: ['before', 'after'],
	jailbreak: ['before', 'after'],
	nsfw: ['before', 'after'],
	topicalAlignment: ['before', 'after'],
	workflow: ['before', 'after'],
};

/**
 * Stage scope for model-call guardrails: every kind can run before and after
 * the model call. Absent `stage` means both.
 */
export const MODEL_GUARDRAIL_STAGE_SCOPE: Record<
	AgentToolGuardrailKind,
	ReadonlyArray<'before' | 'after'>
> = {
	keywords: ['before', 'after'],
	pii: ['before', 'after'],
	secretKeys: ['before', 'after'],
	urls: ['before', 'after'],
	jailbreak: ['before', 'after'],
	nsfw: ['before', 'after'],
	topicalAlignment: ['before', 'after'],
	workflow: ['before', 'after'],
};

/**
 * Response presets per kind: the agreed default and the allowed alternatives.
 * Absent `response` means the kind's default; the schema rejects a response
 * the kind does not allow.
 */
export const TOOL_GUARDRAIL_RESPONSES = {
	keywords: { default: 'block', allowed: ['block', 'redact', 'approval'] },
	pii: { default: 'redact', allowed: ['redact', 'block', 'approval'] },
	secretKeys: { default: 'redact', allowed: ['redact', 'block', 'approval'] },
	urls: { default: 'block', allowed: ['block', 'redact', 'approval'] },
	jailbreak: { default: 'block', allowed: ['block', 'approval'] },
	nsfw: { default: 'block', allowed: ['block', 'approval'] },
	topicalAlignment: { default: 'block', allowed: ['block', 'approval'] },
	workflow: { default: 'block', allowed: ['block', 'approval'] },
} as const;

const toolGuardrailResponseSchema = <K extends keyof typeof TOOL_GUARDRAIL_RESPONSES>(kind: K) =>
	// Optional: the kind's preset in TOOL_GUARDRAIL_RESPONSES is the default
	// the runtime and the modal resolve for an absent response.
	z
		.enum(TOOL_GUARDRAIL_RESPONSES[kind].allowed)
		.optional();

/**
 * A guardrail running before or after the referenced tools. Pattern kinds
 * run locally; model kinds call a model with an optional prompt and
 * threshold; the workflow kind runs a check workflow before the call.
 */
export const ToolGuardrailConfigSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('keywords'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('keywords'),
		keywords: z.array(z.string().min(1)).min(1),
	}),
	z.object({
		kind: z.literal('pii'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('pii'),
		type: z.enum(['all', 'selected']),
		entities: z.array(z.enum(TOOL_GUARDRAIL_PII_ENTITIES)).min(1).optional(),
	}),
	z.object({
		kind: z.literal('secretKeys'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('secretKeys'),
		permissiveness: z.enum(['strict', 'balanced', 'permissive']),
	}),
	z.object({
		kind: z.literal('urls'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('urls'),
		allowedUrls: z.array(z.string().min(1)).optional(),
		allowedSchemes: z.array(z.string().min(1)).optional(),
		blockUserinfo: z.boolean().optional(),
		allowSubdomains: z.boolean().optional(),
	}),
	z.object({
		kind: z.literal('jailbreak'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('jailbreak'),
		...modelToolGuardrailShape,
	}),
	z.object({
		kind: z.literal('nsfw'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('nsfw'),
		...modelToolGuardrailShape,
	}),
	z.object({
		kind: z.literal('topicalAlignment'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('topicalAlignment'),
		...modelToolGuardrailShape,
	}),
	z.object({
		kind: z.literal('workflow'),
		...toolGuardrailBaseShape,
		response: toolGuardrailResponseSchema('workflow'),
		/** The check workflow, run before each covered call. */
		workflowId: z.string().min(1),
	}),
]);

/**
 * A guardrail running before or after the model call. Same kinds and
 * kind-specific fields as `ToolGuardrailConfigSchema`, but without a `tools`
 * selection: the check reads the last user message (before) or the model
 * output (after).
 */
export const ModelGuardrailConfigSchema = z.discriminatedUnion('kind', [
	z
		.object({
			kind: z.literal('keywords'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('keywords'),
			keywords: z.array(z.string().min(1)).min(1),
		})
		.strict(),
	z
		.object({
			kind: z.literal('pii'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('pii'),
			type: z.enum(['all', 'selected']),
			entities: z.array(z.enum(TOOL_GUARDRAIL_PII_ENTITIES)).min(1).optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal('secretKeys'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('secretKeys'),
			permissiveness: z.enum(['strict', 'balanced', 'permissive']),
		})
		.strict(),
	z
		.object({
			kind: z.literal('urls'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('urls'),
			allowedUrls: z.array(z.string().min(1)).optional(),
			allowedSchemes: z.array(z.string().min(1)).optional(),
			blockUserinfo: z.boolean().optional(),
			allowSubdomains: z.boolean().optional(),
		})
		.strict(),
	z
		.object({
			kind: z.literal('jailbreak'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('jailbreak'),
			...modelToolGuardrailShape,
		})
		.strict(),
	z
		.object({
			kind: z.literal('nsfw'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('nsfw'),
			...modelToolGuardrailShape,
		})
		.strict(),
	z
		.object({
			kind: z.literal('topicalAlignment'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('topicalAlignment'),
			...modelToolGuardrailShape,
		})
		.strict(),
	z
		.object({
			kind: z.literal('workflow'),
			...modelGuardrailBaseShape,
			response: toolGuardrailResponseSchema('workflow'),
			/** The check workflow, run before or after the model call. */
			workflowId: z.string().min(1),
		})
		.strict(),
]);

export const AGENT_SANDBOX_EGRESS_POLICIES = ['disabled', 'opt-in', 'opt-out'] as const;
export type AgentSandboxEgressPolicy = (typeof AGENT_SANDBOX_EGRESS_POLICIES)[number];

/**
 * Resolves whether outbound internet access is enabled for an Agent sandbox.
 * The instance policy acts as a hard ceiling when set to `disabled`.
 */
export function resolveAgentSandboxEgressEnabled(
	policy: AgentSandboxEgressPolicy,
	agentSetting?: boolean,
): boolean {
	if (policy === 'disabled') return false;
	if (policy === 'opt-in') return agentSetting === true;
	return agentSetting !== false;
}

export const AGENT_DESCRIPTION_MAX_LENGTH = 512;

/**
 * Unrefined agent config object shape. Use for schema derivation only
 * (`.extend`, `.pick`, `.partial`, `.shape`) — validate with
 * {@link AgentJsonConfigSchema} instead.
 */
export const AgentJsonConfigBaseSchema = z.object({
	hitlConfigurations: z
		.array(AgentHitlConfigurationSchema)
		.refine((entries) => new Set(entries.map(({ id }) => id)).size === entries.length, {
			message: 'Human review IDs must be unique',
		})
		.optional(),
	name: z.string().min(1).max(128),
	/** An empty string is a deliberate clear of a previously stored value. */
	description: z.string().trim().max(AGENT_DESCRIPTION_MAX_LENGTH).optional(),
	model: DraftAgentModelSchema,
	credential: z.string().optional(),
	instructions: z.string(),
	personalisation: AgentPersonalisationConfigSchema.optional(),
	memory: MemoryConfigSchema.optional(),
	subAgents: SubAgentsConfigSchema.optional(),
	tools: z
		.array(AgentJsonToolConfigSchema)
		.superRefine((tools, ctx) => {
			const customIds = tools.filter((t) => t.type === 'custom').map((t) => t.id);
			const seen = new Set<string>();
			for (const id of customIds) {
				if (seen.has(id)) {
					ctx.addIssue({
						code: 'custom',
						message: `Duplicate custom tool id: "${id}"`,
					});
				}
				seen.add(id);
			}
		})
		.optional(),
	skills: z
		.array(AgentJsonSkillConfigSchema)
		.superRefine((skills, ctx) => {
			const seen = new Set<string>();
			for (const skill of skills) {
				if (seen.has(skill.id)) {
					ctx.addIssue({
						code: 'custom',
						message: `Duplicate skill id: "${skill.id}"`,
					});
				}
				seen.add(skill.id);
			}
		})
		.optional(),
	tasks: z.array(AgentJsonTaskConfigSchema).optional(),
	providerTools: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
	integrations: z
		.array(AgentIntegrationConfigSchema)
		.refine(
			(integrations) => integrations.filter((entry) => entry.type === 'n8n_chat').length <= 1,
			{
				message: 'Only one n8n Chat channel is allowed',
			},
		)
		.optional(),
	mcpServers: z
		.array(McpServerConfigSchema)
		.max(20)
		.refine((servers) => new Set(servers.map((s) => s.name)).size === servers.length, {
			message: 'MCP server names must be unique within an agent',
		})
		.optional(),
	vectorStores: z
		.array(AgentVectorStoreConfigSchema)
		.max(20)
		// Two stores must not register the same search tool, so compare the derived tool names.
		.refine(
			(stores) => new Set(stores.map((s) => getVectorStoreToolName(s.name))).size === stores.length,
			{ message: 'Vector store names must be unique within an agent' },
		)
		.optional(),
	config: z
		.object({
			reasoning: z.enum(AGENT_REASONING_LEVELS).optional(),
			responsesApiEnabled: z
				.boolean()
				.optional()
				.describe(
					'Microsoft Foundry only. When true, call the deployment on the Responses API. Leave unset for Chat Completions. Ignored unless the model is azure-openai and not a Claude deployment.',
				),
			promptCaching: PromptCachingConfigSchema.optional(),
			webSearch: WebSearchConfigSchema.optional(),
			toolCallConcurrency: z.number().int().min(1).max(100).optional(),
			maxIterations: z
				.number()
				.int()
				.min(1)
				.max(200)
				.optional()
				.describe(
					'Maximum number of agent loop iterations per run. Do not set unless the user explicitly asks.',
				),
			sandboxEgress: z
				.boolean()
				.optional()
				.describe(
					'Whether the agent sandbox can access the public internet. Do not set unless the user explicitly asks.',
				),
			errorHandling: z
				.object({
					enabled: z.boolean(),
					workflowId: z.string().trim().min(1).optional(),
				})
				.optional()
				.describe(
					'When enabled, start the linked Error Trigger workflow after an agent turn ends with status error.',
				),
			guardrails: z
				.object({
					budget: BudgetGuardrailConfigSchema.optional(),
					tools: z
						.array(ToolGuardrailConfigSchema)
						.superRefine((guardrails, ctx) => {
							const seen = new Set<string>();
							for (let index = 0; index < guardrails.length; index++) {
								const guardrail = guardrails[index];
								if (seen.has(guardrail.id)) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'id'],
										message: `Duplicate tool guardrail id: "${guardrail.id}"`,
									});
								}
								seen.add(guardrail.id);
								if (
									guardrail.kind === 'pii' &&
									guardrail.type === 'selected' &&
									!guardrail.entities?.length
								) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'entities'],
										message: 'Select at least one PII entity or set type to "all"',
									});
								}
								// The approval response routes flagged content to a
								// human-review configuration; no other response has
								// anywhere to route it to.
								if (guardrail.response === 'approval' && !guardrail.approvalConfigurationId) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'approvalConfigurationId'],
										message: 'Send to review requires a human-review configuration',
									});
								}
								if (guardrail.response !== 'approval' && guardrail.approvalConfigurationId) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'approvalConfigurationId'],
										message: 'A human-review configuration only applies to send to review',
									});
								}
							}
						})
						.optional(),
					main: z
						.array(ModelGuardrailConfigSchema)
						.superRefine((guardrails, ctx) => {
							const seen = new Set<string>();
							for (let index = 0; index < guardrails.length; index++) {
								const guardrail = guardrails[index];
								if (seen.has(guardrail.id)) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'id'],
										message: `Duplicate model guardrail id: "${guardrail.id}"`,
									});
								}
								seen.add(guardrail.id);
								if (
									guardrail.kind === 'pii' &&
									guardrail.type === 'selected' &&
									!guardrail.entities?.length
								) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'entities'],
										message: 'Select at least one PII entity or set type to "all"',
									});
								}
								if (guardrail.response === 'approval' && !guardrail.approvalConfigurationId) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'approvalConfigurationId'],
										message: 'Send to review requires a human-review configuration',
									});
								}
								if (guardrail.response !== 'approval' && guardrail.approvalConfigurationId) {
									ctx.addIssue({
										code: 'custom',
										path: [index, 'approvalConfigurationId'],
										message: 'A human-review configuration only applies to send to review',
									});
								}
							}
						})
						.optional(),
				})
				.optional(),
		})
		.optional(),
});

/**
 * An approval-response guardrail routes through a human-review configuration of
 * the same agent, so the referenced id must exist on the document and the
 * configuration must be able to receive the flagged content. Shared by
 * the draft and runnable schemas: a runnable or sub-agent config must not
 * carry a dangling reference either.
 */
function checkApprovalConfigurationReferences(
	config: z.infer<typeof AgentJsonConfigBaseSchema>,
	ctx: z.RefinementCtx,
): void {
	const configurations = new Map(
		(config.hitlConfigurations ?? []).map((entry) => [entry.id, entry]),
	);
	const lists = [
		['tools', config.config?.guardrails?.tools],
		['main', config.config?.guardrails?.main],
	] as const;
	for (const [list, guardrails] of lists) {
		for (const [index, guardrail] of (guardrails ?? []).entries()) {
			if (!guardrail.approvalConfigurationId) continue;
			const path = ['config', 'guardrails', list, index, 'approvalConfigurationId'];
			const configuration = configurations.get(guardrail.approvalConfigurationId);
			if (!configuration) {
				ctx.addIssue({
					code: 'custom',
					path,
					message: 'Select a human-review configuration of this agent',
				});
				continue;
			}
			// A channel destination has no notify-only delivery, so an approval
			// routed there would neither block, redact, nor notify.
			if (configuration.method === 'channel') {
				ctx.addIssue({
					code: 'custom',
					path,
					message:
						'Send to review requires a workflow review; a channel review cannot receive guardrail flags',
				});
			}
		}
	}
}

export const AgentJsonConfigSchema = AgentJsonConfigBaseSchema.superRefine((config, ctx) => {
	if (config.credential?.trim() && isDraftAgentConfig(config)) {
		ctx.addIssue({
			code: 'custom',
			path: ['credential'],
			message: 'A credential requires a model to be set',
		});
	}
	checkApprovalConfigurationReferences(config, ctx);
});

export const RunnableAgentJsonConfigSchema = AgentJsonConfigBaseSchema.extend({
	model: AgentModelSchema,
	credential: z.string().refine((value) => value.trim().length > 0, {
		message: 'Credential is required',
	}),
}).superRefine(checkApprovalConfigurationReferences);

export type AgentJsonConfig = z.infer<typeof AgentJsonConfigSchema>;

declare const storedSkillRefsBrand: unique symbol;

/**
 * Opaque type of the legacy `skills` key in a stored config. Nothing reads
 * or writes this key: the skill refs live in the skill tables. The data
 * migration removes the key from stored configs.
 */
export interface OpaqueStoredSkillRefs {
	readonly [storedSkillRefsBrand]: true;
}

/**
 * Agent config as the backend stores it on the agent draft and on each
 * published version. It holds no skill refs: read and write them through
 * `AgentSkillRefsService`. `AgentJsonConfig` (with `skills`) stays the
 * document format of REST, MCP and the agent builder.
 *
 * Because the `skills` key is opaque, a stored config is not assignable to
 * `AgentJsonConfig`. To get a document, compose one with the skill refs.
 */
export type StoredAgentConfig = Omit<AgentJsonConfig, 'skills'> & {
	readonly skills?: OpaqueStoredSkillRefs;
};
export type BudgetGuardrailConfig = z.infer<typeof BudgetGuardrailConfigSchema>;
export type AgentToolGuardrailToolRef = z.infer<typeof ToolGuardrailToolRefSchema>;
export type AgentToolGuardrailConfig = z.infer<typeof ToolGuardrailConfigSchema>;
export type AgentToolGuardrailKind = AgentToolGuardrailConfig['kind'];
export type AgentModelGuardrailConfig = z.infer<typeof ModelGuardrailConfigSchema>;

/** In-memory monthly spend for one agent. This process only. */
export interface AgentBudgetSpend {
	spentUsd: number;
}
export type AgentModelCredentialConfig = Required<Pick<AgentJsonConfig, 'model' | 'credential'>>;
export type RunnableAgentJsonConfig = z.infer<typeof RunnableAgentJsonConfigSchema>;
export type AgentJsonToolConfig = z.infer<typeof AgentJsonToolConfigSchema>;
export type AgentJsonWorkflowToolConfig = Extract<AgentJsonToolConfig, { type: 'workflow' }>;
export type AgentJsonWorkflowToolInputField = NonNullable<
	AgentJsonWorkflowToolConfig['inputs']
>[string];
export type AgentJsonNodeToolConfig = Extract<AgentJsonToolConfig, { type: 'node' }>;
export type AgentJsonCustomToolConfig = Extract<AgentJsonToolConfig, { type: 'custom' }>;
export type AgentJsonSkillConfig = z.infer<typeof AgentJsonSkillConfigSchema>;
export type AgentJsonTaskConfig = z.infer<typeof AgentJsonTaskConfigSchema>;
export type AgentJsonMemoryConfig = z.infer<typeof MemoryConfigSchema>;
export type AgentPersonalisationConfig = z.infer<typeof AgentPersonalisationConfigSchema>;
export type TestWorldValue = z.infer<typeof TestWorldValueSchema>;
export type NodeToolConfig = z.infer<typeof NodeConfigSchema>;
export type AgentJsonMcpServerConfig = z.infer<typeof McpServerConfigSchema>;
export type McpAuthenticationSchemaType = z.infer<typeof McpAuthenticationSchemaTypes>;
export type SubAgentTaskDifficulty = z.infer<typeof SubAgentTaskDifficultySchema>;
export type AgentVectorStoreProvider = (typeof AGENT_VECTOR_STORE_PROVIDERS)[number];
export type AgentJsonVectorStoreConfig = z.infer<typeof AgentVectorStoreConfigSchema>;

export interface ConfigValidationError {
	path: string;
	message: string;
	expected?: string;
	received?: string;
}

export function tryParseConfigJson(
	raw: string,
): { ok: true; data: unknown } | { ok: false; errors: ConfigValidationError[] } {
	try {
		return { ok: true, data: JSON.parse(raw) };
	} catch (e) {
		const msg = e instanceof SyntaxError ? e.message : String(e);
		return { ok: false, errors: [{ path: '(root)', message: `JSON parse error: ${msg}` }] };
	}
}

/** Tool names reserved by the runtime tool catalog (`find_tools`, `call_tool`). */
export const RESERVED_TOOL_CATALOG_NAMES: ReadonlySet<string> = new Set([
	'find_tools',
	'call_tool',
]);

export interface ReservedToolNameCollision {
	index: number;
	toolType: AgentJsonToolConfig['type'];
	name: string;
}

/** Name the runtime gives a user tool: custom tools use their id, workflow and node tools a sanitized name. */
function getAgentToolRuntimeName(tool: AgentJsonToolConfig): string {
	switch (tool.type) {
		case 'custom':
			return tool.id;
		case 'workflow':
			return sanitizeAgentToolName(tool.name ?? tool.workflow);
		case 'node':
			return nodeNameToToolName(tool.name);
	}
}

/** Flags enabled user tools whose runtime name satisfies `isReserved`. */
export function findAgentToolNameCollisions(
	config: Pick<AgentJsonConfig, 'tools'>,
	isReserved: (name: string) => boolean,
): ReservedToolNameCollision[] {
	const collisions: ReservedToolNameCollision[] = [];
	const tools = config.tools ?? [];
	for (let index = 0; index < tools.length; index++) {
		const tool = tools[index];
		if (tool.enabled === false) continue;
		const name = getAgentToolRuntimeName(tool);
		if (isReserved(name)) {
			collisions.push({ index, toolType: tool.type, name });
		}
	}
	return collisions;
}

/**
 * Flags enabled user tools whose runtime name collides with a reserved tool
 * catalog name (`find_tools`, `call_tool`). Every user tool is deferred into
 * the tool catalog, so a tool with one of those names fails when the agent builds.
 */
export function findReservedToolCatalogNameCollisions(
	config: Pick<AgentJsonConfig, 'tools'>,
): ReservedToolNameCollision[] {
	return findAgentToolNameCollisions(config, (name) => RESERVED_TOOL_CATALOG_NAMES.has(name));
}

/** Name of the `search_<name>` tool a vector store registers at runtime, sanitized as the SDK does. */
export function getVectorStoreToolName(storeName: string): string {
	return nodeNameToToolName(`search_${storeName}`);
}

/**
 * Vector stores register a `search_<sanitized-name>` tool at runtime (see
 * `@n8n/agents`' `VectorStore.asTool()`). The `vectorStores` array refine
 * above only catches vector-store-vs-vector-store name collisions; this also
 * catches a vector store colliding with a configured tool, which would
 * otherwise only surface as a runtime "tool name collision" error once the
 * agent is built. Returns the colliding `search_<name>` tool names, if any.
 */
export function findVectorStoreToolNameCollisions(
	config: Pick<AgentJsonConfig, 'tools' | 'vectorStores'>,
): string[] {
	if (!config.vectorStores?.length) return [];

	const toolNames = new Set(
		(config.tools ?? []).filter((tool) => tool.enabled !== false).map(getAgentToolRuntimeName),
	);

	return config.vectorStores
		.map((store) => getVectorStoreToolName(store.name))
		.filter((toolName) => toolNames.has(toolName));
}

export interface ToolGuardrailRefIssue {
	guardrailIndex: number;
	toolIndex: number;
	ref: AgentToolGuardrailToolRef;
}

/**
 * Flags tool guardrail refs that point at no configured tool. Disabled tools
 * still count as configured: a disabled tool keeps its guardrail. A workflow
 * tool without a `workflowId` (legacy name-only configs) matches no
 * `workflow` ref. Draft save tolerates dangling refs; the validation service
 * surfaces them at publish and run.
 */
export function findToolGuardrailRefIssues(
	config: Pick<AgentJsonConfig, 'config' | 'tools'>,
): ToolGuardrailRefIssue[] {
	const guardrails = config.config?.guardrails?.tools;
	if (!guardrails?.length) return [];

	const workflowIds = new Set<string>();
	const nodeNames = new Set<string>();
	for (const tool of config.tools ?? []) {
		if (tool.type === 'workflow' && tool.workflowId !== undefined) {
			workflowIds.add(tool.workflowId);
		} else if (tool.type === 'node') {
			nodeNames.add(tool.name);
		}
	}

	const issues: ToolGuardrailRefIssue[] = [];
	for (let guardrailIndex = 0; guardrailIndex < guardrails.length; guardrailIndex++) {
		const refs = guardrails[guardrailIndex].tools;
		// A guardrail without `tools` covers every tool, so it has no refs to dangle.
		if (!refs) continue;
		for (let toolIndex = 0; toolIndex < refs.length; toolIndex++) {
			const ref = refs[toolIndex];
			const matches =
				(ref.type === 'workflow' && workflowIds.has(ref.workflowId)) ||
				(ref.type === 'node' && nodeNames.has(ref.name));
			if (!matches) issues.push({ guardrailIndex, toolIndex, ref });
		}
	}
	return issues;
}

export function formatZodErrors(error: ZodError): ConfigValidationError[] {
	return error.issues.map((issue) => ({
		path: issue.path.join('.') || '(root)',
		message: issue.message,
		expected: 'expected' in issue ? String(issue.expected) : undefined,
		received: 'received' in issue ? String(issue.received) : undefined,
	}));
}

export function formatAgentConfigZodError(error: ZodError): string {
	return formatZodErrors(error)
		.map((issue) => `${issue.path}: ${issue.message}`)
		.join('; ');
}
