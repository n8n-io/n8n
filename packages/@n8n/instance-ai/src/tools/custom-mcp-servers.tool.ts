import { Tool } from '@n8n/agents';
import {
	MCP_SERVER_DESCRIPTION_MAX_LENGTH,
	MCP_SERVER_HTTP_REQUEST_NODE_TYPES,
	MCP_SERVER_SKILLS_MAX_COUNT,
	MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH,
	PublishMcpServerDto,
	applyMcpServerAppPatch,
	mcpServerAppForReading,
	mcpServerAppPatchNeedsReview,
	mcpServerAppPatchSchema,
	mcpServerAppSummary,
	mcpServerNameSchema,
	mcpServerNodeToolSchema,
	mcpServerSlugFromName,
	mcpServerSlugSchema,
	mcpServerToolNameSchema,
	type McpServerAgentToolCandidate,
	type McpServerApp,
	type McpServerAppPatch,
	type McpServerChangeset,
	type McpServerNodeTool,
	type McpServerResponse,
	type McpServerToolResponse,
} from '@n8n/api-types';
import { nanoid } from 'nanoid';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

import { sanitizeInputSchema } from '../agent/sanitize-mcp-schemas';
import type {
	CustomMcpServerRef,
	InstanceAiContext,
	InstanceAiCustomMcpServerService,
} from '../types';
import {
	confirmationResumeSchema,
	confirmationSuspendSchema,
	type ConfirmationSuspendPayload,
	type ConfirmationToolContext,
} from './data-tables/confirmation';
import { createParameterResolver, resourceOperationLabel } from './nodes/operation-label';
import { DOMAIN_TOOL_IDS } from './tool-ids';

// The provider schema needs one description for each field name that several actions share.
const projectIdField = z
	.string()
	.optional()
	.describe(
		'A project ID. For list, only the servers of this project, and without it the servers of every project that the user can see. For other actions, the project of the server from the list action, and without it the project of this conversation or else the personal project',
	);
const serverIdField = z.string().describe('The server ID from the list action');
const toolIdField = z.string().describe('The tool ID from the get action');
// The adapter applies the exact limit of each description with its REST DTO.
const descriptionField = z
	.string()
	.trim()
	.max(Math.max(MCP_SERVER_DESCRIPTION_MAX_LENGTH, MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH))
	.optional()
	.describe(
		'For publish: describe this version. For a server: what the server is for. AI clients get it as the server instructions. For a tool: when an AI client should call the tool, and what it returns',
	);

const queryField = z
	.string()
	.max(128)
	.optional()
	.describe(
		'Only workflows (tool-candidates) or skills (skill-candidates) whose name or description contains this text, in any case',
	);

const serverRefShape = { serverId: serverIdField, projectId: projectIdField };

const listAction = z.object({
	action: z.literal('list').describe('List the custom MCP servers'),
	projectId: projectIdField,
});

const getAction = z.object({
	action: z
		.literal('get')
		.describe(
			'Read the draft, all tools, MCP Apps (server.apps, without their HTML and samples), publishState, pending changes and blockers (changeset), Test URL (previewUrl), and Production URL (serverUrl)',
		),
	...serverRefShape,
	appId: mcpServerAppPatchSchema.shape.id
		.optional()
		.describe(
			'Also read the HTML and samples of this app from server.apps, as `app`. A placeholder replaces each long base64 run',
		),
	toolIds: z
		.array(z.guid())
		.max(10)
		.optional()
		.describe(
			'Also read the inputs and output fields of these tools[].id, as `toolDetails`. The output fields come from the last successful run of a workflow tool. null: no run that you can read',
		),
});

const DRAFT_NOTE = 'The change goes to the draft. Publish the server to make it live.';

const publishAction = z.object({
	action: z
		.literal('publish')
		.describe(
			'Publish the draft after approval. First suggest testing at previewUrl and check changeset.blockers with get.',
		),
	...serverRefShape,
	versionName: PublishMcpServerDto.schema.shape.versionName.describe(
		'A short name that summarizes the changes',
	),
	description: descriptionField,
});

const unpublishAction = z.object({
	action: z
		.literal('unpublish')
		.describe(
			'Take the production URL offline after approval. Keep the draft, connections, and blocks.',
		),
	...serverRefShape,
});

const revertAction = z.object({
	action: z
		.literal('revert')
		.describe('Discard pending draft changes after approval. The published version stays live.'),
	...serverRefShape,
});

const createAction = z.object({
	action: z.literal('create').describe(`Create a server with no tools. ${DRAFT_NOTE}`),
	projectId: projectIdField,
	name: mcpServerNameSchema,
	slug: mcpServerSlugSchema
		.optional()
		.describe(
			'The last part of the server URL. Default: made from the name. Pass it only when the user asks for one',
		),
	description: descriptionField,
});

