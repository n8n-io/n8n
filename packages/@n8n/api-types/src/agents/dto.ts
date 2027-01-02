import { AgentHitlOptionsQuerySchema } from './agent-hitl.schema';
import { jsonParse } from 'n8n-workflow';
import { z, type ZodRawShape } from 'zod';
import { customFieldValuesInputSchema } from '../dto/custom-fields/custom-field-values.schema';
import { customFieldsFilterSchema } from '../dto/custom-fields/custom-fields-filter.schema';
import {
	customFieldsFilterQueryPublicSchema,
	customFieldValuesInputPublicSchema,
	customFieldValuesPublicSchema,
} from '../dto/custom-fields/custom-field-public.dto';
import { isoDateTime } from '../schemas/iso-date-time.schema';

import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';

import { OptionsRequestDto } from '../dto/dynamic-node-parameters/options-request.dto';
import { ResourceLocatorRequestDto } from '../dto/dynamic-node-parameters/resource-locator-request.dto';
import { ResourceMapperFieldsRequestDto } from '../dto/dynamic-node-parameters/resource-mapper-fields-request.dto';
import {
	MAX_AGENT_CHAT_ATTACHMENT_BASE64_LENGTH,
	MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH,
	MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB,
	MAX_AGENT_CHAT_ATTACHMENT_MIMETYPE_LENGTH,
	MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE,
} from './agent-chat-attachments.constants';
import {
	AgentApprovalSchema,
	AgentTeamsSettingsSchema,
	WEBHOOK_INTEGRATION_TYPE,
	type AgentIntegrationConfig,
} from './agent-integration.schema';
import {
	AgentVectorStoreConfigSchema,
	AgentJsonConfigSchema,
	type AgentJsonConfig,
} from './agent-json-config.schema';
import type { AgentPersonalisation } from './agent-personalisation';
import {
	agentSkillAvailabilitySchema,
	agentSkillSchema,
	agentSkillShape,
	createAgentSkillSchema,
} from './agent-skill.schema';
import { agentTaskSchema } from './agent-task.schema';
import {
	agentChatModeSchema,
	agentTestRunCommitRequestSchema,
} from '../schemas/agent-safe-testing.schema';
import { projectIconSchema } from '../schemas/project.schema';
import { alsoNullable } from '../dto/openapi-nullable';
import { workflowParentFolderPublicSchema } from '../dto/workflows/workflow-public.dto';
import {
	AGENT_MEMORY_FILTER_SOURCES,
	AGENT_MEMORY_SOURCE_FACETS,
	N8N_CHAT_INTEGRATION_TYPE,
	type AgentSkill,
	type AgentSkillVersionInfo,
} from './types';
import {
	MAX_ITEMS_PER_PAGE,
	createLimitValidator,
	offsetValidator,
	publicApiPaginationSchema,
} from '../dto/pagination/pagination.dto';
import { booleanFromString } from '../schemas/boolean-from-string';
import { nullableObjectGuardSchema, objectGuardSchema } from '../schemas/object-guard.schema';
import { threadTitleSearchSchema } from '../schemas/thread-title-search.schema';
import { Z, type DtoParseParams } from '../zod-class';
import {
	workflowVersionNameSchema,
	workflowVersionDescriptionSchema,
} from '../schemas/workflow-version.schema';

export class AgentsSettingsDto extends Z.class({
	enabled: z.boolean(),
}) {}

export const AGENTS_LIST_SORT_OPTIONS = [
	'name:asc',
	'name:desc',
	'createdAt:asc',
	'createdAt:desc',
	'updatedAt:asc',
	'updatedAt:desc',
	// Ranks by the requesting user's n8n Chat thread count per agent. Only the
	// chat-filtered list supplies usage counts; other consumers of this sort
	// option fall back to createdAt desc.
	'usage:desc',
] as const;

export const DEFAULT_AGENTS_LIST_LIMIT = 10;

export const AGENT_SESSION_STATUSES = [
	'running',
	'succeeded',
	'error',
	'cancelled',
	'interrupted',
	'awaiting',
] as const;

export const AGENT_SESSION_ORIGINS = [
	'preview',
	'instance-ai',
	'mcp',
	'sub-agent',
	'schedule',
	'workflow',
	'n8n_chat_production',
	'slack',
	'telegram',
	'linear',
	'discord',
	'whatsapp',
	'teams',
	'webhook',
	'public_api',
	'mcp_server',
] as const;

export type AgentSessionStatus = (typeof AGENT_SESSION_STATUSES)[number];

/** List-only activity summary. Does not include execution content or tool data. */
export type AgentSessionLatestActivity =
	| { type: 'reasoning' | 'text' }
	| { type: 'tool-call'; toolName: string; displayName?: string };
export type AgentSessionOrigin = (typeof AGENT_SESSION_ORIGINS)[number];

const agentListFilterSchema = z
	.object({
		query: z.string().trim().min(1).max(128).optional(),
		ids: z.array(z.string().min(1)).min(1).max(50).optional(),
		/** Tag ids: only agents carrying all of these tags are listed. */
		tags: z.array(z.string().min(1)).min(1).max(50).optional(),
		availableInMCP: z.boolean().optional(),
		availableInChat: z.boolean().optional(),
		includeArchived: z.boolean().optional(),
		parentFolderId: z.string().min(1).max(36).nullable().optional(),
		includeDescendants: z.boolean().optional(),
		active: z.boolean().optional(),
		projectId: z.string().min(1).optional(),
		customFields: customFieldsFilterSchema.optional(),
	})
	.strict();

const agentListFilterValidator = z
	.string()
	.optional()
	.transform((val, ctx) => {
		if (!val) return undefined;

		try {
			const result = agentListFilterSchema.safeParse(jsonParse(val));
			if (!result.success) {
				ctx.addIssue({
					code: 'custom',
					message: 'Invalid filter fields',
					path: ['filter'],
				});
				return z.NEVER;
			}
			return result.data;
		} catch {
			ctx.addIssue({
				code: 'custom',
				message: 'Invalid filter format',
				path: ['filter'],
			});
			return z.NEVER;
		}
	})
	.optional();

export class ListAgentsQueryDto extends Z.class({
	offset: offsetValidator,
	limit: createLimitValidator(MAX_ITEMS_PER_PAGE, DEFAULT_AGENTS_LIST_LIMIT),
	filter: agentListFilterValidator,
	sortBy: z.enum(AGENTS_LIST_SORT_OPTIONS).optional(),
}) {}

