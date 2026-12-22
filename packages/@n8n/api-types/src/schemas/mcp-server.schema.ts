import type { Scope } from '@n8n/permissions';
import { isRecord } from '@n8n/utils/is-record';
import { jsonSizeExceeds } from '@n8n/utils/json/json-size-exceeds';
import { z } from 'zod';
import { isoDateTime } from './iso-date-time.schema';

import {
	AgentPersonalisationConfigSchema,
	NodeConfigSchema,
} from '../agents/agent-json-config.schema';
import { jsonValueSchema } from './json-value.schema';
import { projectTypeSchema } from './project.schema';

/**
 * Per-instance PostHog flag for custom MCP servers, with the variants `control` and `test`.
 * Only `test` turns the feature on. Force it with `N8N_FEATURE_FLAG_OVERRIDES`.
 */
export const CUSTOM_MCP_SERVERS_FLAG = '155_custom_mcp_servers';
export const CUSTOM_MCP_SERVERS_FLAG_VARIANT = 'test';

export const MCP_SERVER_NAME_MAX_LENGTH = 128;
export const MCP_SERVER_SLUG_MAX_LENGTH = 64;
export const MCP_SERVER_DESCRIPTION_MAX_LENGTH = 2000;
export const MCP_SERVER_TOOL_NAME_MAX_LENGTH = 64;
export const MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH = 2000;
export const MCP_SERVER_TOOL_INPUT_DESCRIPTION_MAX_LENGTH = 1000;
/** The largest fixed input value, in bytes of JSON. n8n parses it on every list and call. */
export const MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES = 16_384;
/** The deepest nesting of arrays and objects in a fixed input value. */
export const MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH = 32;
/** The most input settings that one tool update can carry. */
export const MCP_SERVER_TOOL_INPUTS_MAX_COUNT = 200;
/** The most skills that one server holds. Claude Code loads at most 100 skills from a server. */
export const MCP_SERVER_SKILLS_MAX_COUNT = 100;

export const mcpServerNameSchema = z.string().trim().min(1).max(MCP_SERVER_NAME_MAX_LENGTH);

/** Path segment of the server URL `/mcp-servers/<slug>`. */
export const mcpServerSlugSchema = z
	.string()
	.trim()
	.min(1)
	.max(MCP_SERVER_SLUG_MAX_LENGTH)
	.regex(
		/^[a-z0-9]+(-[a-z0-9]+)*$/,
		'Use lowercase letters, numbers, and single hyphens between them.',
	);

/**
 * The slug while the builder types it: lowercase letters, digits, and single dashes. A dash at
 * the end stays, so that the builder can type the next word.
 */
export function mcpServerSlugInput(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.slice(0, MCP_SERVER_SLUG_MAX_LENGTH);
}

/** The slug that n8n makes from a server name. It is empty when the name has no letter or digit. */
export function mcpServerSlugFromName(name: string): string {
	return mcpServerSlugInput(name).replace(/-+$/, '');
}

/** Clients get the description as the MCP instructions. */
export const mcpServerDescriptionSchema = z.string().trim().max(MCP_SERVER_DESCRIPTION_MAX_LENGTH);

/**
 * The tools that read the skills of a server, for a client without the MCP skills extension.
 * A tool of the server cannot take these names.
 */
export const MCP_SERVER_SKILL_TOOL_NAMES = { list: 'list_skills', read: 'read_skill' } as const;
/**
 * The tools that read the files of a server, for a client that does not read MCP resources.
 * A tool of the server cannot take these names.
 */
export const MCP_SERVER_RESOURCE_TOOL_NAMES = {
	list: 'list_resources',
	read: 'read_resource',
} as const;
const reservedToolNames: ReadonlySet<string> = new Set([
	...Object.values(MCP_SERVER_SKILL_TOOL_NAMES),
	...Object.values(MCP_SERVER_RESOURCE_TOOL_NAMES),
]);

/** A file that a builder uploaded to a server. The server serves it to AI clients. */
export interface McpServerFileDto {
	id: string;
	fileName: string;
	mimeType: string;
	/** The size of the upload. A PDF is served as its extracted text, which is smaller. */
	fileSizeBytes: number;
	createdAt: string;
}

export function isReservedMcpServerToolName(name: string): boolean {
	return reservedToolNames.has(name);
}

export const mcpServerToolNameSchema = z
	.string()
	.min(1)
	.max(MCP_SERVER_TOOL_NAME_MAX_LENGTH)
	.regex(/^[a-z0-9_]+$/, 'Use lowercase letters, numbers, and underscores.')
	.refine(
		(name) => !isReservedMcpServerToolName(name),
		'The server uses this name for its skills or files.',
	);

const FALLBACK_MCP_SERVER_TOOL_NAME = 'tool';

function trimUnderscores(value: string): string {
	return value.replace(/^_+|_+$/g, '');
}

/**
 * The default tool name of a workflow or agent: lowercase letters, digits, and `_`, at most
 * 64 characters. Accents fall away, so "Créer" becomes "creer".
 */
export function mcpServerToolNameFromTitle(title: string): string {
	const name = title
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_');
	const trimmed = trimUnderscores(trimUnderscores(name).slice(0, MCP_SERVER_TOOL_NAME_MAX_LENGTH));
	return trimmed || FALLBACK_MCP_SERVER_TOOL_NAME;
}