const updateAction = z.object({
	action: z
		.literal('update')
		.describe(
			`Change the name or description of a server, or one of its MCP Apps. The URL does not change. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	name: mcpServerNameSchema.optional(),
	description: descriptionField,
	app: mcpServerAppPatchSchema
		.optional()
		.describe(
			'Load mcp-app-builder first. Create, change, or remove one MCP App. Send only what changes: n8n keeps the other fields and the other apps. ' +
				'htmlEdits: replacements in the HTML from get with appId, in order. Do not send the full html for a change. ' +
				'entryToolIds, appOnlyToolIds, sharedToolIds: tools[].id. Each replaces its list. ' +
				'samples: by toolName. Each entry replaces the sample of that tool, and null removes it. Give sample data for each entry tool: the preview in n8n shows it. ' +
				'imageDomains: domains for remote images, such as cdn.example.com.',
		),
});

const deleteAction = z.object({
	action: z
		.literal('delete')
		.describe(
			'Delete a server. AI clients lose access at once, and the URL is never used again. Only when the user asks for it',
		),
	...serverRefShape,
});

const CANDIDATE_LIMIT_DEFAULT = 50;
const CANDIDATE_LIMIT_MAX = 100;

const toolCandidatesAction = z.object({
	action: z
		.literal('tool-candidates')
		.describe(
			'List the workflows of the project of the server that can be a tool, in name order. The result counts the workflows that it left out',
		),
	...serverRefShape,
	query: queryField,
	limit: z
		.number()
		.int()
		.positive()
		.max(CANDIDATE_LIMIT_MAX)
		.optional()
		.describe(`The most workflows to return. Default: ${CANDIDATE_LIMIT_DEFAULT}`),
	includeUnusable: z
		.boolean()
		.optional()
		.describe(
			'Also list unpublished workflows and workflows that cannot be tools. Their reason says why.',
		),
});

const addToolsAction = z.object({
	action: z
		.literal('add-tools')
		.describe(
			`Add workflows as tools. Each tool gets the workflow name and description. Then improve the text with generate or update-tool. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	workflowIds: z
		.array(z.string().min(1))
		.min(1)
		.max(100)
		.describe(
			'Workflow IDs from tool-candidates whose reason is null or not_published (use includeUnusable to see drafts)',
		),
});

const agentCandidatesAction = z.object({
	action: z
		.literal('agent-candidates')
		.describe(
			'List the agents of the project of the server. Reason "already_added": the server has the agent. Reason "not_published" or "needs_approval": you can add the agent, but tell the user the reason first. Unpublished agents work at the Test URL. Publish the agent before the server. A call fails when the agent uses a tool that requires approval, until the user turns off "Require approval" for that tool',
		),
	...serverRefShape,
});

const addAgentToolAction = z.object({
	action: z
		.literal('add-agent-tool')
		.describe(
			`Add an agent as a tool. The tool gets the agent name and description. Then improve the text with generate or update-tool. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	agentId: z
		.string()
		.min(1)
		.describe('An agent ID from agent-candidates whose reason is not "already_added"'),
});

const nodeToolInputSchema = mcpServerNodeToolSchema.extend({
	credentials: z
		.record(
			z.string(),
			z.object({
				id: z.string().optional(),
				name: z.string(),
				__aiGatewayManaged: z.literal(true).optional(),
			}),
		)
		.optional(),
});

const nodeField = nodeToolInputSchema.describe(
	'The node. Find nodeType and nodeTypeVersion with search_nodes (scope "agent_tool"), and read the parameters with get_node_types. ' +
		'name: the node name. The tool name comes from it. ' +
		'The tool description also comes from the node: set nodeParameters.descriptionType to "manual" and nodeParameters.toolDescription to when an AI client should call the tool. Without them, n8n writes the description from the node. ' +
		"nodeParameters: fixed values, and `={{ $fromAI('key', 'what the AI client gives', 'string') }}` for each value that the AI client gives in the call. " +
		'The URL of an HTTP Request tool must be a fixed URL that the user gave. If the user gave no URL, ask for it. ' +
		'credentials: one entry for each credential slot of the node, with { id, name } of a credential from the credential tools, or { name: "Gateway credits", __aiGatewayManaged: true } when the node can run on Gateway credits. ' +
		'Do not add a node without a credential that it needs. Ask the user first',
);

const addNodeToolAction = z.object({
	action: z
		.literal('add-node-tool')
		.describe(
			`Add one n8n node as a tool. The tool name and description come from the node. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	node: nodeField,
});

const getNodeToolAction = z.object({
	action: z
		.literal('get-node-tool')
		.describe('Read the node of a node tool, in the form that update-node-tool takes'),
	...serverRefShape,
	toolId: toolIdField,
});

const updateNodeToolAction = z.object({
	action: z
		.literal('update-node-tool')
		.describe(
			`Change the node of a node tool. Read the node with get-node-tool first, change it, and pass the full node. A new node name gives a new tool name. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	toolId: toolIdField,
	node: nodeField,
});

const updateToolAction = z.object({
	action: z
		.literal('update-tool')
		.describe(
			`Change the name or the description of a workflow or agent tool, with your own text. Not for a node tool. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	toolId: toolIdField,
	toolName: mcpServerToolNameSchema
		.optional()
		.describe('The name that AI clients call. Lowercase letters, numbers, and underscores'),
	description: descriptionField,
});

const generateAction = z.object({
	action: z
		.literal('generate')
		.describe(
			`Write the tool name and description of a workflow or agent tool again with AI, as the "Generate" button does. Use it after add-tools or add-agent-tool, when the tool has no broken reason. Otherwise write the text with update-tool. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	toolId: toolIdField,
	field: z
		.enum(['toolName', 'description'])
		.optional()
		.describe('Only this field. Default: both fields'),
});

const skillCandidatesAction = z.object({
	action: z
		.literal('skill-candidates')
		.describe(
			'List the skills that can go on the server: the skills of its project and the instance skills, in name order. A skill that the server has has the reason "already_added"',
		),
	...serverRefShape,
	query: queryField,
});

const addSkillsAction = z.object({
	action: z
		.literal('add-skills')
		.describe(
			`Add skills to a server. A skill keeps its own name and description. AI clients that support MCP skills, such as Claude and VS Code, get them. Remove a skill with remove-tool. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	skillIds: z
		.array(z.string().min(1))
		.min(1)
		.max(MCP_SERVER_SKILLS_MAX_COUNT)
		.describe('Skill IDs from skill-candidates whose reason is null'),
});

const removeToolAction = z.object({
	action: z
		.literal('remove-tool')
		.describe(
			`Remove a tool or a skill from a server. The workflow, agent, or skill stays as it is. ${DRAFT_NOTE}`,
		),
	...serverRefShape,
	toolId: toolIdField,
});

const inputSchema = z.discriminatedUnion('action', [
	listAction,
	getAction,
	createAction,
	updateAction,
	deleteAction,
	publishAction,
	unpublishAction,
	revertAction,
	toolCandidatesAction,
	addToolsAction,
	agentCandidatesAction,
	addAgentToolAction,
	addNodeToolAction,
	getNodeToolAction,
	updateNodeToolAction,
	updateToolAction,
	generateAction,
	removeToolAction,
	skillCandidatesAction,
	addSkillsAction,
]);

type Input = z.infer<typeof inputSchema>;
export type CustomMcpServersToolAction = Input['action'];
type ActionInput<A extends Input['action']> = Extract<Input, { action: A }>;

const DESCRIPTION =
	'Build the custom MCP servers of a project: a builder puts workflows, agents, and n8n nodes on a server as tools, and the people of the project connect AI clients, such as Claude or Cursor, to it. ' +
	'Not `mcp-servers`, which connects third-party MCP servers to this conversation. ' +
	'To build a server: create it, read tool-candidates, add the workflows that fit with add-tools, then improve the tool text with generate. ' +
	'For agents, use agent-candidates and add-agent-tool. For a node, use add-node-tool. To change a node tool, use get-node-tool and update-node-tool. ' +
	'A server can also hold skills: read skill-candidates, then add-skills. ' +
	'For an MCP App inside a client, load mcp-app-builder. Add ordinary server tools, then create the app with update and sample data for the preview. To change an app, read it with get and appId, then send only the change with update. Show every tool and its visibility and review changeset.appChanges. ' +
	`For edits: ${DRAFT_NOTE} Use get to review the changeset and both URLs. Always get separate approval to publish, unpublish, or revert. ` +
	'A workflow without a supported trigger (When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger) cannot be a tool. Fix it with the workflow tools first. ' +
	'n8n checks each node tool. When n8n refuses a node, tell the user the error. Do not try again with values that you guess. ' +
	'When a tool has a broken reason, tell it to the user.';

type LifecycleAction = 'publish' | 'unpublish' | 'revert';

type WriteAction = Exclude<
	Input['action'],
	| LifecycleAction
	| 'list'
	| 'get'
	| 'tool-candidates'
	| 'agent-candidates'
	| 'get-node-tool'
	| 'skill-candidates'
>;

/**
 * "Allow for this chat" covers one action, as in the skills tool. The key matches the
 * fallback key of the UI, `<tool>:<action>`. A removal, a delete, and adding or changing a node
 * tool always ask, because each node tool can expose a different URL or credential.
 */
const SESSION_GRANT_ACTIONS: ReadonlySet<WriteAction> = new Set([
	'create',
	'update',
	'add-tools',
	'add-agent-tool',
	'update-tool',
	'generate',
	'add-skills',
]);

/** The project scope of each change, as on the REST routes: `mcpServer:<change>`. */
const WRITE_SCOPE: Record<WriteAction, 'create' | 'update' | 'delete'> = {
	create: 'create',
	update: 'update',
	delete: 'delete',
	'add-tools': 'update',
	'add-agent-tool': 'update',
	'add-node-tool': 'update',
	'update-node-tool': 'update',
	'update-tool': 'update',
	generate: 'update',
	'remove-tool': 'update',
	'add-skills': 'update',
};

function sessionGrantKey(action: WriteAction): string {
	return `${DOMAIN_TOOL_IDS.CUSTOM_MCP_SERVERS}:${action}`;
}

const BLOCKED_RESULT = { success: false, denied: true, reason: 'Action blocked by admin' };

type Refusal = { success: false; refused: true; reason: string };
interface ServerToolContext extends ConfirmationToolContext {
	continuation?: unknown;
	suspend: (
		payload: ConfirmationSuspendPayload,
		options?: { continuation: string },
	) => Promise<never>;
}

type ApprovalCard = Omit<ConfirmationSuspendPayload, 'requestId'> & {
	/** The draft that the card describes. The tool gets it again after the approval. */
	draftVersionId?: string;
};

/**
 * Every write asks first, unless the user allowed this action for the conversation. `delete`
 * has its own admin permission. `delete`, `remove-tool`, `add-node-tool`, and
 * `update-node-tool` never take a session grant.
 */
async function withApproval<T extends object>(
	context: InstanceAiContext,
	ctx: ServerToolContext,
	action: WriteAction,
	/** The project of the change. Without it, the project of this conversation or the personal one. */
	projectId: string | undefined,
	describe: () => Promise<ApprovalCard | Refusal>,
	run: () => Promise<T>,
	/** `true` for a change that needs its own approval each time, also with a session grant. */
	alwaysAsk = false,
) {
	const permission = action === 'delete' ? context.permissions?.deleteMcpServer : undefined;
	if (permission === 'blocked') return BLOCKED_RESULT;

	const { resumeData } = ctx;
	const grantable = SESSION_GRANT_ACTIONS.has(action) && !alwaysAsk;
	const granted =
		permission === 'always_allow' ||
		(grantable && context.sessionApprovedToolKeys?.has(sessionGrantKey(action)) === true);
	if (!granted && !resumeData) {
		// No card for a change that the user cannot make: the write would only fail after the approval.
		await requireService(context).assertCanWrite(projectId, WRITE_SCOPE[action]);
		const card = await describe();
		if ('refused' in card) return card;
		const { draftVersionId, ...payload } = card;
		const separator = card.message.includes('\n') ? '\n' : ' ';
		const message = action === 'delete' ? card.message : `${card.message}${separator}${DRAFT_NOTE}`;
		const request = { requestId: nanoid(), ...payload, message };
		return draftVersionId
			? await ctx.suspend(request, { continuation: draftVersionId })
			: await ctx.suspend(request);
	}
	if (resumeData && !resumeData.approved) {
		return { success: false, denied: true, reason: 'User denied the action' };
	}
	if (grantable && resumeData?.approved && resumeData.scope === 'session') {
		await context.grantSessionToolApproval?.(sessionGrantKey(action));
	}
	const result = await run();
	// The editor reloads an open server page on this stamp. A new server is on no open page.
	return action === 'create'
		? { success: true, ...result }
		: { success: true, serverMutated: true, ...result };
}

function requireService(context: InstanceAiContext): InstanceAiCustomMcpServerService {
	const service = context.customMcpServerService;
	if (!service) throw new Error('Custom MCP servers are not available on this instance.');
	return service;
}

function summary(server: McpServerResponse) {
	return {
		id: server.id,
		projectId: server.projectId,
		projectName: server.project.name,
		name: server.name,
		slug: server.slug,
		description: server.description,
	};
}

function toolSummary(tool: McpServerToolResponse) {
	return {
		id: tool.id,
		kind: tool.kind,
		...(tool.kind === 'workflow' && { workflowId: tool.targetId }),
		...(tool.kind === 'agent' && { agentId: tool.targetId }),
		...(tool.kind === 'node' && { nodeName: tool.nodeName, nodeType: tool.nodeType }),
		...(tool.kind === 'skill' && { skillId: tool.targetId }),
		toolName: tool.toolName,
		description: tool.description,
		brokenReason: tool.brokenReason,
	};
}

function toRef(input: { serverId: string; projectId?: string }): CustomMcpServerRef {
	return { serverId: input.serverId, projectId: input.projectId };
}

function changesMessage(
	changes: { name?: string; description?: string },
	nameChange: (name: string) => string,
	descriptionChange: string,
): string {
	return [
		changes.name !== undefined ? nameChange(changes.name) : undefined,
		changes.description !== undefined ? descriptionChange : undefined,
	]
		.filter((part) => part !== undefined)
		.join(' ');
}

function countWorkflows(count: number): string {
	return count === 1 ? '1 workflow' : `${count} workflows`;
}

function countSkills(count: number): string {
	return count === 1 ? '1 skill' : `${count} skills`;
}

async function reportServerArtifact(
	context: InstanceAiContext,
	server: { id: string; name?: string; projectId?: string },
) {
	await context.onArtifactChanged?.({
		type: 'mcp-server',
		id: server.id,
		...(server.name ? { name: server.name } : {}),
		...(server.projectId ? { projectId: server.projectId } : {}),
	});
}

const APP_VISIBILITY_NOTE =
	'Visibility applies to the whole server. It does not change permissions. Entry and shared tools are visible to the model and all apps. Entry tools open the app. App-only tools are hidden from the model. Tools outside all apps are visible only to the model.';

function appContentChanges(sourceChanged = false, samplesChanged = false) {
	if (sourceChanged && samplesChanged) return ' — HTML and samples changed';
	if (sourceChanged) return ' — HTML changed';
	return samplesChanged ? ' — Samples changed' : '';
}

function appToolNames({
	entry,
	appOnly,
	shared,
	imageDomains,
}: {
	entry: string[];
	appOnly: string[];
	shared: string[];
	imageDomains?: string[];
}) {
	const images = imageDomains?.length ? `; Images from: ${imageDomains.join(', ')}` : '';
	return `Entry: ${entry.join(', ') || 'none'}; App only: ${appOnly.join(', ') || 'none'}; Shared: ${shared.join(', ') || 'none'}${images}`;
}

function changesetLines({ name, slug, description, capabilities, appChanges }: McpServerChangeset) {
	const lines: string[] = [];
	if (name.published !== null && name.published !== name.draft) {
		lines.push(`Server name: ${name.published} → ${name.draft}`);
	}
	if (slug.published !== null && slug.published !== slug.draft) {
		lines.push(`URL: /${slug.published} → /${slug.draft}`);
	}
	if (description.published !== null && description.published !== description.draft) {
		lines.push('Server description changed.');
	}
	const labels = { added: 'Added', changed: 'Changed', removed: 'Removed' };
	for (const change of ['added', 'changed', 'removed'] as const) {
		const names = capabilities
			.filter((item) => item.change === change)
			.map((item) =>
				item.previousName && item.previousName !== item.name
					? `${item.previousName} → ${item.name}`
					: item.name,
			);
		if (names.length) lines.push(`${labels[change]}: ${names.join(', ')}`);
	}
	if (appChanges?.length) lines.push(APP_VISIBILITY_NOTE);
	for (const app of appChanges ?? []) {
		const { before, after } = app;
		const edits = appContentChanges(app.sourceChanged, app.samplesChanged);
		lines.push(`${labels[app.change]} app "${app.name}"${edits}`);
		if (before && isDeepStrictEqual(before, after)) {
			lines.push(appToolNames(before));
			continue;
		}
		if (before) lines.push(`Before: ${appToolNames(before)}`);
		if (after) lines.push(`After: ${appToolNames(after)}`);
	}
	return lines;
}

/** A lifecycle approval is for one draft only. Never use a chat grant or a newer draft on resume. */
async function handleLifecycle(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<LifecycleAction>,
	ctx: ServerToolContext,
) {
	const ref = toRef(input);
	if (ctx.resumeData && !ctx.resumeData.approved) {
		return { success: false, denied: true, reason: 'User denied the action' };
	}
	if (!ctx.resumeData || typeof ctx.continuation !== 'string') {
		await service.assertCanWrite(input.projectId, 'publish');
		const { name, changeset, previewUrl, publishState } = await service.get(ref);
		if (input.action !== 'publish' && publishState.status === 'unpublished') {
			return { success: false, refused: true, reason: 'This server has no published version.' };
		}
		if (input.action !== 'unpublish' && !publishState.hasPendingChanges) {
			return { success: false, refused: true, reason: 'The draft has no pending changes.' };
		}
		if (input.action === 'publish' && changeset.blockers.length) {
			return {
				success: false,
				refused: true,
				reason:
					'Check the blockers. Name each workflow or agent to publish first or explain why it cannot run. For kind "app", correct the tool name in the HTML, or give apps access to the tool.',
				blockers: changeset.blockers,
				previewUrl,
			};
		}
		const lines = changesetLines(changeset);
		let message: string;
		if (input.action === 'publish') {
			message = `Test the draft first: ${previewUrl}\nPublish "${input.versionName}" to production.`;
			if (changeset.slug.published && changeset.slug.published !== changeset.slug.draft) {
				message += ' Clients must sign in again at the new URL.';
			}
			if (input.description) message += `\n${input.description}`;
		} else if (input.action === 'unpublish') {
			message = `Clients lose access to version ${publishState.publishedVersionNumber} at the Production URL immediately. Connections and blocks stay in place.`;
			if (lines.length) message += '\nPending changes stay in the draft:';
		} else {
			message = `Discard these draft changes and restore published version ${publishState.publishedVersionNumber}:`;
		}
		return await ctx.suspend(
			{
				requestId: nanoid(),
				resourceName: name,
				severity: input.action === 'unpublish' ? 'destructive' : 'warning',
				message: [message, ...lines].join('\n'),
			},
			{ continuation: changeset.draftVersionId },
		);
	}
	let server: McpServerResponse;
	switch (input.action) {
		case 'publish':
			server = await service.publish(ref, {
				draftVersionId: ctx.continuation,
				versionName: input.versionName,
				description: input.description,
			});
			break;
		case 'unpublish':
			server = await service.unpublish(ref);
			break;
		case 'revert':
			server = await service.revert(ref, ctx.continuation);
	}
	await reportServerArtifact(context, server);
	return {
		success: true,
		serverMutated: true,
		server: { ...summary(server), publishState: server.publishState },
	};
}

/** What each app can use. An update that keeps it changes only names, HTML, or samples. */
function appLinks(apps: McpServerApp[]) {
	return apps
		.map(({ id, entryToolIds, appOnlyToolIds, sharedToolIds, imageDomains = [] }) => ({
			id,
			entryToolIds,
			appOnlyToolIds,
			sharedToolIds,
			imageDomains,
		}))
		.sort((a, b) => a.id.localeCompare(b.id, 'en'));
}

/** One line for each app that the update changes, without the contents of the app. */
function describeAppEdits(apps: McpServerApp[], previous: McpServerApp[]) {
	return apps.flatMap((app) => {
		const before = previous.find(({ id }) => id === app.id);
		if (!before || isDeepStrictEqual(before, app)) return [];
		const edits = appContentChanges(
			before.html !== app.html,
			!isDeepStrictEqual(before.samples, app.samples),
		);
		return [`"${app.name}" (${app.id})${edits}`];
	});
}

function describeApps(
	apps: McpServerApp[],
	tools: McpServerToolResponse[],
	previous?: McpServerApp[],
) {
	const names = new Map(tools.map(({ id, toolName }) => [id, toolName]));
	const resolve = (id: string) => names.get(id) ?? id;
	if (apps.length === 0) return 'none';
	const lines = apps.map((app) => {
		const visibility = appToolNames({
			entry: app.entryToolIds.map(resolve),
			appOnly: app.appOnlyToolIds.map(resolve),
			shared: app.sharedToolIds.map(resolve),
			imageDomains: app.imageDomains,
		});
		const before = previous?.find(({ id }) => id === app.id);
		const edits = before
			? appContentChanges(before.html !== app.html, !isDeepStrictEqual(before.samples, app.samples))
			: '';
		return `"${app.name}" (${app.id})${edits}: ${visibility}`;
	});
	return lines.join('\n');
}

async function handleUpdate(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'update'>,
	ctx: ServerToolContext,
) {
	const { name, description, app } = input;
	const changes = { name, description };
	if (name === undefined && description === undefined && app === undefined) {
		return {
			success: false,
			refused: true,
			reason: 'Pass a name, description, or app to change.',
		};
	}
	// The patch applies to the draft of this moment, so it keeps an edit that the user made since
	// the last read. The save fails when the draft changes between this read and the save.
	const patchedApps = async (patch: McpServerAppPatch) => {
		const server = await service.get(toRef(input));
		return { server, patched: applyMcpServerAppPatch(server.apps ?? [], patch) };
	};
	return await withApproval(
		context,
		ctx,
		'update',
		input.projectId,
		async () => {
			const message = changesMessage(
				changes,
				(name) => `Rename the server to "${name}".`,
				'Change the description of the server. AI clients get it as the server instructions.',
			);
			if (app === undefined) {
				return {
					message,
					resourceName: (await service.getServer(toRef(input))).name,
					severity: 'info',
				};
			}
			const { server, patched } = await patchedApps(app);
			if ('error' in patched) return { success: false, refused: true, reason: patched.error };
			const previous = server.apps ?? [];
			const { draftVersionId } = server.changeset;
			if (app.remove) {
				const removed = previous.find(({ id }) => id === app.id);
				return {
					resourceName: server.name,
					draftVersionId,
					severity: 'destructive',
					message: [
						message,
						`Remove the app "${removed?.name ?? app.id}" from the server. Its tools stay on the server.`,
						APP_VISIBILITY_NOTE,
						`Before: ${describeApps(previous, server.tools)}`,
						`After: ${describeApps(patched.apps, server.tools)}`,
					]
						.filter(Boolean)
						.join('\n'),
				};
			}
			// A change of the look or the sample data needs no review of the tools again.
			if (isDeepStrictEqual(appLinks(previous), appLinks(patched.apps))) {
				return {
					resourceName: server.name,
					draftVersionId,
					severity: 'info',
					message: [
						message,
						'Change the MCP Apps of the server. The tools of each app and their visibility stay the same.',
						...describeAppEdits(patched.apps, previous),
					]
						.filter(Boolean)
						.join('\n'),
				};
			}
			return {
				resourceName: server.name,
				draftVersionId,
				severity: 'warning',
				message: [
					message,
					'Change the MCP Apps of the server. The server keeps its tools.',
					APP_VISIBILITY_NOTE,
					`Before: ${describeApps(previous, server.tools)}`,
					`After: ${describeApps(patched.apps, server.tools, previous)}`,
				]
					.filter(Boolean)
					.join('\n'),
			};
		},
		async () => {
			let appChanges = {};
			if (app !== undefined) {
				const { server, patched } = await patchedApps(app);
				const { draftVersionId } = server.changeset;
				// The approval is for the draft on the card, not for a later one.
				if (typeof ctx.continuation === 'string' && ctx.continuation !== draftVersionId) {
					return {
						success: false,
						refused: true,
						reason:
							'The draft changed while the approval was open. Read the server again, then ask for the change again.',
					};
				}
				if ('error' in patched) return { success: false, refused: true, reason: patched.error };
				appChanges = { apps: patched.apps, draftVersionId };
			}
			const server = await service.update(toRef(input), { ...changes, ...appChanges });
			await reportServerArtifact(context, server);
			return { server: summary(server) };
		},
		mcpServerAppPatchNeedsReview(app),
	);
}

async function handleToolCandidates(
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'tool-candidates'>,
) {
	const page = await service.listToolCandidates(toRef(input), {
		query: input.query,
		limit: input.limit ?? CANDIDATE_LIMIT_DEFAULT,
		includeUnusable: input.includeUnusable === true,
	});
	const notes = [
		page.more ? 'More workflows fit. Pass a query, or a higher limit, to see them.' : undefined,
		page.unusable > 0
			? `${countWorkflows(page.unusable)} are left out. Pass includeUnusable to see drafts and other excluded workflows.`
			: undefined,
	].filter((note) => note !== undefined);
	return {
		candidates: page.candidates,
		more: page.more,
		unusableLeftOut: page.unusable,
		...(notes.length > 0 ? { note: notes.join(' ') } : {}),
	};
}

async function handleAddTools(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'add-tools'>,
	ctx: ConfirmationToolContext,
) {
	return await withApproval(
		context,
		ctx,
		'add-tools',
		input.projectId,
		async () => {
			const [server, workflowNames] = await Promise.all([
				service.getServer(toRef(input)),
				service.workflowNames(toRef(input), input.workflowIds),
			]);
			const names = new Map(workflowNames.map(({ workflowId, name }) => [workflowId, name]));
			const workflows = input.workflowIds.map((id) => names.get(id) ?? id).join(', ');
			return {
				message: `Add ${countWorkflows(input.workflowIds.length)} as tools: ${workflows}.`,
				resourceName: server.name,
				severity: 'info',
			};
		},
		async () => {
			const tools = (await service.addTools(toRef(input), input.workflowIds)).map(toolSummary);
			const server = await service.getServer(toRef(input));
			await reportServerArtifact(context, server);
			return { server: summary(server), tools };
		},
	);
}

const AGENT_REASON_WARNINGS: Record<
	Exclude<NonNullable<McpServerAgentToolCandidate['reason']>, 'already_added'>,
	string
> = {
	not_published:
		'You can test this agent at the Test URL. Publish the agent before you publish the server.',
	needs_approval:
		'A tool of the agent requires approval, so a call fails when the agent uses that tool.',
};

async function handleAddAgentTool(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'add-agent-tool'>,
	ctx: ConfirmationToolContext,
) {
	return await withApproval(
		context,
		ctx,
		'add-agent-tool',
		input.projectId,
		async () => {
			const [server, agents] = await Promise.all([
				service.getServer(toRef(input)),
				service.listAgentCandidates(toRef(input)),
			]);
			const agent = agents.find(({ agentId }) => agentId === input.agentId);
			if (!agent) {
				return {
					success: false,
					refused: true,
					reason: `The project has no agent "${input.agentId}".`,
				};
			}
			if (agent.reason === 'already_added') {
				return {
					success: false,
					refused: true,
					reason: `The server already has the agent "${agent.name}" as a tool.`,
				};
			}
			const warning = agent.reason ? AGENT_REASON_WARNINGS[agent.reason] : undefined;
			return {
				message: [`Add the agent "${agent.name}" as a tool.`, warning]
					.filter((part) => part !== undefined)
					.join(' '),
				resourceName: server.name,
				severity: 'info',
			};
		},
		async () => {
			const tool = toolSummary(await service.addAgentTool(toRef(input), input.agentId));
			const server = await service.getServer(toRef(input));
			await reportServerArtifact(context, server);
			return { server: summary(server), tool };
		},
	);
}

async function handleAddSkills(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'add-skills'>,
	ctx: ConfirmationToolContext,
) {
	return await withApproval(
		context,
		ctx,
		'add-skills',
		input.projectId,
		async () => {
			const [server, skillNames] = await Promise.all([
				service.getServer(toRef(input)),
				service.skillNames(toRef(input), input.skillIds),
			]);
			const names = new Map(skillNames.map(({ skillId, name }) => [skillId, name]));
			const skills = input.skillIds.map((id) => names.get(id) ?? id).join(', ');
			return {
				message: `Add ${countSkills(input.skillIds.length)}: ${skills}. People who connect get them, also when they cannot open the skill in n8n.`,
				resourceName: server.name,
				severity: 'info',
			};
		},
		async () => {
			const skills = (await service.addSkills(toRef(input), input.skillIds)).map(toolSummary);
			const server = await service.getServer(toRef(input));
			await reportServerArtifact(context, server);
			return { server: summary(server), skills };
		},
	);
}

type NodeToolInput = z.infer<typeof nodeToolInputSchema>;

function toNodeTool({ credentials, ...node }: NodeToolInput): McpServerNodeTool | string {
	if (!credentials) return node;
	const entries: Array<[string, NonNullable<McpServerNodeTool['credentials']>[string]]> = [];
	for (const [slot, { id, name, __aiGatewayManaged }] of Object.entries(credentials)) {
		if (__aiGatewayManaged)
			entries.push([slot, { id: null, name: 'Gateway credits', __aiGatewayManaged }]);
		else if (id) entries.push([slot, { id, name }]);
		else
			return `The credential "${slot}" needs the id of a credential from the credential tools, or Gateway credits.`;
	}
	return { ...node, credentials: Object.fromEntries(entries) };
}

async function withStoredCredentialNames(
	context: InstanceAiContext,
	node: McpServerNodeTool,
): Promise<McpServerNodeTool> {
	if (!node.credentials) return node;
	const entries = await Promise.all(
		Object.entries(node.credentials).map(
			async ([slot, credential]): Promise<
				[string, NonNullable<McpServerNodeTool['credentials']>[string]]
			> =>
				credential.id === null
					? [slot, { ...credential, name: 'Gateway credits' }]
					: [
							slot,
							{ ...credential, name: (await context.credentialService.get(credential.id)).name },
						],
		),
	);
	return { ...node, credentials: Object.fromEntries(entries) };
}

function toNodeToolInput({ credentials, ...node }: McpServerNodeTool): NodeToolInput {
	if (!credentials) return node;
	return {
		...node,
		credentials: Object.fromEntries(
			Object.entries(credentials).map(([slot, credential]) => [
				slot,
				credential.id === null
					? { name: credential.name, __aiGatewayManaged: true }
					: { id: credential.id, name: credential.name },
			]),
		),
	};
}

async function nodeOperationLabel(
	context: InstanceAiContext,
	node: McpServerNodeTool,
): Promise<string | undefined> {
	const description = await context.nodeService
		.getDescription(node.nodeType, node.nodeTypeVersion)
		.catch(() => undefined);
	// A stored null names no operation: the node keeps it, and AI clients see no default.
	const label = resourceOperationLabel(
		createParameterResolver(description?.properties ?? [], node.nodeParameters, {
			nullIsSet: true,
		}),
	);
	return label || undefined;
}

async function nodeToolCardMessage(
	context: InstanceAiContext,
	change: string,
	node: McpServerNodeTool,
): Promise<string> {
	const url = MCP_SERVER_HTTP_REQUEST_NODE_TYPES.includes(node.nodeType)
		? node.nodeParameters.url
		: undefined;
	const [operation, named] = await Promise.all([
		nodeOperationLabel(context, node),
		withStoredCredentialNames(context, node),
	]);
	const names = Object.values(named.credentials ?? {}).map(({ name }) => name);
	return [
		change,
		operation ? `Operation: ${operation}.` : undefined,
		typeof url === 'string' ? `It sends requests to ${url}.` : undefined,
		names.length > 0 ? `AI clients of the server can use it with: ${names.join(', ')}.` : undefined,
	]
		.filter((part) => part !== undefined)
		.join(' ');
}

async function handleAddNodeTool(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'add-node-tool'>,
	ctx: ConfirmationToolContext,
) {
	const node = toNodeTool(input.node);
	if (typeof node === 'string') return { success: false, refused: true, reason: node };
	return await withApproval(
		context,
		ctx,
		'add-node-tool',
		input.projectId,
		async () => {
			const [server] = await Promise.all([
				service.getServer(toRef(input)),
				service.checkNodeTool(toRef(input), node),
			]);
			return {
				message: await nodeToolCardMessage(
					context,
					`Add the node "${node.name}" (${node.nodeType}) as a tool.`,
					node,
				),
				resourceName: server.name,
				severity: 'info',
			};
		},
		async () => {
			const tool = toolSummary(
				await service.addNodeTool(toRef(input), await withStoredCredentialNames(context, node)),
			);
			const server = await service.getServer(toRef(input));
			await reportServerArtifact(context, server);
			return { server: summary(server), tool };
		},
	);
}

const NOT_A_NODE_TOOL =
	'Only a node tool has a node. For a workflow or agent tool, use update-tool.';

async function handleGetNodeTool(
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'get-node-tool'>,
) {
	const tool = await service.getToolDetail(toRef(input), input.toolId);
	if (tool.kind !== 'node') return { success: false, refused: true, reason: NOT_A_NODE_TOOL };
	if (!tool.node) {
		return {
			success: false,
			refused: true,
			reason: 'n8n cannot read the node of this tool. Remove the tool and add the node again.',
		};
	}
	return { tool: toolSummary(tool), node: toNodeToolInput(tool.node) };
}

async function handleUpdateNodeTool(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'update-node-tool'>,
	ctx: ConfirmationToolContext,
) {
	const node = toNodeTool(input.node);
	if (typeof node === 'string') return { success: false, refused: true, reason: node };
	const { server, tool } = await service.getTool(toRef(input), input.toolId);
	if (tool.kind !== 'node') return { success: false, refused: true, reason: NOT_A_NODE_TOOL };
	return await withApproval(
		context,
		ctx,
		'update-node-tool',
		input.projectId,
		async () => {
			await service.checkNodeTool(toRef(input), node);
			// A new node name gives the tool a new name, and calls by the old name stop working.
			const rename =
				tool.nodeName !== undefined && tool.nodeName !== node.name
					? ` After publication, AI clients must use the new name instead of "${tool.toolName}".`
					: '';
			return {
				message: `${await nodeToolCardMessage(
					context,
					`Change the tool to the node "${node.name}" (${node.nodeType}).`,
					node,
				)}${rename}`,
				resourceName: tool.toolName,
				severity: 'info',
			};
		},
		async () => {
			const updated = await service.updateNodeTool(
				toRef(input),
				input.toolId,
				await withStoredCredentialNames(context, node),
			);
			await reportServerArtifact(context, server);
			return { server: summary(server), tool: toolSummary(updated) };
		},
	);
}

const NODE_TOOL_TEXT =
	'n8n takes the name and the description of a node tool from its node. To change them, change the node with get-node-tool and update-node-tool.';

/** A skill keeps its own name and description, so the backend refuses both actions. */
const SKILL_TEXT_REFUSAL = {
	success: false,
	refused: true,
	reason: 'A skill keeps its own name and description. Edit the skill instead.',
} as const;

async function handleUpdateTool(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'update-tool'>,
	ctx: ConfirmationToolContext,
) {
	const changes = { toolName: input.toolName, description: input.description };
	if (changes.toolName === undefined && changes.description === undefined) {
		return {
			success: false,
			refused: true,
			reason: 'Pass a toolName or a description to change.',
		};
	}
	const { server, tool } = await service.getTool(toRef(input), input.toolId);
	if (tool.kind === 'node') return { success: false, refused: true, reason: NODE_TOOL_TEXT };
	if (tool.kind === 'skill') return SKILL_TEXT_REFUSAL;
	return await withApproval(
		context,
		ctx,
		'update-tool',
		input.projectId,
		async () => ({
			message: `${changesMessage(
				{ name: changes.toolName, description: changes.description },
				(name) => `Change the tool name to "${name}".`,
				'Change the tool description.',
			)}`,
			resourceName: tool.toolName,
			severity: 'info',
		}),
		async () => {
			const updated = await service.updateTool(toRef(input), input.toolId, changes);
			await reportServerArtifact(context, server);
			return { server: summary(server), tool: toolSummary(updated) };
		},
	);
}

const DRAFTS_NOT_AVAILABLE =
	'AI drafts are not available for this user. Write the text with update-tool.';

async function handleGenerate(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'generate'>,
	ctx: ConfirmationToolContext,
) {
	const { server, tool, toolDraftsAvailable } = await service.getTool(toRef(input), input.toolId);
	if (tool.kind === 'node') return { success: false, refused: true, reason: NODE_TOOL_TEXT };
	if (tool.kind === 'skill') return SKILL_TEXT_REFUSAL;
	if (!toolDraftsAvailable) {
		return { success: false, refused: true, reason: DRAFTS_NOT_AVAILABLE };
	}
	const fields = {
		toolName: 'the tool name',
		description: 'the tool description',
	} as const;
	const target = input.field ? fields[input.field] : `${fields.toolName} and ${fields.description}`;
	return await withApproval(
		context,
		ctx,
		'generate',
		input.projectId,
		async () => ({
			message: `Write ${target} again with AI.`,
			resourceName: tool.toolName,
			severity: 'info',
		}),
		async () => {
			const result = await service.generateTool(toRef(input), input.toolId, input.field);
			// The Assistant can turn off between the card and the approval.
			if (result.status === 'not_available') {
				return { success: false, refused: true, reason: DRAFTS_NOT_AVAILABLE };
			}
			await reportServerArtifact(context, server);
			return { server: summary(server), tool: toolSummary(result.tool) };
		},
	);
}

async function handleRemoveTool(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'remove-tool'>,
	ctx: ConfirmationToolContext,
) {
	const { server, tool } = await service.getTool(toRef(input), input.toolId);
	return await withApproval(
		context,
		ctx,
		'remove-tool',
		input.projectId,
		async () => ({
			message:
				tool.kind === 'skill'
					? `Remove the skill from ${server.name}.`
					: `Remove the tool from ${server.name}.`,
			resourceName: tool.toolName,
			severity: 'warning',
		}),
		async () => {
			await service.removeTool(toRef(input), input.toolId);
			await reportServerArtifact(context, server);
			return { server: summary(server), toolId: input.toolId };
		},
	);
}

async function handleDelete(
	context: InstanceAiContext,
	service: InstanceAiCustomMcpServerService,
	input: ActionInput<'delete'>,
	ctx: ConfirmationToolContext,
) {
	return await withApproval(
		context,
		ctx,
		'delete',
		input.projectId,
		async () => {
			const server = await service.getServer(toRef(input));
			return {
				message: `Delete the server. AI clients lose access to its tools now. Its URL /mcp-servers/${server.slug} stays reserved. You cannot undo this.`,
				resourceName: server.name,
				severity: 'destructive',
			};
		},
		async () => {
			await service.delete(toRef(input));
			return { serverId: input.serverId };
		},
	);
}

export function createCustomMcpServersTool(context: InstanceAiContext) {
	return (
		new Tool(DOMAIN_TOOL_IDS.CUSTOM_MCP_SERVERS)
			.description(DESCRIPTION)
			.input(sanitizeInputSchema(inputSchema))
			// Project members write the server, tool, and workflow text that this tool returns.
			.untrustedOutput()
			.suspend(confirmationSuspendSchema)
			.resume(confirmationResumeSchema)
			.handler(async (rawInput: Input, ctx: ServerToolContext) => {
				// The provider schema drops some bounds, such as the size of workflowIds, so the
				// handler checks the input again before it shows a card.
				const parsed = inputSchema.safeParse(rawInput);
				if (!parsed.success) {
					const issues = parsed.error.issues.map(
						({ path, message }) => `${path.join('.') || 'input'}: ${message}`,
					);
					throw new Error(`Invalid input. ${issues.join('; ')}`);
				}
				const input = parsed.data;
				const service = requireService(context);
				switch (input.action) {
					case 'list':
						return { servers: (await service.list(input.projectId)).map(summary) };
					case 'get': {
						const server = await service.get(toRef(input));
						const { tools, toolDraftsAvailable, publishState, serverUrl, previewUrl, changeset } =
							server;
						const apps = server.apps ?? [];
						const app = apps.find(({ id }) => id === input.appId);
						if (input.appId !== undefined && !app) {
							return {
								success: false,
								refused: true,
								reason: `The server has no app "${input.appId}".`,
							};
						}
						const toolDetails = await Promise.all(
							(input.toolIds ?? []).map(async (toolId) => {
								// Only the names and types of the fields, not the values of the last run.
								const { id, toolName, inputs, outputs } = await service.getToolDetail(
									toRef(input),
									toolId,
								);
								return { id, toolName, inputs, outputs };
							}),
						);
						return {
							...(app && { app: mcpServerAppForReading(app) }),
							...(toolDetails.length > 0 && { toolDetails }),
							tools: tools.map(toolSummary),
							generateAvailable: toolDraftsAvailable,
							server: {
								...summary(server),
								publishState,
								serverUrl,
								previewUrl,
								changeset,
								apps: apps.map(mcpServerAppSummary),
							},
						};
					}
					case 'create': {
						const { action: _action, ...create } = input;
						// The slug is part of the card, so a name that gives no slug fails before it.
						const slug = create.slug ?? mcpServerSlugFromName(create.name);
						if (!slug) {
							return {
								success: false,
								refused: true,
								reason:
									'The name has no letters or digits that a URL can use. Pass a slug, for example "sales-tools".',
							};
						}
						return await withApproval(
							context,
							ctx,
							'create',
							input.projectId,
							async () => ({
								message: `Create a custom MCP server at the URL /mcp-servers/${slug}.`,
								resourceName: input.name,
								severity: 'info',
							}),
							async () => {
								const server = await service.create({ ...create, slug });
								await reportServerArtifact(context, server);
								return { server: summary(server) };
							},
						);
					}
					case 'update':
						return await handleUpdate(context, service, input, ctx);
					case 'publish':
					case 'unpublish':
					case 'revert':
						return await handleLifecycle(context, service, input, ctx);
					case 'delete':
						return await handleDelete(context, service, input, ctx);
					case 'tool-candidates':
						return await handleToolCandidates(service, input);
					case 'add-tools':
						return await handleAddTools(context, service, input, ctx);
					case 'agent-candidates':
						return { candidates: await service.listAgentCandidates(toRef(input)) };
					case 'add-agent-tool':
						return await handleAddAgentTool(context, service, input, ctx);
					case 'add-node-tool':
						return await handleAddNodeTool(context, service, input, ctx);
					case 'get-node-tool':
						return await handleGetNodeTool(service, input);
					case 'update-node-tool':
						return await handleUpdateNodeTool(context, service, input, ctx);
					case 'update-tool':
						return await handleUpdateTool(context, service, input, ctx);
					case 'generate':
						return await handleGenerate(context, service, input, ctx);
					case 'remove-tool':
						return await handleRemoveTool(context, service, input, ctx);
					case 'skill-candidates':
						return await service.listSkillCandidates(toRef(input), { query: input.query });
					case 'add-skills':
						return await handleAddSkills(context, service, input, ctx);
				}
			})
			.build()
	);
}