export class WhatsAppWebhookStatusQueryDto extends Z.class({
	credentialId: z.string().min(1).optional(),
}) {}
export type AgentListFilter = z.infer<typeof agentListFilterSchema>;

export type AgentsListSortBy = (typeof AGENTS_LIST_SORT_OPTIONS)[number];

export type ListAgentsOptions = {
	offset?: number;
	limit?: number;
	filter?: AgentListFilter;
	sortBy?: AgentsListSortBy;
};

export class RunAgentPublicDto extends Z.class(
	{
		message: z.string().trim().min(1).describe('The message to send to the agent'),
		sessionId: z.string().min(1).optional().describe('The session to continue'),
	},
	{ strict: true },
) {}

const agentRunStatusSchema = z.enum([
	'running',
	'success',
	'error',
	'cancelled',
	'interrupted',
	'awaiting',
]);

export class AgentRunPublicDto extends Z.class({
	response: z.string().describe('The final text of the run.'),
	sessionId: z.string().describe('The session this run belongs to.'),
	executionId: z.string().describe('The execution id of this run.'),
	status: agentRunStatusSchema,
	usage: z.object({
		promptTokens: z.number().nullable(),
		completionTokens: z.number().nullable(),
		totalTokens: z.number().nullable(),
		cost: z.number().nullable(),
	}),
	error: z.string().nullable().optional(),
}) {}

export class StoppedAgentExecutionPublicDto extends Z.class({
	executionId: z.string(),
	/** A running run returns `cancel_requested`. A finished run returns its status. */
	status: agentRunStatusSchema.or(z.literal('cancel_requested')),
}) {}

/** Query of the Public API `GET /agents/{agentId}/executions`. Pick `limit` off the schema: `offset` is the decoded cursor field, never a client-facing param. */
export class ListAgentExecutionsPublicQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: publicApiPaginationSchema.limit,
	sessionId: z.string().min(1).optional(),
	status: agentRunStatusSchema.optional(),
}) {}

/** Row of the Public API `GET /agents/{agentId}/executions` */
export const agentExecutionPublicItemSchema = z.object({
	executionId: z.string(),
	sessionId: z.string(),
	status: agentRunStatusSchema,
	source: z.string().nullable(),
	createdAt: z.string(),
	startedAt: z.string().nullable(),
	stoppedAt: z.string().nullable(),
	usage: z.object({
		promptTokens: z.number().nullable(),
		completionTokens: z.number().nullable(),
		totalTokens: z.number().nullable(),
		cost: z.number().nullable(),
	}),
});

export class AgentExecutionPublicItemDto extends Z.class(agentExecutionPublicItemSchema.shape) {}

export class AgentExecutionListPublicDto extends Z.class({
	data: z.array(agentExecutionPublicItemSchema),
	nextCursor: z.string().nullable(),
}) {}

export class ListAgentSessionsQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: z.string().optional(),
	previewOnly: booleanFromString.optional(),
	status: z.enum(AGENT_SESSION_STATUSES).optional(),
	origin: z.enum(AGENT_SESSION_ORIGINS).optional(),
	/** `mine` keeps only the sessions the requesting user owns. */
	scope: z.enum(['all', 'mine']).optional(),
	/** Leaves out the sessions that a model comparison replayed. */
	excludeReplays: booleanFromString.optional(),
	updatedAfter: z.coerce.date().optional(),
	updatedBefore: z.coerce.date().optional(),
	/** Comma-separated session IDs, or repeated query parameters. An empty list matches nothing. */
	sessionIds: z.preprocess(
		(value) =>
			typeof value === 'string'
				? value
						.split(',')
						.map((id) => id.trim())
						.filter(Boolean)
				: value,
		z.array(z.string().min(1).max(128)).max(500).optional(),
	),
}) {}

export type AgentSessionQueryFilters = Pick<
	ListAgentSessionsQueryDto,
	| 'status'
	| 'origin'
	| 'scope'
	| 'updatedAfter'
	| 'updatedBefore'
	| 'previewOnly'
	| 'sessionIds'
	| 'excludeReplays'
>;

export class ListAgentMemoryEntriesQueryDto extends Z.class({
	cursor: z.string().min(1).optional(),
	limit: z.string().optional(),
	source: z.enum(AGENT_MEMORY_FILTER_SOURCES).optional(),
	/** Narrows `source` to one user, channel or team. Requires `source` and `sourceFacetId`. */
	sourceFacet: z.enum(AGENT_MEMORY_SOURCE_FACETS).optional(),
	sourceFacetId: z.string().min(1).max(255).optional(),
}) {}

const threadCursorTimestamp = isoDateTime();

/** Cross-agent n8n Chat thread list: no status, origin, or scope filters. */
export class ListN8nChatThreadsQueryDto extends Z.class({
	// New cursors add the thread ID to break ties at the same update time.
	cursor: z
		.string()
		.refine((cursor) => {
			const [timestamp, ...idParts] = cursor.split('|');
			return (
				threadCursorTimestamp.safeParse(timestamp).success &&
				(idParts.length === 0 || idParts.join('|') !== '') &&
				!cursor.includes('\0')
			);
		}, 'Invalid session cursor')
		.optional(),
	limit: z.string().optional(),
	/** Filters threads to one agent. */
	agentId: z.string().min(1).max(128).optional(),
	search: threadTitleSearchSchema,
}) {}

/** The thread list of a system agent: one page, optionally filtered by title. */
export class ListSystemAgentThreadsQueryDto extends Z.class({
	// The `nextCursor` of the previous page. The route decodes it.
	cursor: z.string().max(512).optional(),
	limit: z.string().optional(),
	search: threadTitleSearchSchema,
}) {}

/** The largest number of turns in one page of a chat thread's messages. */
const MAX_CHAT_HISTORY_PAGE_TURNS = 100;

/**
 * One page of a chat thread's messages. Without `limit`, the route returns the
 * whole thread. With `limit`, it returns the newest turns before `cursor`.
 */
export class AgentChatMessagesQueryDto extends Z.class({
	// The `nextCursor` of the previous page. The route decodes it.
	cursor: z.string().min(1).max(512).optional(),
	// No default: a request without `limit` asks for the whole thread.
	limit: z
		.string()
		.regex(/^\d+$/, 'Param `limit` must be a positive integer')
		.transform(Number)
		.refine((limit) => limit >= 1, { error: 'Param `limit` must be a positive integer' })
		.transform((limit) => Math.min(limit, MAX_CHAT_HISTORY_PAGE_TURNS))
		.optional(),
}) {}