/** Adds `_2`, `_3`, and so on, when the server already has the name or the name is reserved. */
export function uniqueMcpServerToolName(name: string, taken: ReadonlySet<string>): string {
	const isTaken = (candidate: string) =>
		taken.has(candidate) || isReservedMcpServerToolName(candidate);
	if (!isTaken(name)) return name;
	for (let n = 2; ; n++) {
		const suffix = `_${n}`;
		const candidate = `${name.slice(0, MCP_SERVER_TOOL_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
		if (!isTaken(candidate)) return candidate;
	}
}

export const mcpServerToolDescriptionSchema = z
	.string()
	.trim()
	.max(MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH);

/** AI clients read the description of an input to choose its value. */
export const mcpServerToolInputDescriptionSchema = z
	.string()
	.trim()
	.max(MCP_SERVER_TOOL_INPUT_DESCRIPTION_MAX_LENGTH);

/** How one trigger input of a workflow tool gets its value: filled by the AI, or fixed by the builder. */
export const mcpServerToolInputModeSchema = z.enum(['ai', 'fixed']);
export type McpServerToolInputMode = z.infer<typeof mcpServerToolInputModeSchema>;

/** Settings of a trigger input filled by the AI client. `mode` defaults to `'ai'` for older rows. */
export const mcpServerToolAiInputSettingsSchema = z
	.object({
		mode: z.literal('ai').prefault('ai'),
		description: mcpServerToolInputDescriptionSchema,
		required: z.boolean(),
	})
	.strict();
export type McpServerToolAiInputSettings = z.infer<typeof mcpServerToolAiInputSettingsSchema>;

/** Whether arrays and objects nest deeper than `maxDepth`. It does not recurse, so any depth is safe. */
function jsonDepthExceeds(value: unknown, maxDepth: number): boolean {
	const stack: Array<[unknown, number]> = [[value, 0]];
	while (stack.length > 0) {
		const [current, depth] = stack.pop()!;
		const children = Array.isArray(current)
			? current
			: isRecord(current)
				? Object.values(current)
				: null;
		if (!children) continue;
		if (depth + 1 > maxDepth) return true;
		for (const child of children) stack.push([child, depth + 1]);
	}
	return false;
}

/**
 * A fixed input value. The size and depth checks run first, so the recursive JSON schema never
 * gets a value that is deep enough to overflow the stack.
 */
const mcpServerToolFixedValueSchema = z
	.unknown()
	.superRefine((value, ctx) => {
		if (jsonDepthExceeds(value, MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH)) {
			ctx.addIssue({
				code: 'custom',
				message: `A fixed value can nest at most ${MCP_SERVER_TOOL_FIXED_VALUE_MAX_DEPTH} levels deep.`,
				fatal: true,
			});
			return;
		}
		if (jsonSizeExceeds(value, MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES)) {
			ctx.addIssue({
				code: 'custom',
				message: `A fixed value can be at most ${MCP_SERVER_TOOL_FIXED_VALUE_MAX_BYTES} bytes as JSON.`,
				fatal: true,
			});
		}
	})
	.pipe(jsonValueSchema);

/** Settings of a trigger input pinned to a fixed value. AI clients do not see this input. */
export const mcpServerToolFixedInputSettingsSchema = z
	.object({
		mode: z.literal('fixed'),
		value: mcpServerToolFixedValueSchema,
	})
	.strict();
export type McpServerToolFixedInputSettings = z.infer<typeof mcpServerToolFixedInputSettingsSchema>;
export type McpServerToolFixedInputValue = McpServerToolFixedInputSettings['value'];

/** The settings of one trigger input of a workflow tool. */
export const mcpServerToolInputSettingsSchema = z.union([
	mcpServerToolAiInputSettingsSchema,
	mcpServerToolFixedInputSettingsSchema,
]);
export type McpServerToolInputSettings = z.infer<typeof mcpServerToolInputSettingsSchema>;

/**
 * Reads a stored entry of `toolData`. Unlike the strict request schema, it drops keys that this
 * build does not know, so a row that a later build wrote keeps its fixed value after a rollback.
 */
export const mcpServerToolStoredInputSettingsSchema = z.union([
	mcpServerToolAiInputSettingsSchema.strip(),
	mcpServerToolFixedInputSettingsSchema.strip(),
]);

export const mcpServerToolKindSchema = z.enum(['workflow', 'node', 'agent', 'skill']);
export type McpServerToolKind = z.infer<typeof mcpServerToolKindSchema>;

/** Who wrote the tool text. The UI does not show it. It is kept for the analysis of AI drafts. */
export const mcpServerToolDraftSourceSchema = z.enum(['ai', 'defaults', 'edited']);
export type McpServerToolDraftSource = z.infer<typeof mcpServerToolDraftSourceSchema>;

/**
 * The fields that one "Generate" button writes again. `inputDescription` writes the description
 * of one trigger input.
 */
export const mcpServerToolDraftFieldSchema = z.enum([
	'toolName',
	'description',
	'inputDescription',
]);
export type McpServerToolDraftField = z.infer<typeof mcpServerToolDraftFieldSchema>;

/**
 * Why a workflow cannot be a tool. `incompatible_nodes`: the trigger reaches a node that cannot
 * run as a tool, for example a Form node.
 */
export const mcpServerWorkflowUnavailableReasonSchema = z.enum([
	'not_published',
	'missing_trigger',
	'incompatible_nodes',
	'caller_policy',
]);
export type McpServerWorkflowUnavailableReason = z.infer<
	typeof mcpServerWorkflowUnavailableReasonSchema
>;

export const mcpServerToolCandidateReasonSchema = z.enum([
	...mcpServerWorkflowUnavailableReasonSchema.options,
	'already_added',
]);
export type McpServerToolCandidateReason = z.infer<typeof mcpServerToolCandidateReasonSchema>;

export const mcpServerAgentUnavailableReasonSchema = z.enum(['not_published', 'needs_approval']);
export type McpServerAgentUnavailableReason = z.infer<typeof mcpServerAgentUnavailableReasonSchema>;

export const mcpServerAgentToolCandidateReasonSchema = z.enum([
	...mcpServerAgentUnavailableReasonSchema.options,
	'already_added',
]);

/**
 * Why a tool is broken. A broken tool stays in the list, and a call returns the reason.
 * `moved`: the workflow still exists, but another project owns it now.
 * `invalid_fixed_value`: a fixed input value no longer matches the type of the trigger input.
 */
export const mcpServerToolBrokenReasonSchema = z.enum([
	...mcpServerWorkflowUnavailableReasonSchema.options,
	'needs_approval',
	'agents_disabled',
	'deleted',
	'moved',
	'invalid_fixed_value',
	'node_unavailable',
	'credential_unavailable',
]);
export type McpServerToolBrokenReason = z.infer<typeof mcpServerToolBrokenReasonSchema>;

/** The `consentType` hint of a server, so the consent page uses the wording for a server. */
export const MCP_SERVER_CONSENT_TYPE = 'mcp-server';

/**
 * Why a person cannot connect to a server, for the refusal screen after sign-in:
 * - `not_member`: the person has no role in the project of the server.
 * - `no_connect_scope`: the role of the person in the project cannot connect.
 * - `blocked`: a builder blocked the person on this server.
 * - `no_preview_access`: the role of the person cannot use the test URL (the preview).
 */
export const mcpServerConnectRefusalSchema = z.enum([
	'not_member',
	'no_connect_scope',
	'blocked',
	'no_preview_access',
]);
export type McpServerConnectRefusal = z.infer<typeof mcpServerConnectRefusalSchema>;

/**
 * The URL of a server that a client uses:
 * - `published`: the server URL (the UI calls it "Production URL"). It serves the published version.
 * - `preview`: `<server URL>/preview` (the UI calls it "Test URL"). It serves the draft.
 */
export const mcpServerUrlTargetSchema = z.enum(['published', 'preview']);
export type McpServerUrlTarget = z.infer<typeof mcpServerUrlTargetSchema>;

/**
 * The id of a server version. A write sends the draft version id that the client last saw, and
 * n8n refuses the write with 409 when the draft moved since.
 */
export const mcpServerDraftVersionIdSchema = z.guid();

const appToolIds = z.array(z.guid()).max(100);
/** A host name, such as `cdn.example.com` or `*.example.com`. It goes into the CSP of the app. */
const imageDomainSchema = z
	.string()
	.max(253)
	.regex(
		/^(\*\.)?([a-z0-9-]+\.)+[a-z][a-z0-9-]+$/,
		'Use a lowercase domain without https:// or a path, such as cdn.example.com or *.example.com.',
	);
export const MCP_SERVER_APP_HTML_MAX_LENGTH = 100_000;
export const mcpServerAppSchema = z.strictObject({
	id: mcpServerSlugSchema,
	name: mcpServerNameSchema,
	html: z.string().trim().min(1).max(MCP_SERVER_APP_HTML_MAX_LENGTH),
	entryToolIds: appToolIds.min(1),
	appOnlyToolIds: appToolIds,
	sharedToolIds: appToolIds,
	samples: z.record(mcpServerToolNameSchema, z.record(z.string(), z.unknown())),
	/** The domains that the app can load images from, over HTTPS. All other network access is blocked. */
	imageDomains: z.array(imageDomainSchema).max(10).optional(),
});
export type McpServerApp = z.infer<typeof mcpServerAppSchema>;

// A tool can open only one view. Its visibility is the same for all apps on the server.
export const mcpServerAppsSchema = z
	.array(mcpServerAppSchema)
	.max(20)
	.refine((apps) => {
		const entries = apps.flatMap((app) => app.entryToolIds);
		const model = new Set([...entries, ...apps.flatMap((app) => app.sharedToolIds)]);
		return (
			new Set(apps.map((app) => app.id)).size === apps.length &&
			new Set(entries).size === entries.length &&
			apps.every((app) => {
				const ids = [...app.entryToolIds, ...app.appOnlyToolIds, ...app.sharedToolIds];
				return new Set(ids).size === ids.length && !app.appOnlyToolIds.some((id) => model.has(id));
			})
		);
	}, 'Use unique app IDs, one app per entry tool, and consistent tool visibility.')
	.refine(
		(apps) => !jsonSizeExceeds(apps, 512_000),
		'The apps of one server can use at most 512,000 bytes.',
	);

const appAccess = z.object({
	entry: z.array(z.string()),
	appOnly: z.array(z.string()),
	shared: z.array(z.string()),
	imageDomains: z.array(z.string()).optional(),
});
const mcpServerAppChangeSchema = z.object({
	id: z.string(),
	name: z.string(),
	change: z.enum(['added', 'changed', 'removed']),
	sourceChanged: z.boolean().optional(),
	samplesChanged: z.boolean().optional(),
	before: appAccess.optional(),
	after: appAccess.optional(),
});
export type McpServerAppChange = z.infer<typeof mcpServerAppChangeSchema>;

export const MCP_SERVER_VERSION_NAME_MAX_LENGTH = 128;
export const MCP_SERVER_VERSION_DESCRIPTION_MAX_LENGTH = 2000;

const historyEntry = z.object({
	// eslint-disable-next-line id-denylist -- The version number, not the row ID.
	number: z.number().int().positive().nullable(),
	labelName: z.string().nullable(),
	author: z.string().nullable(),
	createdAt: isoDateTime(),
});

export const mcpServerVersionSchema = historyEntry.extend({
	id: mcpServerDraftVersionIdSchema,
	labelDescription: z.string().nullable(),
	isDraft: z.boolean(),
	isPublished: z.boolean(),
});
export type McpServerVersionResponse = z.infer<typeof mcpServerVersionSchema>;

export const mcpServerPublishEventSchema = historyEntry.extend({
	id: z.number().int(),
	versionId: mcpServerDraftVersionIdSchema,
	event: z.enum(['published', 'unpublished']),
});
export type McpServerPublishEventResponse = z.infer<typeof mcpServerPublishEventSchema>;

/**
 * The publish state of a server. `published`: the server URL serves a version. `hasPendingChanges`:
 * the draft differs from the published version. A new version of a workflow or an agent of a tool
 * does not set it, because a tool follows the current version of its workflow or agent.
 */
export const mcpServerPublishStateSchema = z.object({
	status: z.enum(['unpublished', 'published']),
	hasPendingChanges: z.boolean(),
	publishedVersionNumber: z.number().int().positive().nullable(),
	draftVersionId: mcpServerDraftVersionIdSchema,
});
export type McpServerPublishState = z.infer<typeof mcpServerPublishStateSchema>;

export const mcpServerSchema = z.object({
	id: z.guid(),
	projectId: z.string(),
	/** The owner project. The UI names it where it says who can connect. */
	project: z.object({ name: z.string(), type: projectTypeSchema }),
	name: mcpServerNameSchema,
	/** The slug of the draft. The server URL uses it only after the next publish. */
	slug: mcpServerSlugSchema,
	/** The slug of the published version, which the server URL serves now. `null` when not published. */
	publishedSlug: mcpServerSlugSchema.nullable(),
	description: z.string(),
	/** The version that the editor shows. Each save moves it. */
	draftVersionId: mcpServerDraftVersionIdSchema,
	publishState: mcpServerPublishStateSchema,
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});
export type McpServerResponse = z.infer<typeof mcpServerSchema>;

/**
 * One server in the list, with the number of its items, of its files, and of the people with an
 * active connection. All three are `null` when the user can list the servers of the project but
 * cannot read them. The items come from the detail route.
 */
export const mcpServerListItemSchema = mcpServerSchema.extend({
	toolCount: z.number().int().nonnegative().nullable(),
	fileCount: z.number().int().nonnegative().nullable(),
	connectionCount: z.number().int().nonnegative().nullable(),
});
export type McpServerListItem = z.infer<typeof mcpServerListItemSchema>;

/**
 * The share page of a server, for anyone with the link. `projectName` names who can connect: the
 * team project, or the owner of a personal project. It is `null` for an owner with no name.
 */
export const mcpServerSharePublicSchema = z.object({
	id: z.guid(),
	slug: mcpServerSlugSchema,
	name: z.string(),
	serverUrl: z.string(),
	projectName: z.string().nullable(),
	projectType: projectTypeSchema,
	canConnect: z.literal(false),
});
export type McpServerSharePublic = z.infer<typeof mcpServerSharePublicSchema>;

/** The share page for a signed-in person who can connect. Broken tools are not in the list. */
export const mcpServerShareDetailSchema = mcpServerSharePublicSchema.extend({
	canConnect: z.literal(true),
	description: z.string(),
	tools: z.array(z.object({ toolName: z.string(), description: z.string() })),
});
export type McpServerShareDetail = z.infer<typeof mcpServerShareDetailSchema>;

export const mcpServerShareSchema = z.discriminatedUnion('canConnect', [
	mcpServerSharePublicSchema,
	mcpServerShareDetailSchema,
]);
export type McpServerShare = z.infer<typeof mcpServerShareSchema>;

/** `reserved`: a deleted server used the slug, or a server moved away from it. Its URL never points to another server. */
export const mcpServerSlugAvailabilitySchema = z.object({
	available: z.boolean(),
	reason: z.enum(['taken', 'reserved']).nullable(),
});
export type McpServerSlugAvailability = z.infer<typeof mcpServerSlugAvailabilitySchema>;

/**
 * One item of a server. For a skill, `targetId` is the skill id, and `toolName` and `description`
 * are the name and the description of the skill. A skill keeps its own text.
 */
export const mcpServerToolSchema = z.object({
	id: z.guid(),
	serverId: z.guid(),
	kind: mcpServerToolKindSchema,
	targetId: z.string().nullable(),
	toolName: z.string(),
	description: z.string(),
	draftSource: mcpServerToolDraftSourceSchema,
	position: z.number().int(),
	brokenReason: mcpServerToolBrokenReasonSchema.nullable(),
	/** How the tool differs from the published version. `null` when it does not differ. */
	unpublishedChange: z.enum(['added', 'changed']).nullable(),
	nodeName: z.string().optional(),
	nodeType: z.string().optional(),
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});
export type McpServerToolResponse = z.infer<typeof mcpServerToolSchema>;

/** A field of the server in the published version and in the draft. `published` is `null` before the first publish. */
const mcpServerChangesetFieldSchema = z.object({
	published: z.string().nullable(),
	draft: z.string(),
});

/**
 * One capability that the draft adds, removes, or changes. `key` stays the same across versions.
 * `changed`: the name, the description, the inputs, or the target differ.
 * `previousName` is the name in the published version, `null` for an added capability.
 */
export const mcpServerChangesetCapabilitySchema = z.object({
	key: z.guid(),
	kind: mcpServerToolKindSchema,
	name: z.string(),
	previousName: z.string().nullable(),
	change: z.enum(['added', 'removed', 'changed']),
});
export type McpServerChangesetCapability = z.infer<typeof mcpServerChangesetCapabilitySchema>;

/**
 * A workflow or an agent of a draft tool that blocks the publish. `not_published`: it has no
 * published version. `cannot_be_called`: another reason makes the tool broken.
 */
const mcpServerToolBlockerSchema = z.object({
	toolKey: z.guid(),
	toolName: z.string(),
	kind: z.enum(['workflow', 'agent']),
	targetId: z.string(),
	targetName: z.string().nullable(),
	reason: z.enum(['not_published', 'cannot_be_called']),
	brokenReason: mcpServerToolBrokenReasonSchema,
});
export type McpServerToolBlocker = z.infer<typeof mcpServerToolBlockerSchema>;

/** An app that calls a tool that the server does not have, or that apps cannot use. */
const mcpServerAppBlockerSchema = z.object({
	kind: z.literal('app'),
	reason: z.literal('unavailable_tool'),
	appId: z.string(),
	appName: z.string(),
	toolName: z.string(),
});

export const mcpServerPublishBlockerSchema = z.discriminatedUnion('kind', [
	mcpServerToolBlockerSchema,
	mcpServerAppBlockerSchema,
]);
export type McpServerPublishBlocker = z.infer<typeof mcpServerPublishBlockerSchema>;

/**
 * The difference between the draft and the published version. Unchanged capabilities are not in
 * the list. Before the first publish, every capability of the draft is `added`.
 */
export const mcpServerChangesetSchema = z.object({
	appChanges: z.array(mcpServerAppChangeSchema).optional(),
	/** The names of the tools that the publish hides from the model, or shows to it again. */
	modelVisibility: z.object({ hidden: z.array(z.string()), shown: z.array(z.string()) }).optional(),
	draftVersionId: mcpServerDraftVersionIdSchema,
	publishedVersionNumber: z.number().int().positive().nullable(),
	name: mcpServerChangesetFieldSchema,
	slug: mcpServerChangesetFieldSchema,
	description: mcpServerChangesetFieldSchema,
	capabilities: z.array(mcpServerChangesetCapabilitySchema),
	blockers: z.array(mcpServerPublishBlockerSchema),
});
export type McpServerChangeset = z.infer<typeof mcpServerChangesetSchema>;

export const mcpServerToolFieldTypeSchema = z.enum([
	'string',
	'number',
	'boolean',
	'array',
	'object',
	'any',
]);
export type McpServerToolFieldType = z.infer<typeof mcpServerToolFieldTypeSchema>;

function hasOnlyFiniteJsonValues(value: unknown): boolean {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
	if (typeof value === 'number') return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(hasOnlyFiniteJsonValues);
	if (isRecord(value)) return Object.values(value).every(hasOnlyFiniteJsonValues);
	return false;
}

/**
 * Whether a fixed value matches the declared trigger input type. `null` is allowed for any type.
 * Numbers must be finite at every depth, because JSON has no `Infinity` and `NaN`. The editor
 * and the API both use this check.
 */
export function isValidFixedInputValue(
	value: unknown,
	type: McpServerToolFieldType,
): value is McpServerToolFixedInputValue {
	if (value === null) return true;
	switch (type) {
		case 'string':
			return typeof value === 'string';
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'boolean':
			return typeof value === 'boolean';
		case 'array':
			return Array.isArray(value) && value.every(hasOnlyFiniteJsonValues);
		case 'object':
			return isRecord(value) && Object.values(value).every(hasOnlyFiniteJsonValues);
		case 'any':
			return hasOnlyFiniteJsonValues(value);
	}
}

export const mcpServerToolFieldSchema = z.object({
	name: z.string(),
	type: mcpServerToolFieldTypeSchema,
	/** The text of a trigger input in the workflow, when the name differs from it (a Form field label). */
	label: z.string().optional(),
});
export type McpServerToolField = z.infer<typeof mcpServerToolFieldSchema>;

/** One trigger input of a workflow tool, with its settings. Without settings, it defaults to optional AI mode. */
export const mcpServerToolInputFieldSchema = z.discriminatedUnion('mode', [
	mcpServerToolFieldSchema.extend({
		mode: z.literal('ai'),
		description: mcpServerToolInputDescriptionSchema,
		required: z.boolean(),
	}),
	mcpServerToolFieldSchema.extend({
		mode: z.literal('fixed'),
		value: jsonValueSchema,
	}),
]);
export type McpServerToolInputField = z.infer<typeof mcpServerToolInputFieldSchema>;

/** Who owns a skill: the project of the server, or the instance. */
export const mcpServerSkillScopeSchema = z.enum(['project', 'instance']);
export type McpServerSkillScope = z.infer<typeof mcpServerSkillScopeSchema>;

/** The content of a skill for the read-only skill dialog: the latest saved version. */
export const mcpServerSkillContentSchema = z.object({
	skillId: z.string(),
	name: z.string(),
	description: z.string(),
	instructions: z.string(),
	scope: mcpServerSkillScopeSchema,
	/** The paths of the reference files. */
	files: z.array(z.string()),
});
export type McpServerSkillContent = z.infer<typeof mcpServerSkillContentSchema>;

/**
 * Full details for one tool modal: the tool itself, the source name (for example the workflow
 * name), its declared trigger inputs with their settings, and the output fields of its last
 * successful execution.
 * `outputs` is `null` when no readable successful execution exists.
 */
/** The node of a node tool. `name` is the node name, which the tool name comes from. */
export const mcpServerNodeToolSchema = NodeConfigSchema.extend({
	name: z.string().trim().min(1).max(MCP_SERVER_NAME_MAX_LENGTH),
}).strict();
export type McpServerNodeTool = z.infer<typeof mcpServerNodeToolSchema>;

export const MCP_SERVER_HTTP_REQUEST_NODE_TYPES: readonly string[] = [
	'n8n-nodes-base.httpRequest',
	'n8n-nodes-base.httpRequestTool',
];

export function isMcpServerNodeToolUrlExpression(nodeType: string, url: unknown): boolean {
	return (
		MCP_SERVER_HTTP_REQUEST_NODE_TYPES.includes(nodeType) &&
		typeof url === 'string' &&
		url.startsWith('=')
	);
}

export function isMcpServerNodeToolVariableRoute(nodeType: string, options: unknown): boolean {
	if (!MCP_SERVER_HTTP_REQUEST_NODE_TYPES.includes(nodeType) || !isRecord(options)) return false;
	const pagination = isRecord(options.pagination) ? options.pagination.pagination : undefined;
	return (
		(typeof options.proxy === 'string' && options.proxy.startsWith('=')) ||
		(isRecord(pagination) && pagination.paginationMode === 'responseContainsNextURL')
	);
}

export const mcpServerToolDetailSchema = mcpServerToolSchema.extend({
	sourceName: z.string().nullable(),
	inputs: z.array(mcpServerToolInputFieldSchema),
	outputs: z.array(mcpServerToolFieldSchema).nullable(),
	/**
	 * The first rows of the last successful run, in the shape that an app gets. Only for a workflow
	 * tool, and only when the user can see the data of that run.
	 */
	lastResult: z.record(z.string(), z.unknown()).optional(),
	/** Only for a skill that the server can serve. */
	skill: mcpServerSkillContentSchema.optional(),
	node: mcpServerNodeToolSchema.nullable().optional(),
});
export type McpServerToolDetailResponse = z.infer<typeof mcpServerToolDetailSchema>;

export const mcpServerDetailSchema = mcpServerSchema.extend({
	apps: mcpServerAppsSchema.optional(),
	tools: z.array(mcpServerToolSchema),
	/**
	 * Whether the n8n Assistant can write tool drafts for the user. Without it, the tool keeps the
	 * workflow name and description, and the UI hides the "Generate" buttons.
	 */
	toolDraftsAvailable: z.boolean(),
});
export type McpServerDetailResponse = z.infer<typeof mcpServerDetailSchema>;

/**
 * The answer of a draft call. `not_available`: the n8n Assistant is off or has no model, so the
 * tool keeps its text. `inputDescriptions` has the drafted description of each input, by input
 * name: every input for the draft after an add, one input for `field: 'inputDescription'`.
 */
export const mcpServerToolDraftResponseSchema = z.object({
	status: z.enum(['drafted', 'not_available']),
	tool: mcpServerToolSchema,
	inputDescriptions: z.record(z.string(), z.string()).optional(),
});
export type McpServerToolDraftResponse = z.infer<typeof mcpServerToolDraftResponseSchema>;

/**
 * The answer of a draft preview before the tool is added. `not_available` leaves the fields
 * empty so the caller keeps its defaults. The draft without `field` also has
 * `inputDescriptions`, by input name, for the inputs that got a valid description.
 */
export const mcpServerWorkflowToolDraftResponseSchema = z.object({
	status: z.enum(['drafted', 'not_available']),
	toolName: mcpServerToolNameSchema.optional(),
	description: z.string().optional(),
	inputDescriptions: z.record(z.string(), z.string()).optional(),
});
export type McpServerWorkflowToolDraftResponse = z.infer<
	typeof mcpServerWorkflowToolDraftResponseSchema
>;

export const mcpServerToolCandidateSchema = z.object({
	workflowId: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	/** `null` when the workflow can be a tool. */
	reason: mcpServerToolCandidateReasonSchema.nullable(),
});
export type McpServerToolCandidate = z.infer<typeof mcpServerToolCandidateSchema>;

/** A skill that the builder can add. `already_added`: the server has the skill. */
export const mcpServerSkillCandidateSchema = z.object({
	skillId: z.string(),
	name: z.string(),
	description: z.string(),
	scope: mcpServerSkillScopeSchema,
	reason: z.enum(['already_added']).nullable(),
});
export type McpServerSkillCandidate = z.infer<typeof mcpServerSkillCandidateSchema>;

/** `more`: more skills match than the list holds. A search narrows the list. */
export const mcpServerSkillCandidatesResponseSchema = z.object({
	candidates: z.array(mcpServerSkillCandidateSchema),
	more: z.boolean(),
});
export type McpServerSkillCandidatesResponse = z.infer<
	typeof mcpServerSkillCandidatesResponseSchema
>;

export const mcpServerAgentToolCandidateSchema = z.object({
	agentId: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	personalisation: AgentPersonalisationConfigSchema.nullable(),
	reason: mcpServerAgentToolCandidateReasonSchema.nullable(),
});
export type McpServerAgentToolCandidate = z.infer<typeof mcpServerAgentToolCandidateSchema>;

/** A person in the Connections tab. A service account never connects, so every row is a person. */
export const mcpServerPersonSchema = z.object({
	userId: z.guid(),
	firstName: z.string().nullable(),
	lastName: z.string().nullable(),
	email: z.string().nullable(),
});
export type McpServerPerson = z.infer<typeof mcpServerPersonSchema>;

export const mcpServerConnectionSchema = mcpServerPersonSchema.extend({
	target: mcpServerUrlTargetSchema,
	oauthClientId: z.string(),
	clientName: z.string(),
	firstUsedAt: isoDateTime(),
	lastUsedAt: isoDateTime(),
});
export type McpServerConnectionResponse = z.infer<typeof mcpServerConnectionSchema>;

export const mcpServerBlockSchema = mcpServerPersonSchema.extend({
	blockedById: z.guid().nullable(),
	blockedAt: isoDateTime(),
});
export type McpServerBlockResponse = z.infer<typeof mcpServerBlockSchema>;

export const mcpServerPreviewAccessSchema = z.enum(['editors', 'members']);
export type McpServerPreviewAccess = z.infer<typeof mcpServerPreviewAccessSchema>;

export const mcpServerConnectionsResponseSchema = z.object({
	previewAccess: mcpServerPreviewAccessSchema,
	connections: z.array(mcpServerConnectionSchema),
	blocks: z.array(mcpServerBlockSchema),
});
export type McpServerConnectionsResponse = z.infer<typeof mcpServerConnectionsResponseSchema>;

/** `unfinished`: the run was still going when the call stopped waiting for it. */
export const mcpServerToolCallStatusSchema = z.enum(['success', 'error', 'unfinished']);
export type McpServerToolCallStatus = z.infer<typeof mcpServerToolCallStatusSchema>;

export const mcpServerToolCallSortBySchema = z.enum([
	'startedAt',
	'durationMs',
	'toolName',
	'status',
]);
export type McpServerToolCallSortBy = z.infer<typeof mcpServerToolCallSortBySchema>;

export const mcpServerToolCallSortDirectionSchema = z.enum(['asc', 'desc']);
export type McpServerToolCallSortDirection = z.infer<typeof mcpServerToolCallSortDirectionSchema>;

/**
 * How a tool call relates to an MCP App. `opened`: the model called an entry tool in a client that
 * shows apps. `called`: an open app made the call.
 */
export const mcpServerAppEventSchema = z.enum(['opened', 'called']);
export type McpServerAppEvent = z.infer<typeof mcpServerAppEventSchema>;

/** One logged tool call on a custom MCP server. */
export const mcpServerToolCallSchema = z.object({
	id: z.number().int(),
	isPreview: z.boolean(),
	/** Null for test calls and calls before the server had versions. */
	versionNumber: z.number().int().positive().nullable(),
	toolId: z.guid().nullable(),
	toolName: z.string(),
	toolKind: mcpServerToolKindSchema,
	targetId: z.string().nullable(),
	/** `null` when the user who made the call was deleted. */
	caller: mcpServerPersonSchema.nullable(),
	clientName: z.string(),
	status: mcpServerToolCallStatusSchema,
	durationMs: z.number().int().nonnegative(),
	/** Workflow execution ID when a workflow run started. `null` otherwise. */
	executionId: z.string().nullable(),
	/** Safe error summary returned to the client on failure. `null` on success. */
	errorMessage: z.string().nullable(),
	/** `null` when the call has no link to an app. */
	appEvent: mcpServerAppEventSchema.nullable(),
	startedAt: isoDateTime(),
});
export type McpServerToolCallResponse = z.infer<typeof mcpServerToolCallSchema>;

export const mcpServerToolCallsResponseSchema = z.object({
	items: z.array(mcpServerToolCallSchema),
	/** Number of matching calls, at most `MCP_SERVER_TOOL_CALLS_MAX_ROWS`. */
	total: z.number().int().nonnegative(),
	/** Distinct tools and callers available to filter on for this server. */
	filters: z.object({
		tools: z.array(z.string()),
		callers: z.array(mcpServerPersonSchema),
	}),
});
export type McpServerToolCallsResponse = z.infer<typeof mcpServerToolCallsResponseSchema>;

/** Where a builder action came from. Telemetry, the Assistant tool, and n8n MCP tools use it. */
export const mcpServerActionSourceSchema = z.enum(['ui', 'assistant', 'mcp']);
export type McpServerActionSource = z.infer<typeof mcpServerActionSourceSchema>;

/** Client IDs shown on the share page and Connect modal setup picker. */
export const MCP_SERVER_SHARE_CLICK_CLIENTS = [
	'n8n-werk',
	'nod',
	'claude-code',
	'codex',
	'gemini-cli',
	'claude-ai',
	'chatgpt',
	'mistral-vibe',
	'antigravity',
	'cursor',
	'devin',
	'vscode',
] as const;
export const mcpServerShareClickClientSchema = z.enum(MCP_SERVER_SHARE_CLICK_CLIENTS);
export type McpServerShareClickClient = z.infer<typeof mcpServerShareClickClientSchema>;

/** Setup actions a person can click on the share page or Connect modal. */
export const MCP_SERVER_SHARE_CLICK_METHODS = [
	'deep_link',
	'copy_command',
	'copy_sign_in_command',
	'copy_url',
	'copy_config',
] as const;
export const mcpServerShareClickMethodSchema = z.enum(MCP_SERVER_SHARE_CLICK_METHODS);
export type McpServerShareClickMethod = z.infer<typeof mcpServerShareClickMethodSchema>;

/** Why a custom MCP server tool call did not finish with a result. */
export const MCP_SERVER_TOOL_ERROR_REASONS = [
	'invalid_input',
	'busy',
	'refused',
	'not_found',
	'run_error',
	'still_running',
	'unexpected',
] as const;
export const mcpServerToolErrorReasonSchema = z.enum(MCP_SERVER_TOOL_ERROR_REASONS);
export type McpServerToolErrorReason = z.infer<typeof mcpServerToolErrorReasonSchema>;

/** Why a target refused to run a tool call (mirrors workflow, agent, and node refusal reasons). */
export const MCP_SERVER_TOOL_REFUSAL_REASONS = [
	'not_found',
	'moved',
	'not_published',
	'no_supported_trigger',
	'incompatible_nodes',
	'not_callable',
	'agents_disabled',
	'node_unavailable',
	'credential_unavailable',
	'invalid_fixed_value',
] as const;
export const mcpServerToolRefusalReasonSchema = z.enum(MCP_SERVER_TOOL_REFUSAL_REASONS);
export type McpServerToolRefusalReason = z.infer<typeof mcpServerToolRefusalReasonSchema>;

/**
 * Outcomes counted per MCP method in the hourly runtime summary. `no_credential` and `expired`
 * are part of a healthy sign-in, so they stay apart from the other refused tokens.
 */
export const MCP_SERVER_REQUEST_OUTCOMES = [
	'ok',
	'no_credential',
	'expired',
	'audience_mismatch',
	'unauthorized',
	'forbidden',
	'not_found',
	'disabled',
	'bad_request',
	'unknown_tool',
	'rpc_error',
	'error',
] as const;
export const mcpServerRequestOutcomeSchema = z.enum(MCP_SERVER_REQUEST_OUTCOMES);
export type McpServerRequestOutcome = z.infer<typeof mcpServerRequestOutcomeSchema>;

/** OAuth steps counted for custom MCP server resources in the hourly runtime summary. */
export const MCP_SERVER_OAUTH_STEPS = [
	'register',
	'authorize',
	'consent',
	'token',
	'refresh',
] as const;
export const mcpServerOAuthStepSchema = z.enum(MCP_SERVER_OAUTH_STEPS);
export type McpServerOAuthStep = z.infer<typeof mcpServerOAuthStepSchema>;

/**
 * Outcomes of an OAuth step in the hourly runtime summary. The `consent` step uses `approved`,
 * `denied` and `refused`. The other steps use the rest.
 */
export const MCP_SERVER_OAUTH_OUTCOMES = [
	'ok',
	'approved',
	'denied',
	'refused',
	'invalid_request',
	'invalid_target',
	'invalid_grant',
	'unavailable',
	'limit_reached',
	'error',
] as const;
export const mcpServerOAuthOutcomeSchema = z.enum(MCP_SERVER_OAUTH_OUTCOMES);
export type McpServerOAuthOutcome = z.infer<typeof mcpServerOAuthOutcomeSchema>;

/**
 * The project scope of each action on custom MCP servers. The REST routes and the n8n Assistant
 * both read it here, so they always ask for the same scope.
 */
export const MCP_SERVER_ACTION_SCOPES = {
	list: 'mcpServer:list',
	create: 'mcpServer:create',
	read: 'mcpServer:read',
	update: 'mcpServer:update',
	delete: 'mcpServer:delete',
	// The changeset is part of the server page. The publish has its own scope.
	changeset: 'mcpServer:read',
	versions: 'mcpServer:read',
	publishEvents: 'mcpServer:read',
	restoreVersion: 'mcpServer:update',
	nameVersion: 'mcpServer:update',
	publish: 'mcpServer:publish',
	unpublish: 'mcpServer:publish',
	revert: 'mcpServer:publish',
	// The workflow picker and every tool change are a change of the server.
	toolCandidates: 'mcpServer:update',
	readTool: 'mcpServer:read',
	addTools: 'mcpServer:update',
	updateTool: 'mcpServer:update',
	draftTool: 'mcpServer:update',
	removeTool: 'mcpServer:update',
	// The skill picker and a skill add are a change of the server. A skill leaves with `removeTool`.
	skillCandidates: 'mcpServer:update',
	addSkills: 'mcpServer:update',
	// A file upload or delete is a change of the server.
	listFiles: 'mcpServer:read',
	readFile: 'mcpServer:read',
	uploadFiles: 'mcpServer:update',
	deleteFile: 'mcpServer:update',
	listConnections: 'mcpServer:read',
	updatePreviewAccess: 'mcpServer:update',
	listToolCalls: 'mcpServer:read',
	// Block, restore access, and remove change who can use the server.
	blockPerson: 'mcpServer:update',
	restoreAccess: 'mcpServer:update',
	removePerson: 'mcpServer:update',
} as const satisfies Record<string, Scope>;