/** A new title for a thread of a system agent. */
export class RenameSystemAgentThreadDto extends Z.class({
	title: z.string().trim().min(1).max(255),
}) {}

/** A message to a system agent. `projectId` is the working project of a new session. */
export class SystemAgentChatQueryDto extends Z.class({
	projectId: z.string().min(1).max(128).optional(),
}) {}

export class AgentProviderModelsQueryDto extends Z.class({
	credentialId: z.string().min(1).max(64).optional(),
}) {}

/**
 * Target selector for bulk-toggling agents' MCP availability. Exactly one of
 * `agentIds`, `projectId`, or `allAgents` must be provided (mirrors the
 * workflows equivalent, `UpdateWorkflowsAvailabilityDto`).
 */
export class UpdateAgentsMcpAvailabilityDto extends Z.class({
	availableInMCP: z.boolean(),
	agentIds: z.array(z.string().min(1)).min(1).max(100).optional(),
	projectId: z.string().min(1).optional(),
	allAgents: z.literal(true).optional(),
}) {}

/** Turns the collection of one agent's traces on or off. */
export class UpdateAgentTraceCollectionDto extends Z.class({
	collectTraces: z.boolean(),
}) {}

/**
 * Client-minted agent id, so a surface can reference the agent (an artifact tab,
 * a thread binding) before it decides to persist it. Matches the nanoid shape the
 * entity would otherwise generate.
 */
export const clientMintedAgentIdSchema = z.string().regex(/^[0-9A-Za-z]{16}$/);

const createAgentToolEntrySchema = z.object({
	code: z.string(),
	descriptor: z.object({ name: z.string() }).loose(),
});

const createAgentShape = {
	name: z.string().trim().min(1).max(128),
	parentFolderId: z.string().min(1).max(36).nullable().optional(),
	id: clientMintedAgentIdSchema.optional(),
	config: AgentJsonConfigSchema.optional(),
	schema: AgentJsonConfigSchema.optional(),
	tools: z.record(z.string(), createAgentToolEntrySchema).optional(),
	skills: z.record(z.string(), agentSkillSchema).optional(),
	/** Tag ids assigned to the new agent, as the workflow create endpoint takes them. */
	tags: z.array(z.string().min(1)).max(50).optional(),
	customFields: customFieldValuesInputSchema.optional(),
};

const createAgentSchema = z
	.object(createAgentShape)
	.refine(({ config, schema }) => config === undefined || schema === undefined, {
		error: 'Use config for initial configuration or schema for duplication, not both.',
	});

type CreateAgent = z.infer<typeof createAgentSchema>;

export class CreateAgentDto implements CreateAgent {
	declare parentFolderId?: CreateAgent['parentFolderId'];

	declare name: CreateAgent['name'];

	declare id?: CreateAgent['id'];

	declare config?: CreateAgent['config'];

	declare schema?: CreateAgent['schema'];

	declare tools?: CreateAgent['tools'];

	declare skills?: CreateAgent['skills'];

	declare tags?: CreateAgent['tags'];

	declare customFields?: CreateAgent['customFields'];

	static schema = createAgentSchema;

	constructor(data: CreateAgent) {
		Object.assign(this, createAgentSchema.parse(data));
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return createAgentSchema.safeParse(data, params);
	}

	static parse(data: unknown) {
		return createAgentSchema.parse(data);
	}
}

/**
 * Body of the Public API `POST /agents`. Internal-only fields (client-minted
 * `id`, duplication `schema`/`skills`, builder `tags`) stay off this contract.
 */
export class CreateAgentPublicDto extends Z.class(
	{
		name: z.string().min(1),
		/** Target project; the caller's personal project when omitted. */
		projectId: z.string().min(1).optional(),
		// An opaque object in the spec: the recursive config schema holds a
		// `z.lazy` JSON value the OpenAPI generator cannot inspect.
		config: AgentJsonConfigSchema.meta({
			type: 'object',
			description:
				'Agent configuration. Set name, model, and instructions. An empty model creates an unconfigured draft.',
			example: {
				name: 'Support',
				model: 'anthropic/claude-sonnet-4-5',
				instructions: 'Help customers.',
			},
		}).optional(),
		tools: z.record(z.string(), createAgentToolEntrySchema).optional(),
		availableInMCP: z.boolean().optional(),
		customFields: customFieldValuesInputPublicSchema.optional(),
	},
	{ strict: true },
) {}

export class PublishAgentPublicDto extends Z.class(
	{
		versionId: z.string().min(1).optional().meta({
			description: 'The saved version to publish. Omit this field to publish the current draft.',
		}),
	},
	{ strict: true },
) {}

export class MoveAgentDto extends Z.class({
	parentFolderId: z.string().min(1).max(36).nullable(),
}) {}

export class UpdateAgentConfigDto extends Z.class({
	config: z.record(z.string(), z.unknown()),
	/** Hash of the config the edit was made against (`null` when the agent had none). */
	baseConfigHash: z.string().nullable(),
	/**
	 * Tag ids to replace the agent's tags with. Omitted means "leave the
	 * tags alone"; an empty array clears them.
	 */
	tags: z.array(z.string().min(1)).max(50).optional(),
	customFields: customFieldValuesInputSchema.optional(),
}) {}

function isPlainObject(value: unknown): boolean {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Stored configs predate the current write schema. A response check that
 * reused that schema would reject a saved row and turn GET into a 500.
 */
const agentConfigResponseSchema = nullableObjectGuardSchema<AgentJsonConfig>().meta(
	alsoNullable({ type: 'object' }),
);

const agentProjectResponseSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		type: z.string(),
	})
	.nullable();

const agentListItemProjectResponseSchema = z
	.object({
		id: z.string(),
		name: z.string(),
		type: z.string(),
		icon: projectIconSchema.nullable().optional(),
	})
	.nullable();

// OpenAPI metadata only: the runtime guard stays permissive, because stored
// configs predate the current write schema. The metadata documents the fields
// every integration carries, so generated clients can work with a channel.
const agentIntegrationResponseMetadata: ZodOpenAPIMetadata = {
	type: 'object',
	description: 'A channel integration. `type` picks the platform.',
	properties: {
		type: {
			type: 'string',
			description: 'The integration type, for example `slack` or `webhook`.',
		},
		credentialId: { type: 'string' },
		settings: { type: 'object', description: 'Platform-specific integration settings.' },
		approval: {
			type: 'object',
			description: 'Channel actions that need approval before they run.',
		},
	},
	required: ['type', 'credentialId'],
};

const agentActiveVersionResponseSchema = z
	.object({
		versionId: z.string(),
		integrations: z.array(
			z.custom<AgentIntegrationConfig>(isPlainObject).meta(agentIntegrationResponseMetadata),
		),
	})
	.nullable();

const agentToolEntrySchema = z
	.custom<{ code: string; descriptor: { name: string } }>(isPlainObject)
	.meta({
		type: 'object',
		description: 'A custom tool: the code it runs and its descriptor.',
		properties: {
			code: { type: 'string' },
			descriptor: {
				type: 'object',
				description: 'The tool descriptor. `name` is required; other fields pass through.',
				properties: { name: { type: 'string' } },
				required: ['name'],
				additionalProperties: true,
			},
		},
		required: ['code', 'descriptor'],
	});

const agentPublicShape = {
	id: z.string(),
	name: z.string(),
	projectId: z.string(),
	project: agentProjectResponseSchema,
	availableInMCP: z.boolean(),
	isArchived: z.boolean(),
	versionId: z.string().nullable(),
	activeVersionId: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
	config: agentConfigResponseSchema,
	configHash: z.string().nullable(),
	tools: z.record(z.string(), agentToolEntrySchema),
	activeVersion: agentActiveVersionResponseSchema,
};

/** The draft, published, and latest version of each attached skill, keyed by skill id. */
const agentSkillVersionsSchema = z.record(
	z.string(),
	z.custom<AgentSkillVersionInfo>(isPlainObject),
);

const agentBuilderStateShape = {
	isRunnable: z.boolean(),
	hasPublishHistory: z.boolean(),
	hasVersionHistory: z.boolean(),
	skills: z.record(z.string(), z.custom<AgentSkill>(isPlainObject)),
	skillHashes: z.record(z.string(), z.string()),
	outdatedSkillIds: z.array(z.string()),
	skillVersions: agentSkillVersionsSchema,
	/** Whether the owner shares this agent's traces with the n8n team. */
	collectTraces: z.boolean(),
};

/** Fields a later public GET and PUT share. Builder-only state stays off this shape. */
export class AgentPublicDto extends Z.class({
	...agentPublicShape,
	parentFolder: workflowParentFolderPublicSchema.nullable(),
	customFields: customFieldValuesPublicSchema.optional(),
}) {}

/** Single-agent response. `config` is the document `PUT` writes back. */
export class AgentDto extends Z.class({
	...agentPublicShape,
	parentFolderId: z.string().nullable().optional(),
	...agentBuilderStateShape,
}) {}

/**
 * Response of the Public API `DELETE /agents/:agentId`. Metadata of the
 * removed agent: the deleted row has no runtime state or config to report.
 */
export const deletedAgentPublicSchema = z.object(agentPublicShape).pick({
	id: true,
	name: true,
	projectId: true,
	availableInMCP: true,
	versionId: true,
	activeVersionId: true,
	createdAt: true,
	updatedAt: true,
});

export class DeletedAgentPublicDto extends Z.class(deletedAgentPublicSchema.shape) {}

/** Response of the Public API `POST /agents`. Builder-only state stays off this shape. */
export class CreatedAgentPublicDto extends AgentPublicDto {}

/** Query of the Public API `GET /agents`. Pick `limit` off the schema: `offset` is the decoded cursor field, never a client-facing param. */
export class ListAgentsPublicQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: publicApiPaginationSchema.limit,
	/** Narrows the list to one project. */
	projectId: z.string().min(1).optional(),
	customFields: customFieldsFilterQueryPublicSchema,
}) {}

/** Row of the Public API `GET /agents`. `config` stays off the row: a list row is not a full-replace body. */
export const agentListPublicItemSchema = z
	.object(agentPublicShape)
	.pick({
		id: true,
		name: true,
		projectId: true,
		availableInMCP: true,
		isArchived: true,
		versionId: true,
		activeVersionId: true,
		createdAt: true,
		updatedAt: true,
	})
	.extend({ customFields: customFieldValuesPublicSchema.optional() });

export class AgentListPublicItemDto extends Z.class(agentListPublicItemSchema.shape) {}

/** Response of the Public API `GET /agents`: one cursor page of agents. */
export class AgentListPublicDto extends Z.class({
	data: z.array(agentListPublicItemSchema),
	nextCursor: z.string().nullable(),
}) {}

const agentVersionLastPublishedSchema = z.object({
	author: z.string(),
	createdAt: z.string(),
	isLegacy: z.boolean(),
});

/**
 * Row of the Public API version list. Editor-only fields such as
 * `includesN8nChat` stay off this shape.
 */
export const agentVersionListItemPublicSchema = z.object({
	versionId: z.string(),
	agentId: z.string(),
	name: z.string().nullable(),
	description: z.string().nullable(),
	author: z.string(),
	createdAt: z.string(),
	updatedAt: z.string(),
	isActive: z.boolean(),
	isCurrent: z.boolean(),
	lastPublished: agentVersionLastPublishedSchema.optional(),
});

/** Query of the Public API `GET /agents/:agentId/versions`. `offset` stays inside the cursor. */
export class ListAgentVersionsPublicQueryDto extends Z.class({
	cursor: z.string().optional(),
	limit: publicApiPaginationSchema.limit,
}) {}

/** Response of the Public API `GET /agents/:agentId/versions`: one cursor page of versions. */
export class AgentVersionListPublicDto extends Z.class({
	data: z.array(agentVersionListItemPublicSchema),
	nextCursor: z.string().nullable(),
}) {}

/**
 * Stored skill bodies predate the current write schema. A strict skill schema
 * would reject a saved row and turn the version GET into a 500.
 */
const agentVersionSkillResponseSchema = objectGuardSchema<AgentSkill>().meta({
	type: 'object',
	description: 'A skill body saved with this version.',
	additionalProperties: true,
});

/** Response of the Public API `GET /agents/:agentId/versions/:versionId`. */
export class AgentVersionPublicDto extends Z.class({
	...agentVersionListItemPublicSchema.shape,
	config: agentConfigResponseSchema,
	tools: z.record(z.string(), agentToolEntrySchema),
	skills: z.record(z.string(), agentVersionSkillResponseSchema),
}) {}

const agentListItemShape = {
	id: z.string(),
	name: z.string(),
	projectId: z.string(),
	parentFolderId: z.string().nullable().optional(),
	folderPath: z.array(z.string()).optional(),
	project: agentListItemProjectResponseSchema,
	availableInMCP: z.boolean(),
	isArchived: z.boolean(),
	versionId: z.string().nullable(),
	activeVersionId: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
	personalisation: nullableObjectGuardSchema<AgentPersonalisation>(),
	/** `false` when the draft has no stored config. The list does not carry `config`. */
	hasConfig: z.boolean(),
	/**
	 * Present when the list attaches skill versions, so a card can flag
	 * skill-only changes without loading the agent.
	 */
	skillVersions: agentSkillVersionsSchema.optional(),
	/** Whether the draft includes n8n Chat. */
	draftIncludesN8nChat: z.boolean().optional(),
	/** Whether the published version includes n8n Chat (`false` when unpublished). */
	publishedIncludesN8nChat: z.boolean().optional(),
};

/**
 * Overview and project lists. `config` is omitted so a list row cannot be
 * sent as a full replace and drop skill refs the list never loaded.
 */
export class AgentListItemDto extends Z.class(agentListItemShape) {}

// Accepted and ignored, so a retrieve body can be sent back. `readOnly` keeps
// the field out of the n8n node and marks it as server-managed in the spec.
const strippedAgentField = z.unknown().optional().meta({ readOnly: true });

const updateAgentObjectSchema = z
	.object({
		config: z.record(z.string(), z.unknown()),
		baseConfigHash: z.string().nullable().optional(),
		configHash: z.string().nullable().optional(),
		customFields: customFieldValuesInputSchema.optional(),
		id: strippedAgentField,
		name: strippedAgentField,
		projectId: strippedAgentField,
		parentFolderId: strippedAgentField,
		project: strippedAgentField,
		availableInMCP: strippedAgentField,
		isArchived: strippedAgentField,
		versionId: strippedAgentField,
		activeVersionId: strippedAgentField,
		createdAt: strippedAgentField,
		updatedAt: strippedAgentField,
		tools: strippedAgentField,
		skills: strippedAgentField,
		skillHashes: strippedAgentField,
		outdatedSkillIds: strippedAgentField,
		skillVersions: strippedAgentField,
		isRunnable: strippedAgentField,
		hasPublishHistory: strippedAgentField,
		hasVersionHistory: strippedAgentField,
		activeVersion: strippedAgentField,
		adopted: strippedAgentField,
		collectTraces: strippedAgentField,
	})
	.strict();

const updateAgentSchema = updateAgentObjectSchema
	.superRefine((value, ctx) => {
		if (value.baseConfigHash === undefined && value.configHash === undefined) {
			ctx.addIssue({
				code: 'custom',
				message: 'baseConfigHash or configHash is required',
				path: ['baseConfigHash'],
			});
		}
	})
	.transform(({ config, baseConfigHash, configHash, customFields }) => ({
		config,
		baseConfigHash: baseConfigHash !== undefined ? baseConfigHash : (configHash ?? null),
		...(customFields ? { customFields } : {}),
	}));

type UpdateAgent = z.infer<typeof updateAgentSchema>;

/**
 * Accepts a GET `AgentDto` or the editor body `{ config, baseConfigHash }`.
 * Server-managed fields are ignored. `configHash` is the concurrency token
 * when `baseConfigHash` is absent.
 */
export class UpdateAgentDto implements UpdateAgent {
	declare config: UpdateAgent['config'];

	declare baseConfigHash: UpdateAgent['baseConfigHash'];

	declare customFields?: UpdateAgent['customFields'];

	static schema = updateAgentSchema;

	constructor(data: z.input<typeof updateAgentObjectSchema>) {
		Object.assign(this, updateAgentSchema.parse(data));
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateAgentSchema.safeParse(data, params);
	}

	static parse(data: unknown) {
		return updateAgentSchema.parse(data);
	}
}

/**
 * Response fields a PUT body may carry but must not write. Derived from the
 * agent response DTO schemas, so the strict schema cannot drift from them: a
 * new response field is accepted-and-ignored here without a list to maintain.
 * `config` and `configHash` are real inputs of this DTO, not managed fields.
 */
const serverManagedAgentResponseFields: ZodRawShape = Object.fromEntries(
	[...Object.keys(AgentPublicDto.schema.shape), ...Object.keys(AgentDto.schema.shape), 'adopted']
		.filter((field) => !['config', 'configHash', 'customFields'].includes(field))
		.map((field) => [field, strippedAgentField]),
);

const updateAgentPublicObjectSchema = z
	.object({
		// `null` is the retrieved body of an agent that has no configuration
		// yet, so the round-trip accepts it. The handler turns a null config
		// into a no-op for such an agent and rejects it for one with a config.
		config: AgentJsonConfigSchema.nullable().meta(alsoNullable({ type: 'object' })),
		baseConfigHash: z.string().nullable().optional().meta({
			description:
				'The concurrency token. Send the `configHash` value from the retrieve operation without changes, also when it is `null`. If the request contains this field, the server uses it and ignores `configHash`, also when this field is empty. A stale token returns a conflict.',
		}),
		configHash: z.string().nullable().optional().meta({
			description:
				'The concurrency token that the retrieve operation returns. Send it without changes, also when it is `null`. The server uses this field only when the request does not contain `baseConfigHash`.',
		}),
		customFields: customFieldValuesInputPublicSchema.optional(),
		...serverManagedAgentResponseFields,
	})
	.strict();

const updateAgentPublicSchema = updateAgentPublicObjectSchema
	.superRefine((value, ctx) => {
		if (value.baseConfigHash === undefined && value.configHash === undefined) {
			ctx.addIssue({
				code: 'custom',
				message: 'baseConfigHash or configHash is required',
				path: ['baseConfigHash'],
			});
		}
	})
	.transform(({ config, baseConfigHash, configHash, customFields }) => ({
		config,
		baseConfigHash: baseConfigHash !== undefined ? baseConfigHash : (configHash ?? null),
		...(customFields ? { customFields } : {}),
	}));

type UpdateAgentPublic = z.infer<typeof updateAgentPublicSchema>;

/**
 * Body of the Public API `PUT /agents/:agentId`. Accepts a `GET /agents/:agentId`
 * body: server-managed fields are ignored, not rejected. `configHash` is the
 * concurrency token when `baseConfigHash` is absent.
 */
export class UpdateAgentPublicDto implements UpdateAgentPublic {
	declare config: UpdateAgentPublic['config'];

	declare baseConfigHash: UpdateAgentPublic['baseConfigHash'];

	declare customFields?: UpdateAgentPublic['customFields'];

	static schema = updateAgentPublicSchema;

	constructor(data: z.input<typeof updateAgentPublicObjectSchema>) {
		Object.assign(this, updateAgentPublicSchema.parse(data));
	}

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateAgentPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown) {
		return updateAgentPublicSchema.parse(data);
	}
}

export class CreateAgentTaskDto extends Z.class({
	name: agentTaskSchema.shape.name,
	objective: agentTaskSchema.shape.objective,
	cronExpression: agentTaskSchema.shape.cronExpression,
	timezone: agentTaskSchema.shape.timezone,
	// Seeds the config ref's enabled flag; the task body itself has no enabled.
	enabled: z.boolean().prefault(true),
}) {}

export class UpdateAgentTaskDto extends Z.class({
	name: agentTaskSchema.shape.name.optional(),
	objective: agentTaskSchema.shape.objective.optional(),
	cronExpression: agentTaskSchema.shape.cronExpression.optional(),
	// `null` explicitly resets the task to the instance timezone.
	timezone: agentTaskSchema.shape.timezone,
}) {}

const updateAgentSkillShape = {
	name: agentSkillShape.name.optional(),
	description: agentSkillShape.description.optional(),
	instructions: agentSkillShape.instructions.optional(),
	allowedTools: agentSkillShape.allowedTools.optional(),
	references: agentSkillShape.references.optional(),
	baseSkillHash: z.string().optional(),
};

const updateAgentSkillSchema = z.object(updateAgentSkillShape).strict();

const updateAttachedAgentSkillShape = {
	...updateAgentSkillShape,
	availableTo: agentSkillAvailabilitySchema.optional(),
};

const updateAttachedAgentSkillSchema = z.object(updateAttachedAgentSkillShape).strict();

export class CreateAgentSkillDto extends Z.class(createAgentSkillSchema.shape) {
	static override schema = createAgentSkillSchema;

	constructor(data: z.infer<typeof createAgentSkillSchema>) {
		super(createAgentSkillSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return createAgentSkillSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return createAgentSkillSchema.parse(data);
	}
}

export class UpdateAgentSkillDto extends Z.class(updateAgentSkillShape) {
	static override schema = updateAgentSkillSchema;

	constructor(data: z.infer<typeof updateAgentSkillSchema>) {
		super(updateAgentSkillSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return updateAgentSkillSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return updateAgentSkillSchema.parse(data);
	}
}

export class UpdateAttachedAgentSkillDto extends Z.class(updateAttachedAgentSkillShape) {
	static override schema = updateAttachedAgentSkillSchema;

	constructor(data: z.infer<typeof updateAttachedAgentSkillSchema>) {
		super(updateAttachedAgentSkillSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return updateAttachedAgentSkillSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return updateAttachedAgentSkillSchema.parse(data);
	}
}

export const agentChatAttachmentSchema = z.object({
	fileName: z.string().min(1).max(MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH),
	mimeType: z.string().min(1).max(MAX_AGENT_CHAT_ATTACHMENT_MIMETYPE_LENGTH),
	// Base64; cap sized so the decoded payload stays within the size limit.
	data: z
		.string()
		.min(1)
		.max(
			MAX_AGENT_CHAT_ATTACHMENT_BASE64_LENGTH,
			`Attachment exceeds ${MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB} MB limit`,
		),
});

export type AgentChatAttachmentPayload = z.infer<typeof agentChatAttachmentSchema>;

const agentChatMessageShape = {
	// `message` may be empty when at least one attachment is present
	// (attachment-only sends) — see the schema-level refinement below.
	message: z.string(),
	sessionId: z.string().min(1).optional(),
	messageId: z.guid().optional(),
	newSession: z.literal(true).optional(),
	attachments: z
		.array(agentChatAttachmentSchema)
		.max(MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE)
		.optional(),
	/**
	 * Per-message context from the client (for example the user's time zone).
	 * The Agents layer does not read it. A system agent's provider defines its
	 * shape and validates it. Project agents ignore it.
	 */
	clientContext: z.record(z.string(), z.unknown()).optional(),
	/**
	 * Only the preview chat has test runs. Every other surface accepts `live` and rejects
	 * `test`, so a message that asked for a test run fails instead of running live.
	 */
	mode: z.literal('live').optional(),
};

const agentPreviewChatMessageShape = {
	...agentChatMessageShape,
	/**
	 * `test` starts a test run (safe testing flag on). A chat that is already a test run
	 * stays one. Absent or `live` runs the draft against real services.
	 */
	mode: agentChatModeSchema.optional(),
	/**
	 * Test a schedule. The server sends the message as that task's scheduled run
	 * would, and runs the turn without background tasks. Needs `newSession`.
	 */
	testTaskId: z.string().min(1).optional(),
};

/** Rules that every chat message DTO applies on top of its shape. */
const hasMessageContent = {
	check: (value: { message: string; attachments?: unknown[] }) =>
		value.message.trim().length > 0 || (value.attachments?.length ?? 0) > 0,
	options: { message: 'Message text or at least one attachment is required', path: ['message'] },
};
const hasSessionForMessageId = {
	check: (value: { sessionId?: string; messageId?: string }) =>
		!value.messageId || !!value.sessionId,
	options: { message: 'A session ID is required with a message ID', path: ['sessionId'] },
};
const hasNewSessionForTestTaskId = {
	check: (value: { testTaskId?: string; newSession?: true }) =>
		!value.testTaskId || !!value.newSession,
	options: { message: 'A task test must start a new session', path: ['newSession'] },
};
// A scheduled run sends only the objective, so a test does too.
const hasOnlyObjectiveForTestTaskId = {
	check: (value: { testTaskId?: string; message: string; attachments?: unknown[] }) =>
		!value.testTaskId ||
		(value.message.trim().length > 0 && (value.attachments?.length ?? 0) === 0),
	options: { message: 'A task test sends only the schedule objective', path: ['message'] },
};

const agentChatMessageSchema = z
	.object(agentChatMessageShape)
	.refine(hasMessageContent.check, hasMessageContent.options)
	.refine(hasSessionForMessageId.check, hasSessionForMessageId.options);

const agentPreviewChatMessageSchema = z
	.object(agentPreviewChatMessageShape)
	.refine(hasMessageContent.check, hasMessageContent.options)
	.refine(hasSessionForMessageId.check, hasSessionForMessageId.options)
	.refine(hasNewSessionForTestTaskId.check, hasNewSessionForTestTaskId.options)
	.refine(hasOnlyObjectiveForTestTaskId.check, hasOnlyObjectiveForTestTaskId.options);

/**
 * A UUID in canonical lowercase form. Use it where an id becomes part of a
 * case-insensitive name: two ids that differ only in case must not map to the
 * same name.
 */
export const lowercaseUuidSchema = z
	.guid()
	.refine((value) => value === value.toLowerCase(), { error: 'The UUID must be lowercase' });

/**
 * Raised character limit for chat surfaces where users paste long,
 * externally-drafted prompts (agent builder, Assistant). The system agent
 * chat routes enforce it on the backend.
 */
export const EXTENDED_PROMPT_MAX_LENGTH = 25_000;

const systemAgentMessageSchema = z
	.string()
	.max(
		EXTENDED_PROMPT_MAX_LENGTH,
		`Message must be ${EXTENDED_PROMPT_MAX_LENGTH} characters or fewer`,
	);

/**
 * A system agent session ID is a lowercase UUID. System agents derive
 * resource names, such as sandbox names, from it.
 */
const systemAgentChatMessageShape = {
	...agentChatMessageShape,
	message: systemAgentMessageSchema,
	sessionId: lowercaseUuidSchema.optional(),
};

const systemAgentChatMessageSchema = z
	.object(systemAgentChatMessageShape)
	.refine(hasMessageContent.check, hasMessageContent.options)
	.refine(hasSessionForMessageId.check, hasSessionForMessageId.options);

/**
 * Validate via `parse`/`safeParse` (what the controller registry's `@Body`
 * middleware calls) — they apply the refined schema. The inherited `schema`
 * static cannot hold the refinement (a `ZodEffects` is not assignable to the
 * base class's `ZodObject`) and misses the text-or-attachment invariant.
 */
export class AgentChatMessageDto extends Z.class(agentChatMessageShape) {
	constructor(data: z.infer<typeof agentChatMessageSchema>) {
		super(agentChatMessageSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return agentChatMessageSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return agentChatMessageSchema.parse(data);
	}
}

/**
 * A message in the agent preview chat, the only surface with test runs. Same as
 * {@link AgentChatMessageDto}, but `mode` can be `test`. Validate via `parse`/`safeParse`,
 * for the same reason as `AgentChatMessageDto`.
 */
export class AgentPreviewChatMessageDto extends Z.class(agentPreviewChatMessageShape) {
	constructor(data: z.infer<typeof agentPreviewChatMessageSchema>) {
		super(agentPreviewChatMessageSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return agentPreviewChatMessageSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return agentPreviewChatMessageSchema.parse(data);
	}
}

/**
 * The chat message of a system agent. Same as {@link AgentChatMessageDto},
 * but the session ID must be a lowercase UUID and the message has a maximum
 * length. Validate via `parse`/`safeParse`, for the same reason as
 * `AgentChatMessageDto`.
 */
export class SystemAgentChatMessageDto extends Z.class(systemAgentChatMessageShape) {
	constructor(data: z.infer<typeof systemAgentChatMessageSchema>) {
		super(systemAgentChatMessageSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return systemAgentChatMessageSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return systemAgentChatMessageSchema.parse(data);
	}
}

export class AgentChatQueueUpdateDto extends Z.class({
	message: z.string(),
}) {}

/** Same as {@link AgentChatQueueUpdateDto}, with the system agent message limit. */
export class SystemAgentChatQueueUpdateDto extends Z.class({
	message: systemAgentMessageSchema,
}) {}

export class AgentChatQueueSteerDto extends Z.class({
	executionId: z.string().min(1).max(36),
}) {}

export class AgentChatQueueReorderDto extends Z.class({
	targetQueueId: z.string().regex(/^[1-9]\d*$/),
	expectedQueueIds: z.array(z.string().regex(/^[1-9]\d*$/)).min(2),
}) {}

/** Request body to replay held write actions from a test run against real services. */
export class AgentTestRunCommitRequestDto extends Z.class(agentTestRunCommitRequestSchema.shape) {}

export class AgentTaskApprovalDto extends Z.class({
	toolCallId: z.string().min(1),
	resumeData: z.unknown().optional(),
}) {}

/** Gives control of a background job's cloud browser back to the agent, with what the user did. */
export class CloudBrowserReturnControlDto extends Z.class({
	note: z.string().trim().max(2000).optional(),
	/** Save the login that the user made, when the session can save it. It is saved when the session ends. */
	shouldSaveLogin: z.boolean().optional(),
}) {}

export class AgentChatResumeDto extends Z.class({
	runId: z.string().min(1),
	toolCallId: z.string().min(1),
	// Deliberately untyped at this boundary: the possible resume shapes overlap
	// (e.g. credential's `{approved}` matches questions' `{approved, answers}`
	// and a non-discriminated union would parse against whichever member
	// matches first, silently stripping fields the "wrong" schema doesn't
	// know about). Each interactive tool validates its own resume payload via
	// `.resume(schema)`.
	resumeData: z.unknown().optional(),
}) {}

export class GenerateAgentTestScenariosDto extends Z.class({
	previousScenarios: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
}) {}

const agentConnectIntegrationShape = {
	type: z.string().min(1),
	credentialId: z.string(),
	/**
	 * Credential of the same type this channel takes over from. Swapping in one
	 * request keeps the agent from ever holding two live channels or none.
	 */
	replaces: z.object({ credentialId: z.string() }).optional(),
	/** Channel actions that need approval before they run. */
	approval: AgentApprovalSchema.optional(),
};

/**
 * Channels whose own config check decides whether the entry holds a
 * credential: n8n Chat never does, and a webhook does only for some
 * authentications.
 */
const CREDENTIAL_OPTIONAL_TYPES: ReadonlySet<string> = new Set([
	N8N_CHAT_INTEGRATION_TYPE,
	WEBHOOK_INTEGRATION_TYPE,
]);

/**
 * Envelope check for the connect body. The channel itself is validated against
 * the per-platform integration schema, which is where `settings` is checked.
 */
const agentConnectIntegrationSchema = z
	.object(agentConnectIntegrationShape)
	.refine(
		({ type, credentialId, replaces }) =>
			CREDENTIAL_OPTIONAL_TYPES.has(type) || (credentialId !== '' && replaces?.credentialId !== ''),
		{ error: 'credentialId is required for this channel', path: ['credentialId'] },
	);

export class AgentConnectIntegrationDto extends Z.class(agentConnectIntegrationShape) {
	constructor(data: z.infer<typeof agentConnectIntegrationSchema>) {
		super(agentConnectIntegrationSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return agentConnectIntegrationSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return agentConnectIntegrationSchema.parse(data);
	}
}

/**
 * The package is downloaded in the setup before the channel is connected, so
 * the settings it must reflect exist only in the open form. Without them the
 * first zip would ship the defaults whatever the user chose.
 */
export class AgentTeamsPackageDto extends Z.class({
	credentialId: z.string().min(1).optional(),
	settings: AgentTeamsSettingsSchema.optional(),
}) {}

/**
 * Reaches Microsoft inside a URL path, so the shape is checked here rather than
 * escaped at each use: Microsoft issues these as GUIDs, and nothing else is a
 * legitimate value.
 */
const microsoftId = z.guid();

/** Names the Microsoft sign-in the Entra app is registered with. */
export class AgentTeamsProvisionAppDto extends Z.class({
	managerCredentialId: z.string().min(1),
}) {}

/**
 * The Entra app the bot signs for is named explicitly because the bot is
 * created before the channel is connected, so the agent holds no credential yet.
 */
export class AgentTeamsProvisionBotDto extends Z.class({
	managerCredentialId: z.string().min(1),
	credentialId: z.string().min(1),
	subscriptionId: microsoftId,
}) {}

export class AgentTeamsPublishDto extends Z.class({
	managerCredentialId: z.string().min(1),
	credentialId: z.string().min(1),
	settings: AgentTeamsSettingsSchema.optional(),
}) {}

export class AgentDisconnectIntegrationDto extends Z.class({
	type: z.string().min(1),
	// Empty string targets a draft integration entry (`credentialId: ''`).
	credentialId: z.string(),
	deleteExternalResource: z.boolean().optional(),
}) {}

const agentVersionMetadataShape = {
	name: workflowVersionNameSchema.unwrap().trim().nullable().optional(),
	description: workflowVersionDescriptionSchema.nullable(),
};

export class UpdateAgentVersionDto extends Z.class(agentVersionMetadataShape) {}

export class PublishAgentDto extends Z.class({
	...agentVersionMetadataShape,
	versionId: z.string().min(1).optional(),
	/** The draft shown before confirmation. Omit when publishing a saved version. */
	draft: z
		.object({
			versionId: z.string().min(1),
			skillVersions: z.record(z.string(), z.number().int().positive()),
		})
		.optional(),
}) {}

export class RevertAgentToVersionDto extends Z.class({
	versionId: z.string().min(1),
}) {}

export class TestAgentVectorStoreDto extends Z.class({
	vectorStore: AgentVectorStoreConfigSchema,
}) {}

export interface VectorStoreTestResult {
	success: boolean;
	message?: string;
	warning?: string;
}

export class AgentChatCancelDto extends Z.class({
	scope: z.enum(['foreground', 'all']).optional(),
}) {}

export class AgentTaskCancellationDto extends Z.class({
	planId: z.guid().toLowerCase().nullable(),
}) {}

/** Request body to reset the simulated world of one test chat. */
export class AgentTestRunResetDto extends Z.class({
	sessionId: z.string().trim().min(1),
}) {}

/** The test chat whose world fills a node setting list. Absent before the chat has a world. */
const testWorldChatShape = { testChatId: z.string().trim().min(1).optional() };

/** Request body for the items of a dropdown of a node tool, from the world of a test chat. */
export class AgentTestWorldOptionsRequestDto extends OptionsRequestDto.extend(testWorldChatShape) {}

/** Request body for the results of a resource locator of a node tool, from a test world. */
export class AgentTestWorldResourceLocatorRequestDto extends ResourceLocatorRequestDto.extend(
	testWorldChatShape,
) {}

/** Request body for the fields of a resource mapper of a node tool, from a test world. */
export class AgentTestWorldResourceMapperFieldsRequestDto extends ResourceMapperFieldsRequestDto.extend(
	testWorldChatShape,
) {}

export class AgentHitlOptionsQueryDto extends Z.class(AgentHitlOptionsQuerySchema.shape) {}

export class AgentSlackAccessOptionsQueryDto extends Z.class(
	AgentHitlOptionsQuerySchema.pick({ credentialId: true, query: true, cursor: true }).shape,
) {}

const wakeupTimerMetadataSchema = z.record(z.string(), z.unknown());
// The pattern lets an impossible offset such as `+25:00` through, so the parse is checked too.
const wakeupDatetimeSchema = isoDateTime({ offset: true }).refine(
	(value) => !Number.isNaN(Date.parse(value)),
	'Invalid ISO-8601 datetime',
);

export class CreateAgentWakeupTimerDto extends Z.class({
	wakeAt: wakeupDatetimeSchema,
	reason: z.string().trim().min(1).max(1000),
	mode: z.enum(['same_session', 'new_session']).optional(),
	threadId: z.string().min(1).max(128).nullable().optional(),
	metadata: wakeupTimerMetadataSchema.nullable().optional(),
}) {}

export class UpdateAgentWakeupTimerDto extends Z.class({
	wakeAt: wakeupDatetimeSchema.optional(),
	reason: z.string().trim().min(1).max(1000).optional(),
	metadata: wakeupTimerMetadataSchema.nullable().optional(),
}) {}

export class ListAgentWakeupTimersQueryDto extends Z.class({
	agentId: z.string().min(1).max(36).optional(),
	threadId: z.string().min(1).max(128).optional(),
	status: z.enum(['pending', 'fired', 'cancelled', 'all']).optional(),
	from: wakeupDatetimeSchema.optional(),
	to: wakeupDatetimeSchema.optional(),
	limit: z
		.string()
		.regex(/^\d+$/, 'Param `limit` must be a positive integer')
		.transform(Number)
		.refine((limit) => limit >= 1 && limit <= 200, {
			error: 'Param `limit` must be between 1 and 200',
		})
		.optional(),
}) {}
