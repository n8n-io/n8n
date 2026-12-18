import {
	type CustomMcpWorkflowTriggerKind,
	isValidFixedInputValue,
	MCP_SERVER_COLLECTIONS_MAX_COUNT,
	MCP_SERVER_SKILLS_MAX_COUNT,
	MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH,
	mcpServerSchema,
	type McpServerAgentToolCandidate,
	type McpServerCollectionCandidatesResponse,
	type McpServerNodeTool,
	type McpServerPublishBlocker,
	type McpServerSkillCandidatesResponse,
	type McpServerToolBrokenReason,
	type McpServerToolCandidate,
	type McpServerToolDetailResponse,
	type McpServerToolDraftSource,
	type McpServerToolDraftField,
	type McpServerToolDraftResponse,
	type McpServerToolKind,
	type McpServerToolResponse,
	type McpServerWorkflowToolDraftResponse,
	type McpServerWorkflowUnavailableReason,
	type UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError, PaymentRequiredError } from '@n8n/errors';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type { McpServerRecord } from '../database/repositories/mcp-server.repository';
import {
	McpServerToolRepository,
	type McpServerToolChanges,
	type NewWorkflowTool,
} from '../database/repositories/mcp-server-tool.repository';
import { McpServerRepository } from '../database/repositories/mcp-server.repository';
import { McpServerDraftsService, type McpServerDraft } from './mcp-server-drafts.service';
import { McpServerAgentToolTakenError } from '../errors/mcp-server-agent-tool-taken.error';
import { McpServerNodeToolTextFixedError } from '../errors/mcp-server-node-tool-text-fixed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerSkillTakenError } from '../errors/mcp-server-skill-taken.error';
import { McpServerToolDraftUnavailableError } from '../errors/mcp-server-tool-draft-unavailable.error';
import { McpServerToolNameTakenError } from '../errors/mcp-server-tool-name-taken.error';
import { McpServerToolNotFoundError } from '../errors/mcp-server-tool-not-found.error';
import { McpServerWorkflowToolTakenError } from '../errors/mcp-server-workflow-tool-taken.error';
import { AgentToolPort, type AgentToolRefusal } from '../ports/agent-tool.port';
import { NodeToolPort } from '../ports/node-tool.port';
import { CollectionPort, type CollectionCheck } from '../ports/collection.port';
import { SkillPort, type SkillCheck } from '../ports/skill.port';
import { TextDraftPort, type TextDraftResult } from '../ports/text-draft.port';
import {
	WorkflowToolPort,
	type WorkflowToolListItem,
	type WorkflowToolRefusal,
} from '../ports/workflow-tool.port';
import { classifyMcpServerBuilderError } from '../utils/mcp-server-builder-error';
import { diffCapabilities } from '../utils/mcp-server-changeset';
import type {
	McpServerActor,
	McpServerBuilderAction,
	McpServerToolDraftStatus,
	McpServerToolUpdatedField,
} from '../utils/mcp-server-events';
import {
	applyInputSettings,
	invalidFixedInputs,
	readInputSettings,
	withInputSettings,
	writeInputSettings,
	type InputSettings,
	type WorkflowToolData,
} from '../utils/mcp-server-tool-data';
import {
	buildToolDraftPrompt,
	inputNamesOf,
	parseToolDraftAnswer,
	type ToolDraft,
	type ToolDraftRequest,
} from '../utils/mcp-server-tool-draft';
import { readNodeTool } from '../utils/mcp-server-node-tool';
import { toToolName, uniqueToolName } from '../utils/mcp-server-tool-name';
import { skillItemData, skillItemKey, storedSkillName } from '../utils/mcp-server-skill-item';
import {
	collectionFileUri,
	collectionItemData,
	collectionItemKey,
	storedCollectionName,
} from '../utils/mcp-server-collection-item';

/** The most skills that one search of the skill picker returns. */
const SKILL_CANDIDATES_LIMIT = 100;

/** A page of tool candidates, for a caller that cannot take every workflow of the project. */
export interface McpServerToolCandidatePage {
	candidates: McpServerToolCandidate[];
	/** Checked workflows that are not in `candidates`, because they cannot be a tool. */
	unusable: number;
	/** `true` when the page stopped at the limit, and at least one more workflow fits. */
	more: boolean;
}

export interface McpServerToolCandidateQuery {
	/** Only workflows whose name or description contains this text, in any case. */
	query?: string;
	limit: number;
	/** Also return the workflows that cannot be a tool, with the reason. */
	includeUnusable?: boolean;
}

/**
 * Parallel drafts after an add can pick the same name. The unique index refuses the second
 * write, and the draft tries again with the next free name. Each refusal means that another
 * draft took a name, so the cap is far above the number of drafts that the editor runs at once.
 */
const DRAFT_SAVE_ATTEMPTS = 10;

interface DraftInput {
	source: Parameters<typeof buildToolDraftPrompt>[0];
	request: ToolDraftRequest | undefined;
	inputNames: string[];
}

/** Each check loads the published version, so the picker checks a few workflows at a time. */
const CHECK_BATCH_SIZE = 10;

/** The most workflow checks for one search of candidates. */
const CANDIDATE_CHECK_BUDGET = 200;

/** `null` for `not_found` and `moved`: a workflow that the project does not own is no candidate. */
const UNAVAILABLE_REASONS: Record<WorkflowToolRefusal, McpServerWorkflowUnavailableReason | null> =
	{
		not_found: null,
		moved: null,
		not_published: 'not_published',
		no_supported_trigger: 'missing_trigger',
		incompatible_nodes: 'incompatible_nodes',
		not_callable: 'caller_policy',
	};

/** A workflow that is gone or archived counts as deleted. */
function toBrokenReason(refusal: WorkflowToolRefusal): McpServerToolBrokenReason {
	if (refusal === 'moved') return 'moved';
	return UNAVAILABLE_REASONS[refusal] ?? 'deleted';
}

function toAgentBrokenReason(refusal: AgentToolRefusal): McpServerToolBrokenReason {
	return refusal === 'not_found' ? 'deleted' : refusal;
}

function agentRefusalMessage(agentId: string, refusal: AgentToolRefusal): string {
	const reason = toAgentBrokenReason(refusal === 'moved' ? 'not_found' : refusal);
	return `The agent "${agentId}" cannot be a tool: ${reason}.`;
}

/** The targets of one kind that are already tools. A skill id can look like a workflow id. */
function targetIdsOf(tools: McpServerTool[], kind: McpServerToolKind): Set<string | null> {
	return new Set(tools.filter((tool) => tool.kind === kind).map((tool) => tool.targetId));
}

function isId(value: string): boolean {
	return mcpServerSchema.shape.id.safeParse(value).success;
}

function toToolResponse(
	tool: McpServerTool,
	brokenReason: McpServerToolBrokenReason | null,
	unpublishedChange: McpServerToolResponse['unpublishedChange'] = null,
): McpServerToolResponse {
	const node = tool.kind === 'node' ? readNodeTool(tool.toolData) : null;
	return {
		id: tool.key,
		serverId: tool.serverId,
		kind: tool.kind,
		targetId: tool.targetId,
		toolName: tool.toolName,
		description: tool.description,
		draftSource: tool.draftSource,
		position: tool.position,
		brokenReason,
		unpublishedChange,
		...(node && { nodeName: node.name, nodeType: node.nodeType }),
		createdAt: tool.createdAt.toISOString(),
		updatedAt: tool.updatedAt.toISOString(),
	};
}

/** A skill keeps its own name and description. A skill that is gone keeps the stored text. */
function toSkillResponse(
	tool: McpServerTool,
	check: SkillCheck | undefined,
): McpServerToolResponse {
	const response = toToolResponse(tool, null);
	const skillId = tool.targetId ?? '';
	if (!check || !check.available) {
		return {
			...response,
			// A moved skill can get a new name in its new project, which this project must not see.
			toolName: storedSkillName(tool.toolData, skillId),
			brokenReason: check?.reason ?? 'deleted',
		};
	}
	return { ...response, toolName: check.name, description: check.description };
}

/** A collection keeps its own name and description. A collection that is gone keeps the stored name. */
function toCollectionResponse(
	tool: McpServerTool,
	check: CollectionCheck | undefined,
): McpServerToolResponse {
	const response = toToolResponse(tool, null);
	const collectionId = tool.targetId ?? '';
	if (!check || !check.available) {
		return {
			...response,
			toolName: storedCollectionName(tool.toolData, collectionId),
			brokenReason: check?.reason ?? 'deleted',
		};
	}
	return { ...response, toolName: check.name, description: check.description ?? '' };
}

/**
 * The new `toolData` with the drafted input descriptions, or `undefined` when nothing changes.
 * Fixed inputs stay fixed. Without `overwrite`, an AI input that has a description keeps it.
 */
function draftedInputSettings(
	toolData: unknown,
	inputDescriptions: Record<string, string>,
	overwrite: boolean,
): WorkflowToolData | undefined {
	const settings: InputSettings = readInputSettings(toolData);
	let changed = false;
	for (const [name, description] of Object.entries(inputDescriptions)) {
		const setting = settings.get(name);
		if (setting?.mode === 'fixed') continue;
		if (setting?.description && !overwrite) continue;
		settings.set(name, { mode: 'ai', description, required: setting?.required ?? false });
		changed = true;
	}
	return changed ? writeInputSettings(settings) : undefined;
}

/**
 * The `toolData` of a new tool with the input descriptions of the add step. Inputs that the
 * trigger does not declare, and empty descriptions, are left out.
 */
function addedInputSettings(
	inputDescriptions: Record<string, string>,
	declaredInputs: string[],
): WorkflowToolData | undefined {
	const settings: InputSettings = new Map();
	for (const name of declaredInputs) {
		const description = inputDescriptions[name]?.trim();
		if (description) settings.set(name, { mode: 'ai', description, required: false });
	}
	return settings.size > 0 ? writeInputSettings(settings) : undefined;
}

/** A workflow, agent, or skill that a published version uses, with its live version. */
export type McpServerDependency = {
	kind: 'workflow' | 'agent' | 'skill';
	id: string;
	versionId: string | null;
};

/** The tools of a server: the workflow picker, add, edit, and remove. */
@Service()
export class McpServerToolsService {
	constructor(
		private readonly servers: McpServerRepository,
		private readonly tools: McpServerToolRepository,
		private readonly workflows: WorkflowToolPort,
		private readonly textDrafts: TextDraftPort,
		private readonly events: EventService,
		private readonly logger: Logger,
		private readonly agents: AgentToolPort,
		private readonly nodes: NodeToolPort,
		private readonly skills: SkillPort,
		private readonly collections: CollectionPort,
		private readonly drafts: McpServerDraftsService,
	) {}

	/** Whether the n8n Assistant can write tool drafts for the user. */
	async draftsAvailable(user: User): Promise<boolean> {
		return await this.textDrafts.isAvailable(user);
	}

	/**
	 * The tools of the draft of a server, in their order. Each tool says if it is broken, and why, and
	 * how it differs from the published version.
	 */
	async listTools(projectId: string, serverId: string): Promise<McpServerToolResponse[]> {
		const server = await this.findServer(projectId, serverId);
		const [tools, published] = await Promise.all([
			this.tools.listByVersion(server.versionId),
			server.publishedVersionId === server.versionId
				? null
				: server.publishedVersionId
					? this.tools.listByVersion(server.publishedVersionId)
					: [],
		]);
		const changes = new Map(
			published === null
				? []
				: diffCapabilities(tools, published).flatMap(({ key, change }) =>
						change === 'removed' ? [] : [[key, change] as const],
					),
		);
		return await this.toToolResponses(projectId, tools, changes);
	}

	/** The tools of the version that the record holds, for example the published version. */
	async listToolsOf(server: McpServerRecord): Promise<McpServerToolResponse[]> {
		const tools = await this.tools.listByVersion(server.versionId);
		return await this.toToolResponses(server.projectId, tools, new Map());
	}

	private async toToolResponses(
		projectId: string,
		tools: McpServerTool[],
		changes: Map<string, McpServerToolResponse['unpublishedChange']>,
	): Promise<McpServerToolResponse[]> {
		const skillChecks = await this.checkSkills(projectId, tools);
		const collectionChecks = await this.checkCollections(projectId, tools);
		// Each check loads a published workflow version, so a large server checks a few at a time.
		const responses: McpServerToolResponse[] = [];
		for (let i = 0; i < tools.length; i += CHECK_BATCH_SIZE) {
			const batch = tools.slice(i, i + CHECK_BATCH_SIZE);
			responses.push(
				...(await Promise.all(
					batch.map(async (tool) => ({
						...(tool.kind === 'skill'
							? toSkillResponse(tool, skillChecks.get(tool.targetId ?? ''))
							: tool.kind === 'collection'
								? toCollectionResponse(tool, collectionChecks.get(tool.targetId ?? ''))
								: toToolResponse(tool, await this.brokenReason(projectId, tool))),
						unpublishedChange: changes.get(tool.key) ?? null,
					})),
				)),
			);
		}
		return responses;
	}

	/** One check for every collection of the server. */
	private async checkCollections(
		projectId: string,
		tools: McpServerTool[],
	): Promise<Map<string, CollectionCheck>> {
		const ids = tools.flatMap((tool) =>
			tool.kind === 'collection' && tool.targetId ? [tool.targetId] : [],
		);
		if (ids.length === 0) return new Map();
		return await this.collections.check(projectId, ids);
	}

	/** The shared collections of the project. A collection that the server has says so. */
	async findCollectionCandidates(
		user: User,
		projectId: string,
		serverId: string,
	): Promise<McpServerCollectionCandidatesResponse> {
		const server = await this.findServer(projectId, serverId);
		if (!(await this.collections.isAvailable())) return { candidates: [] };
		const [found, existing] = await Promise.all([
			this.collections.search(user, projectId),
			this.tools.listByVersionAndKind(server.versionId, 'collection'),
		]);
		const added = new Set(existing.map((row) => row.targetId));
		return {
			candidates: found.map((collection) => ({
				...collection,
				reason: added.has(collection.collectionId) ? ('already_added' as const) : null,
			})),
		};
	}

	/**
	 * Adds the collections after the other items. The builder must be able to read the collections
	 * of the project. If one collection cannot be added, nothing is saved.
	 */
	async addCollections(
		user: User,
		projectId: string,
		serverId: string,
		collectionIds: string[],
		actor: McpServerActor,
		draftVersionId?: string,
	): Promise<McpServerToolResponse[]> {
		return await this.withFailureEvent(
			'add_tool',
			actor,
			{ serverId, toolKind: 'collection' },
			async () => {
				const server = await this.findServer(projectId, serverId);
				if (!(await this.collections.isAvailable())) {
					throw new BadRequestError('Knowledge collections are not enabled.');
				}
				const uniqueIds = [...new Set(collectionIds)];
				// The builder adds only the collections that they can read.
				const readable = new Set(
					(await this.collections.search(user, projectId)).map((c) => c.collectionId),
				);
				const checks = await this.collections.check(projectId, uniqueIds);
				const items = uniqueIds.map((collectionId) => {
					const check = checks.get(collectionId);
					if (!check?.available || !readable.has(collectionId)) {
						throw new BadRequestError(
							check && !check.available && check.reason === 'moved'
								? `The collection "${collectionId}" belongs to another project.`
								: `The collection "${collectionId}" does not exist.`,
						);
					}
					return {
						collectionId,
						key: collectionItemKey(collectionId),
						description: check.description ?? '',
						toolData: collectionItemData(check.name),
					};
				});

				const saved = await this.saveDraft(
					projectId,
					server.id,
					actor,
					draftVersionId,
					async (draft) => {
						const existing = await this.tools.listByVersionAndKind(
							draft.versionId,
							'collection',
							draft.ctx,
						);
						const taken = uniqueIds.find((id) => existing.some((row) => row.targetId === id));
						if (taken) {
							throw new BadRequestError(`The server already has the collection "${taken}".`);
						}
						if (existing.length + items.length > MCP_SERVER_COLLECTIONS_MAX_COUNT) {
							throw new BadRequestError(
								`A server can hold at most ${MCP_SERVER_COLLECTIONS_MAX_COUNT} collections.`,
							);
						}
						return await this.tools.addCollections(draft, items, draft.ctx);
					},
				);
				for (const tool of saved) {
					this.events.emit('mcp-server-tool-added', {
						...actor,
						serverId: server.id,
						toolId: tool.key,
						toolKind: tool.kind,
						draftSource: tool.draftSource,
					});
				}
				return saved.map((tool) => toCollectionResponse(tool, checks.get(tool.targetId ?? '')));
			},
		);
	}

	/**
	 * The workflows and agents of a version that stop its publish: a workflow or an agent that is
	 * not published, or that a tool cannot call for another reason.
	 */
	async publishBlockers(
		projectId: string,
		versionId: string,
		ctx: OperationContext = {},
	): Promise<McpServerPublishBlocker[]> {
		const tools = (await this.tools.listByVersion(versionId, ctx)).filter(
			(tool): tool is McpServerTool & { kind: 'workflow' | 'agent'; targetId: string } =>
				(tool.kind === 'workflow' || tool.kind === 'agent') && tool.targetId !== null,
		);
		const broken: Array<{ tool: (typeof tools)[number]; reason: McpServerToolBrokenReason }> = [];
		for (let i = 0; i < tools.length; i += CHECK_BATCH_SIZE) {
			const batch = tools.slice(i, i + CHECK_BATCH_SIZE);
			const reasons = await Promise.all(
				batch.map(async (tool) => await this.brokenReason(projectId, tool, ctx)),
			);
			batch.forEach((tool, index) => {
				const reason = reasons[index];
				if (reason) broken.push({ tool, reason });
			});
		}
		if (broken.length === 0) return [];
		const workflowIds = broken.flatMap(({ tool }) =>
			tool.kind === 'workflow' ? tool.targetId : [],
		);
		const [workflows, agents] = await Promise.all([
			workflowIds.length > 0 ? this.workflows.list(projectId, workflowIds, ctx) : [],
			broken.some(({ tool }) => tool.kind === 'agent') ? this.agents.list(projectId, ctx) : [],
		]);
		const names = new Map<string, string>([
			...workflows.map(({ workflowId, name }) => [`workflow:${workflowId}`, name] as const),
			...agents.map(({ agentId, name }) => [`agent:${agentId}`, name] as const),
		]);
		return broken.map(({ tool, reason }) => ({
			toolKey: tool.key,
			toolName: tool.toolName,
			kind: tool.kind,
			targetId: tool.targetId,
			targetName: names.get(`${tool.kind}:${tool.targetId}`) ?? null,
			reason: reason === 'not_published' ? 'not_published' : 'cannot_be_called',
			brokenReason: reason,
		}));
	}

	/** The workflow, agent, and skill versions that the tools of a version use now. */
	async liveDependencies(
		projectId: string,
		versionId: string,
		ctx: OperationContext,
	): Promise<McpServerDependency[]> {
		const tools = await this.tools.listByVersion(versionId, ctx);
		const idsOf = (kind: McpServerToolKind) =>
			tools.flatMap((tool) => (tool.kind === kind && tool.targetId ? tool.targetId : []));
		const workflowIds = idsOf('workflow');
		const agentIds = idsOf('agent');
		const skillIds = idsOf('skill');
		const [workflowVersions, agentVersions, skillVersions] = await Promise.all([
			workflowIds.length > 0
				? this.workflows.publishedVersionIds(projectId, workflowIds, ctx)
				: new Map<string, string | null>(),
			agentIds.length > 0
				? this.agents.publishedVersionIds(projectId, agentIds, ctx)
				: new Map<string, string | null>(),
			skillIds.length > 0 ? this.skills.liveVersionIds(skillIds, ctx) : new Map<string, string>(),
		]);
		return [
			...workflowIds.map((id) => ({
				kind: 'workflow' as const,
				id,
				versionId: workflowVersions.get(id) ?? null,
			})),
			...agentIds.map((id) => ({
				kind: 'agent' as const,
				id,
				versionId: agentVersions.get(id) ?? null,
			})),
			// A server serves the latest version of a skill, so the event records that version.
			...skillIds.map((id) => ({
				kind: 'skill' as const,
				id,
				versionId: skillVersions.get(id) ?? null,
			})),
		];
	}

	/** One check for every skill of the server. */
	private async checkSkills(
		projectId: string,
		tools: McpServerTool[],
	): Promise<Map<string, SkillCheck>> {
		const skillIds = tools.flatMap((tool) =>
			tool.kind === 'skill' && tool.targetId ? [tool.targetId] : [],
		);
		if (skillIds.length === 0) return new Map();
		return await this.skills.check(projectId, skillIds);
	}

	/**
	 * The skills of the project and the instance skills that match the search, in name order.
	 * A skill that the server has says so.
	 */
	async findSkillCandidates(
		user: User,
		projectId: string,
		serverId: string,
		{ query }: { query?: string },
	): Promise<McpServerSkillCandidatesResponse> {
		const server = await this.findServer(projectId, serverId);
		const [found, rows] = await Promise.all([
			this.skills.search(user, projectId, { query, limit: SKILL_CANDIDATES_LIMIT }),
			this.tools.listByVersionAndKind(server.versionId, 'skill'),
		]);
		const added = new Set(rows.map((row) => row.targetId));
		return {
			candidates: found.skills.map((skill) => ({
				...skill,
				reason: added.has(skill.skillId) ? ('already_added' as const) : null,
			})),
			more: found.more,
		};
	}

	/** The names of the skills that the project can serve and `user` can read. Other IDs are left out. */
	async skillNames(
		user: User,
		projectId: string,
		skillIds: string[],
	): Promise<Array<{ skillId: string; name: string }>> {
		const checks = await this.skills.check(projectId, skillIds, user);
		return [...checks].flatMap(([skillId, check]) =>
			check.available ? [{ skillId, name: check.name }] : [],
		);
	}

	/**
	 * Adds the skills after the other items. A skill keeps its own name and description, so the
	 * add has no text and no draft. If one skill cannot be added, nothing is saved.
	 */
	async addSkills(
		user: User,
		projectId: string,
		serverId: string,
		skillIds: string[],
		actor: McpServerActor,
		draftVersionId?: string,
	): Promise<McpServerToolResponse[]> {
		return await this.withFailureEvent(
			'add_tool',
			actor,
			{ serverId, toolKind: 'skill' },
			async () => {
				const server = await this.findServer(projectId, serverId);
				const uniqueSkillIds = [...new Set(skillIds)];
				const existing = await this.tools.listByVersionAndKind(server.versionId, 'skill');
				const taken = uniqueSkillIds.find((skillId) =>
					existing.some((row) => row.targetId === skillId),
				);
				if (taken) throw new McpServerSkillTakenError(taken);
				if (existing.length + uniqueSkillIds.length > MCP_SERVER_SKILLS_MAX_COUNT) {
					throw new BadRequestError(
						`A server can hold at most ${MCP_SERVER_SKILLS_MAX_COUNT} skills.`,
					);
				}

				const checks = await this.skills.check(projectId, uniqueSkillIds, user);
				const items = uniqueSkillIds.map((skillId) => {
					const check = checks.get(skillId);
					if (!check?.available) {
						throw new BadRequestError(
							check?.reason === 'moved'
								? `The skill "${skillId}" belongs to another project.`
								: `The skill "${skillId}" does not exist.`,
						);
					}
					return {
						skillId,
						key: skillItemKey(skillId),
						description: check.description,
						toolData: skillItemData(check.name),
					};
				});

				let saved: McpServerTool[];
				try {
					saved = await this.saveDraft(
						projectId,
						server.id,
						actor,
						draftVersionId,
						async (draft) => await this.tools.addSkills(draft, items, draft.ctx),
					);
				} catch (error) {
					// A parallel add of the same skill took its key first.
					if (error instanceof McpServerToolNameTakenError) {
						throw new McpServerSkillTakenError(uniqueSkillIds[0]);
					}
					throw error;
				}
				for (const tool of saved) {
					this.events.emit('mcp-server-tool-added', {
						...actor,
						serverId: server.id,
						toolId: tool.key,
						toolKind: tool.kind,
						draftSource: tool.draftSource,
					});
				}
				return saved.map((tool) => toSkillResponse(tool, checks.get(tool.targetId ?? '')));
			},
		);
	}

	/** One tool of a server. It checks only this tool, not every tool of the server. */
	async getTool(
		projectId: string,
		serverId: string,
		toolId: string,
	): Promise<McpServerToolResponse> {
		const tool = await this.findTool(projectId, serverId, toolId);
		return await this.toResponse(projectId, tool);
	}

	private async toResponse(projectId: string, tool: McpServerTool): Promise<McpServerToolResponse> {
		if (tool.kind === 'collection') {
			return toCollectionResponse(
				tool,
				(await this.checkCollections(projectId, [tool])).get(tool.targetId ?? ''),
			);
		}
		if (tool.kind === 'skill') {
			return toSkillResponse(
				tool,
				(await this.checkSkills(projectId, [tool])).get(tool.targetId ?? ''),
			);
		}
		return toToolResponse(tool, await this.brokenReason(projectId, tool));
	}

	/**
	 * One tool with its source name, trigger inputs, and output fields from the last successful
	 * execution. Reads only the data that `user` can already see.
	 */
	async getToolDetail(
		user: User,
		projectId: string,
		serverId: string,
		toolId: string,
	): Promise<McpServerToolDetailResponse> {
		const tool = await this.findTool(projectId, serverId, toolId);
		if (tool.kind === 'collection') {
			const response = await this.toResponse(projectId, tool);
			const readable =
				response.brokenReason === null && tool.targetId
					? (await this.collections.search(user, projectId)).find(
							(c) => c.collectionId === tool.targetId,
						)
					: undefined;
			const files =
				readable && tool.targetId
					? await this.collections.listFiles(projectId, [tool.targetId])
					: [];
			return {
				...response,
				sourceName: readable?.name ?? null,
				inputs: [],
				outputs: null,
				...(readable && {
					collection: {
						collectionId: readable.collectionId,
						name: readable.name,
						description: readable.description,
						files: files.map((file) => ({
							fileId: file.fileId,
							name: file.name,
							mimeType: file.mimeType,
							fileSizeBytes: file.fileSizeBytes,
							uri: collectionFileUri(file.collectionId, file.fileId),
						})),
					},
				}),
			};
		}
		if (tool.kind === 'skill') {
			const response = await this.toResponse(projectId, tool);
			const skill =
				response.brokenReason === null && tool.targetId
					? await this.skills.content(user, projectId, tool.targetId)
					: null;
			return {
				...response,
				sourceName: skill?.name ?? null,
				inputs: [],
				outputs: null,
				...(skill && { skill }),
			};
		}
		switch (tool.kind) {
			case 'workflow': {
				if (!tool.targetId) break;
				const [brokenReason, inspection] = await Promise.all([
					this.brokenReason(projectId, tool),
					this.workflows.inspect(projectId, tool.targetId, user),
				]);
				return {
					...toToolResponse(tool, brokenReason),
					...inspection,
					inputs: withInputSettings(inspection.inputs, readInputSettings(tool.toolData)),
				};
			}
			case 'agent': {
				if (!tool.targetId) break;
				const [brokenReason, inspection] = await Promise.all([
					this.brokenReason(projectId, tool),
					this.agents.inspect(projectId, tool.targetId, user),
				]);
				return {
					...toToolResponse(tool, brokenReason),
					sourceName: inspection.sourceName,
					inputs: [],
					outputs: null,
				};
			}
			case 'node':
				return {
					...toToolResponse(tool, await this.brokenReason(projectId, tool)),
					sourceName: null,
					inputs: [],
					outputs: null,
					node: readNodeTool(tool.toolData),
				};
		}
		return {
			...toToolResponse(tool, null),
			sourceName: null,
			inputs: [],
			outputs: null,
		};
	}

	/** The names of these workflows of the project, with no check. Unknown IDs are left out. */
	async workflowNames(
		projectId: string,
		workflowIds: string[],
	): Promise<Array<{ workflowId: string; name: string }>> {
		const workflows = await this.workflows.list(projectId, workflowIds);
		return workflows.map(({ workflowId, name }) => ({ workflowId, name }));
	}

	/** Every workflow that the project owns, with the reason when it cannot be a tool of this server. */
	async listCandidates(projectId: string, serverId: string): Promise<McpServerToolCandidate[]> {
		const server = await this.findServer(projectId, serverId);
		const [workflows, tools] = await Promise.all([
			this.workflows.list(projectId),
			this.tools.listByVersion(server.versionId),
		]);
		const added = targetIdsOf(tools, 'workflow');
		const candidates: McpServerToolCandidate[] = [];
		for (let i = 0; i < workflows.length; i += CHECK_BATCH_SIZE) {
			const batch = workflows.slice(i, i + CHECK_BATCH_SIZE);
			const checked = await this.checkCandidates(projectId, batch, added);
			candidates.push(...checked.filter((candidate) => candidate !== null));
		}
		return candidates.sort((a, b) => a.name.localeCompare(b.name));
	}

	/**
	 * The first workflows of the project in name order, up to `limit`. It checks only the
	 * workflows that it needs to fill the page, so the cost does not grow with the project.
	 * Without `includeUnusable`, the page has only the workflows that can be a tool.
	 */
	async findCandidates(
		projectId: string,
		serverId: string,
		{ query, limit, includeUnusable = false }: McpServerToolCandidateQuery,
	): Promise<McpServerToolCandidatePage> {
		const server = await this.findServer(projectId, serverId);
		const [workflows, tools] = await Promise.all([
			this.workflows.list(projectId),
			this.tools.listByVersion(server.versionId),
		]);
		const added = targetIdsOf(tools, 'workflow');
		const needle = query?.trim().toLowerCase();
		const matching = (
			needle
				? workflows.filter(({ name, description }) =>
						`${name}\n${description ?? ''}`.toLowerCase().includes(needle),
					)
				: workflows
		).sort((a, b) => a.name.localeCompare(b.name));

		const page: McpServerToolCandidatePage = { candidates: [], unusable: 0, more: false };
		for (let i = 0; i < matching.length; i += CHECK_BATCH_SIZE) {
			// Each check loads a published version. A project with many unusable workflows stops
			// here, and the caller narrows the search with a query.
			if (i >= CANDIDATE_CHECK_BUDGET) {
				page.more = true;
				return page;
			}
			const batch = matching.slice(i, i + CHECK_BATCH_SIZE);
			const checked = await this.checkCandidates(projectId, batch, added);
			for (const candidate of checked) {
				if (candidate === null) continue;
				if (candidate.reason !== null && !includeUnusable) {
					// A workflow that is already a tool is not one that "cannot be a tool".
					if (candidate.reason !== 'already_added') page.unusable++;
					continue;
				}
				if (page.candidates.length === limit) {
					page.more = true;
					return page;
				}
				page.candidates.push(candidate);
			}
		}
		return page;
	}

	/** `null` for a workflow that is no candidate at all, such as one the project lost. */
	private async checkCandidates(
		projectId: string,
		workflows: WorkflowToolListItem[],
		added: Set<string | null>,
	): Promise<Array<McpServerToolCandidate | null>> {
		return await Promise.all(
			workflows.map(async ({ workflowId, name, description }) => {
				// The check comes first, so a workflow that the project lost is no candidate.
				const check = await this.workflows.check(projectId, workflowId);
				const reason = check.callable ? null : UNAVAILABLE_REASONS[check.reason];
				if (!check.callable && !reason) return null;
				if (added.has(workflowId)) {
					return { workflowId, name, description, reason: 'already_added' as const };
				}
				return { workflowId, name, description, reason };
			}),
		);
	}

	/**
	 * Saves one tool for each workflow, with the workflow name and description as the default
	 * text (or with the text that the builder set in the add step for one workflow). With
	 * `allowDraft`, unpublished workflows are accepted so the builder can add a new workflow
	 * before publishing it. If one workflow cannot be a tool, nothing is saved.
	 */
	async addWorkflowTools(
		projectId: string,
		serverId: string,
		workflowIds: string[],
		actor: McpServerActor,
		options?: {
			toolName?: string;
			description?: string;
			draftSource?: McpServerToolDraftSource;
			inputDescriptions?: Record<string, string>;
			allowDraft?: boolean;
			draftVersionId?: string;
		},
	): Promise<McpServerToolResponse[]> {
		return await this.withFailureEvent(
			'add_tool',
			actor,
			{ serverId, toolKind: 'workflow' },
			async () => {
				const server = await this.findServer(projectId, serverId);
				const existing = await this.tools.listByVersion(server.versionId);
				const added = targetIdsOf(existing, 'workflow');
				const taken = new Set(existing.map((tool) => tool.toolName));
				const uniqueWorkflowIds = [...new Set(workflowIds)];
				const hasCustomFields =
					options?.toolName !== undefined ||
					options?.description !== undefined ||
					options?.draftSource !== undefined ||
					options?.inputDescriptions !== undefined;
				if (hasCustomFields && uniqueWorkflowIds.length > 1) {
					throw new BadRequestError('Custom tool fields apply only when adding a single workflow.');
				}

				const newTools: NewWorkflowTool[] = [];
				const brokenByWorkflowId = new Map<string, McpServerToolBrokenReason | null>();
				const triggerByWorkflowId = new Map<string, CustomMcpWorkflowTriggerKind>();
				for (const workflowId of uniqueWorkflowIds) {
					if (added.has(workflowId)) {
						throw new McpServerWorkflowToolTakenError(workflowId);
					}
					const described = await this.workflows.describe(
						projectId,
						workflowId,
						options?.allowDraft ? { allowDraft: true } : undefined,
					);
					if (!described.callable) {
						const reason = UNAVAILABLE_REASONS[described.reason];
						throw new BadRequestError(
							reason
								? `The workflow "${workflowId}" cannot be a tool: ${reason}.`
								: `The project has no workflow "${workflowId}".`,
						);
					}
					let toolName: string;
					if (options?.toolName !== undefined) {
						if (taken.has(options.toolName)) throw new McpServerToolNameTakenError();
						toolName = options.toolName;
					} else {
						toolName = uniqueToolName(toToolName(described.name), taken);
					}
					taken.add(toolName);
					brokenByWorkflowId.set(
						workflowId,
						described.published === false ? 'not_published' : null,
					);
					if (described.trigger) triggerByWorkflowId.set(workflowId, described.trigger);
					const rawDescription = options?.description ?? described.description ?? '';
					const toolData = options?.inputDescriptions
						? addedInputSettings(options.inputDescriptions, inputNamesOf(described.inputSchema))
						: undefined;
					newTools.push({
						workflowId,
						toolName,
						description: rawDescription.trim().slice(0, MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH),
						...(options?.draftSource ? { draftSource: options.draftSource } : {}),
						...(toolData ? { toolData } : {}),
					});
				}

				const saved = await this.saveDraft(
					projectId,
					server.id,
					actor,
					options?.draftVersionId,
					async (draft) => await this.tools.addWorkflowTools(draft, newTools, draft.ctx),
				);
				for (const tool of saved) {
					const workflowTrigger = triggerByWorkflowId.get(tool.targetId ?? '');
					this.events.emit('mcp-server-tool-added', {
						...actor,
						serverId: server.id,
						toolId: tool.key,
						toolKind: tool.kind,
						draftSource: tool.draftSource,
						...(workflowTrigger && { workflowTrigger }),
					});
				}
				return saved.map((tool) =>
					toToolResponse(tool, brokenByWorkflowId.get(tool.targetId ?? '') ?? null),
				);
			},
		);
	}

	async listAgentCandidates(
		user: User,
		projectId: string,
		serverId: string,
	): Promise<McpServerAgentToolCandidate[]> {
		await this.assertCanAddAgents(user, projectId);
		const server = await this.findServer(projectId, serverId);
		const [agents, tools] = await Promise.all([
			this.agents.list(projectId),
			this.tools.listByVersion(server.versionId),
		]);
		const added = targetIdsOf(tools, 'agent');
		return agents
			.map((agent) => ({
				...agent,
				reason: added.has(agent.agentId) ? ('already_added' as const) : agent.reason,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async addAgentTool(
		user: User,
		projectId: string,
		serverId: string,
		agentId: string,
		actor: McpServerActor,
		options?: {
			toolName?: string;
			description?: string;
			draftSource?: McpServerToolDraftSource;
			/** The UI adds a draft agent as a broken tool. MCP clients pass false to refuse it. */
			allowDraft?: boolean;
			draftVersionId?: string;
		},
	): Promise<McpServerToolResponse> {
		return await this.withFailureEvent(
			'add_tool',
			actor,
			{ serverId, toolKind: 'agent' },
			async () => {
				await this.assertCanAddAgents(user, projectId);
				const server = await this.findServer(projectId, serverId);
				const existing = await this.tools.listByVersion(server.versionId);
				if (targetIdsOf(existing, 'agent').has(agentId)) {
					throw new McpServerAgentToolTakenError(agentId);
				}
				const described = await this.agents.describe(projectId, agentId, {
					allowDraft: options?.allowDraft ?? true,
				});
				if (!described.callable) {
					throw new BadRequestError(agentRefusalMessage(agentId, described.reason));
				}
				const taken = new Set(existing.map((tool) => tool.toolName));
				if (options?.toolName !== undefined && taken.has(options.toolName)) {
					throw new McpServerToolNameTakenError();
				}
				const rawDescription = options?.description ?? described.description ?? '';
				const newTool = {
					agentId,
					toolName: options?.toolName ?? uniqueToolName(toToolName(described.name), taken),
					description: rawDescription.trim().slice(0, MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH),
					...(options?.draftSource ? { draftSource: options.draftSource } : {}),
				};
				const saved = await this.saveDraft(
					projectId,
					server.id,
					actor,
					options?.draftVersionId,
					async (draft) => await this.tools.addAgentTool(draft, newTool, draft.ctx),
				);
				this.events.emit('mcp-server-tool-added', {
					...actor,
					serverId: server.id,
					toolId: saved.key,
					toolKind: saved.kind,
					draftSource: saved.draftSource,
				});
				return toToolResponse(saved, described.reason ?? null);
			},
		);
	}

	async addNodeTool(
		user: User,
		projectId: string,
		serverId: string,
		node: McpServerNodeTool,
		actor: McpServerActor,
		draftVersionId?: string,
	): Promise<McpServerToolResponse> {
		return await this.withFailureEvent(
			'add_tool',
			actor,
			{ serverId, toolKind: 'node' },
			async () => {
				const server = await this.findServer(projectId, serverId);
				const description = await this.checkNode(user, projectId, node);
				const newTool = {
					toolName: await this.nodeToolName(server.versionId, node.name),
					description,
					node,
				};
				const saved = await this.saveDraft(
					projectId,
					server.id,
					actor,
					draftVersionId,
					async (draft) => await this.tools.addNodeTool(draft, newTool, draft.ctx),
				);
				this.events.emit('mcp-server-tool-added', {
					...actor,
					serverId: server.id,
					toolId: saved.key,
					toolKind: saved.kind,
					draftSource: saved.draftSource,
				});
				return toToolResponse(saved, null);
			},
		);
	}

	async updateNodeTool(
		user: User,
		projectId: string,
		serverId: string,
		toolId: string,
		node: McpServerNodeTool,
		actor: McpServerActor,
		draftVersionId?: string,
	): Promise<McpServerToolResponse> {
		const meta: { serverId: string; toolKind?: McpServerToolKind } = { serverId };
		return await this.withFailureEvent('update_tool', actor, meta, async () => {
			const tool = await this.findTool(projectId, serverId, toolId);
			meta.toolKind = tool.kind;
			if (tool.kind !== 'node') throw new BadRequestError('Only a node tool has a node.');
			const description = await this.checkNode(user, projectId, node);
			const prevNode = readNodeTool(tool.toolData);
			const toolName =
				prevNode?.name === node.name
					? tool.toolName
					: await this.nodeToolName(tool.versionId, node.name, tool.key);
			const updated = await this.saveDraft(
				projectId,
				tool.serverId,
				actor,
				draftVersionId,
				async (draft) =>
					await this.tools.updateInVersion(
						draft.versionId,
						tool.key,
						{ toolName, description, toolData: { node } },
						draft.ctx,
					),
			);
			if (!updated) throw new McpServerToolNotFoundError();
			const fields: McpServerToolUpdatedField[] = [
				...(toolName !== tool.toolName ? (['tool_name'] as const) : []),
				...(description !== tool.description ? (['description'] as const) : []),
			];
			if (
				fields.length === 0 ||
				JSON.stringify(prevNode?.nodeParameters) !== JSON.stringify(node.nodeParameters) ||
				JSON.stringify(prevNode?.credentials) !== JSON.stringify(node.credentials)
			) {
				fields.push('inputs');
			}
			this.events.emit('mcp-server-tool-updated', {
				...actor,
				serverId: updated.serverId,
				toolId: updated.key,
				toolKind: updated.kind,
				fields,
				draftSource: updated.draftSource,
			});
			return toToolResponse(updated, null);
		});
	}

	private async nodeToolName(
		versionId: string,
		nodeName: string,
		exceptToolKey?: string,
	): Promise<string> {
		const others = await this.tools.listByVersion(versionId);
		const taken = new Set(
			others.filter((other) => other.key !== exceptToolKey).map((other) => other.toolName),
		);
		return uniqueToolName(toToolName(nodeName), taken);
	}

	async checkNodeTool(user: User, projectId: string, node: McpServerNodeTool): Promise<void> {
		await this.checkNode(user, projectId, node);
	}

	private async checkNode(user: User, projectId: string, node: McpServerNodeTool): Promise<string> {
		const check = await this.nodes.check(user, projectId, node);
		if (!check.ok) throw new BadRequestError(check.message);
		return check.description.slice(0, MCP_SERVER_TOOL_DESCRIPTION_MAX_LENGTH);
	}

	/**
	 * `draftSource` says who wrote the new text, so the analysis of AI drafts sees it: `edited`
	 * for the builder in the UI, `ai` for the n8n Assistant after the approval of the builder.
	 * A change of only the input settings keeps `draftSource`, because it is not the tool text.
	 */
	async updateTool(
		projectId: string,
		serverId: string,
		toolId: string,
		changes: UpdateMcpServerToolDto,
		actor: McpServerActor,
		draftSource: Extract<McpServerToolDraftSource, 'ai' | 'edited'> = 'edited',
	): Promise<McpServerToolResponse> {
		const meta: { serverId: string; toolKind?: McpServerToolKind } = { serverId };
		const saved = await this.withFailureEvent('update_tool', actor, meta, async () => {
			const tool = await this.findTool(projectId, serverId, toolId);
			meta.toolKind = tool.kind;
			if (tool.kind === 'skill') {
				throw new BadRequestError(
					'A skill keeps its own name and description. Edit the skill instead.',
				);
			}
			if (tool.kind === 'collection') {
				throw new BadRequestError(
					'A collection keeps its own name and description. Edit the collection instead.',
				);
			}
			if (tool.kind === 'node') {
				throw new McpServerNodeToolTextFixedError();
			}
			const { inputs, draftVersionId, ...textChanges } = changes;
			const textChanged =
				textChanges.toolName !== undefined || textChanges.description !== undefined;
			const toolData =
				inputs && Object.keys(inputs).length > 0
					? await this.inputSettingsChange(projectId, tool, inputs)
					: undefined;
			const fields: McpServerToolUpdatedField[] = [
				...(textChanges.toolName !== undefined ? (['tool_name'] as const) : []),
				...(textChanges.description !== undefined ? (['description'] as const) : []),
				...(toolData ? (['inputs'] as const) : []),
			];
			const update: McpServerToolChanges = {
				...textChanges,
				...(textChanged && { draftSource }),
				...(toolData && { toolData }),
			};
			const updated =
				textChanged || toolData
					? await this.saveDraft(
							projectId,
							tool.serverId,
							actor,
							draftVersionId,
							async (draft) =>
								await this.tools.updateInVersion(draft.versionId, tool.key, update, draft.ctx),
						)
					: tool;
			if (!updated) throw new McpServerToolNotFoundError();
			if (fields.length > 0) {
				this.events.emit('mcp-server-tool-updated', {
					...actor,
					serverId: updated.serverId,
					toolId: updated.key,
					toolKind: updated.kind,
					fields,
					draftSource: updated.draftSource,
				});
			}
			return updated;
		});
		// The change is saved. A failed read of the response is not a failed builder action.
		return toToolResponse(saved, await this.brokenReason(projectId, saved));
	}

	/**
	 * The new `toolData` with the given input settings, or `undefined` when no given input is in
	 * the trigger. Names that the trigger does not declare are ignored. Fixed values must match the
	 * declared trigger input type. Other inputs keep their settings.
	 */
	private async inputSettingsChange(
		projectId: string,
		tool: McpServerTool,
		inputs: NonNullable<UpdateMcpServerToolDto['inputs']>,
	): Promise<WorkflowToolData | undefined> {
		if (tool.kind !== 'workflow' || !tool.targetId) {
			throw new BadRequestError('Only a workflow tool has input settings.');
		}
		const declared = new Map(
			(await this.workflows.listInputs(projectId, tool.targetId)).map((field) => [
				field.name,
				field.type,
			]),
		);
		const settings = readInputSettings(tool.toolData);
		let changed = false;
		for (const [name, setting] of Object.entries(inputs)) {
			const type = declared.get(name);
			if (!type) continue;
			if (setting.mode === 'fixed' && !isValidFixedInputValue(setting.value, type)) {
				throw new BadRequestError(
					`The fixed value for input "${name}" does not match its type "${type}".`,
				);
			}
			settings.set(name, setting);
			changed = true;
		}
		return changed ? writeInputSettings(settings) : undefined;
	}

	/**
	 * Writes the tool name, the description, and the description of each input with the n8n
	 * Assistant, in one model call. With `field`, only that field changes: for `inputDescription`,
	 * the description of the input `inputName`. With `persist: false`, returns the drafted text
	 * without saving it to the database so a modal can apply it only on Save. Without the
	 * Assistant, the tool keeps its text. A draft that breaks the rules gives an error, and the
	 * tool keeps its text.
	 */
	async draftTool(
		user: User,
		projectId: string,
		serverId: string,
		toolId: string,
		actor: McpServerActor,
		field?: McpServerToolDraftField,
		options?: { persist?: boolean; inputName?: string; draftVersionId?: string },
	): Promise<McpServerToolDraftResponse> {
		const tool = await this.findTool(projectId, serverId, toolId);
		if (tool.kind === 'skill' || tool.kind === 'collection') {
			throw new BadRequestError('A skill or a collection keeps its own text, so it gets no draft.');
		}
		if (tool.kind === 'node') {
			throw new McpServerNodeToolTextFixedError();
		}
		if (tool.kind === 'agent') await this.assertCanAddAgents(user, projectId);
		const startedAt = Date.now();
		const track = (status: McpServerToolDraftStatus) =>
			this.events.emit('mcp-server-tool-drafted', {
				...actor,
				serverId: tool.serverId,
				field: field ?? 'both',
				stage: 'tool',
				status,
				durationMs: Math.max(0, Date.now() - startedAt),
			});
		if (!(await this.textDrafts.isAvailable(user))) {
			track('not_available');
			return {
				status: 'not_available',
				tool: toToolResponse(tool, await this.brokenReason(projectId, tool)),
			};
		}
		let prepared: DraftInput;
		switch (tool.kind) {
			case 'agent':
				prepared = await this.agentDraftInput(projectId, tool, field);
				break;
			default:
				prepared = await this.workflowDraftInput(projectId, tool, field, options?.inputName);
		}

		const drafted = await this.runDraftModelCall(
			user,
			prepared.source,
			prepared.request,
			prepared.inputNames,
			{ serverId: tool.serverId, toolId: tool.key, track },
		);
		if (drafted.status === 'not_available') {
			return { status: 'not_available', tool: toToolResponse(tool, null) };
		}
		const updated =
			options?.persist === false
				? await this.previewDraft(tool, drafted.draft)
				: await this.saveToolDraft(
						projectId,
						tool,
						drafted.draft,
						actor,
						field,
						options?.draftVersionId,
					);
		track('drafted');
		return {
			status: 'drafted',
			tool: toToolResponse(updated, null),
			...(drafted.draft.inputDescriptions && {
				inputDescriptions: drafted.draft.inputDescriptions,
			}),
		};
	}

	private async workflowDraftInput(
		projectId: string,
		tool: McpServerTool,
		field: McpServerToolDraftField | undefined,
		inputName: string | undefined,
	): Promise<DraftInput> {
		if (tool.kind !== 'workflow' || !tool.targetId) {
			throw new BadRequestError('Only a workflow tool gets a draft.');
		}
		const described = await this.workflows.describe(projectId, tool.targetId);
		if (!described.callable) {
			throw new BadRequestError(
				`The tool is broken (${toBrokenReason(described.reason)}), so n8n cannot write a draft.`,
			);
		}

		const declaredInputs = inputNamesOf(described.inputSchema);
		const settings = readInputSettings(tool.toolData);
		// The model sees the inputs that AI clients see, so it does not describe a fixed input.
		const clientInputSchema = applyInputSettings(described.inputSchema, settings);
		const current = { toolName: tool.toolName, description: tool.description };
		let request: ToolDraftRequest | undefined;
		let inputNames = inputNamesOf(clientInputSchema);
		if (field === 'inputDescription') {
			if (inputName === undefined || !declaredInputs.includes(inputName)) {
				throw new BadRequestError(
					`The trigger of the workflow has no input "${inputName ?? ''}", so n8n cannot write a draft.`,
				);
			}
			const existing = settings.get(inputName);
			inputNames = [inputName];
			request = {
				field,
				current,
				input: {
					name: inputName,
					description: existing?.mode === 'ai' ? existing.description : '',
				},
			};
		} else if (field) {
			request = { field, current };
		}
		return {
			source: {
				workflowName: described.name,
				workflowDescription: described.description,
				inputSchema: clientInputSchema,
				...(described.inputLabels ? { inputLabels: described.inputLabels } : {}),
				nodeNames: described.nodeNames,
			},
			request,
			inputNames,
		};
	}

	private async agentDraftInput(
		projectId: string,
		tool: McpServerTool,
		field: McpServerToolDraftField | undefined,
	): Promise<DraftInput> {
		if (!tool.targetId) throw new BadRequestError('The tool has no agent.');
		if (field === 'inputDescription') {
			throw new BadRequestError('An agent tool has no inputs to describe.');
		}
		const described = await this.agents.describe(projectId, tool.targetId);
		if (!described.callable) {
			throw new BadRequestError(
				`The tool is broken (${toAgentBrokenReason(described.reason)}), so n8n cannot write a draft.`,
			);
		}
		return {
			source: { agentName: described.name, agentDescription: described.description },
			request: field
				? { field, current: { toolName: tool.toolName, description: tool.description } }
				: undefined,
			inputNames: [],
		};
	}

	async draftAgentTool(
		user: User,
		projectId: string,
		serverId: string,
		input: {
			agentId: string;
			field?: Exclude<McpServerToolDraftField, 'inputDescription'>;
			current?: { toolName: string; description: string };
		},
		actor: McpServerActor,
	): Promise<McpServerWorkflowToolDraftResponse> {
		await this.assertCanAddAgents(user, projectId);
		const server = await this.findServer(projectId, serverId);
		const startedAt = Date.now();
		const track = (status: McpServerToolDraftStatus) =>
			this.events.emit('mcp-server-tool-drafted', {
				...actor,
				serverId: server.id,
				field: input.field ?? 'both',
				stage: 'add_step',
				status,
				durationMs: Math.max(0, Date.now() - startedAt),
			});
		if (!(await this.textDrafts.isAvailable(user))) {
			track('not_available');
			return { status: 'not_available' };
		}
		const described = await this.agents.describe(projectId, input.agentId, { allowDraft: true });
		if (!described.callable) {
			throw new BadRequestError(agentRefusalMessage(input.agentId, described.reason));
		}
		const drafted = await this.runDraftModelCall(
			user,
			{ agentName: described.name, agentDescription: described.description },
			input.field
				? {
						field: input.field,
						current: input.current ?? {
							toolName: toToolName(described.name),
							description: described.description ?? '',
						},
					}
				: undefined,
			[],
			{ serverId: server.id, track },
		);
		if (drafted.status === 'not_available') return { status: 'not_available' };
		const response = await this.addStepDraftResponse(server.versionId, drafted.draft);
		track('drafted');
		return response;
	}

	/**
	 * Drafts the name, the description, and the input descriptions for a workflow in the add
	 * step, before saving the tool. With `field`, only that field. Accepts unpublished workflows
	 * that have a valid draft version.
	 */
	async draftWorkflowTool(
		user: User,
		projectId: string,
		serverId: string,
		input: {
			workflowId: string;
			field?: Exclude<McpServerToolDraftField, 'inputDescription'>;
			current?: { toolName: string; description: string };
		},
		actor: McpServerActor,
	): Promise<McpServerWorkflowToolDraftResponse> {
		const server = await this.findServer(projectId, serverId);
		const startedAt = Date.now();
		const track = (status: McpServerToolDraftStatus) =>
			this.events.emit('mcp-server-tool-drafted', {
				...actor,
				serverId: server.id,
				field: input.field ?? 'both',
				stage: 'add_step',
				status,
				durationMs: Math.max(0, Date.now() - startedAt),
			});
		if (!(await this.textDrafts.isAvailable(user))) {
			track('not_available');
			return { status: 'not_available' };
		}
		const described = await this.workflows.describe(projectId, input.workflowId, {
			allowDraft: true,
		});
		if (!described.callable) {
			const reason = UNAVAILABLE_REASONS[described.reason];
			throw new BadRequestError(
				reason
					? `The workflow "${input.workflowId}" cannot be a tool: ${reason}.`
					: `The project has no workflow "${input.workflowId}".`,
			);
		}

		const drafted = await this.runDraftModelCall(
			user,
			{
				workflowName: described.name,
				workflowDescription: described.description,
				inputSchema: described.inputSchema,
				nodeNames: described.nodeNames,
			},
			input.field
				? {
						field: input.field,
						current: input.current ?? {
							toolName: toToolName(described.name),
							description: described.description ?? '',
						},
					}
				: undefined,
			input.field ? [] : inputNamesOf(described.inputSchema),
			{ serverId: server.id, workflowId: input.workflowId, track },
		);
		if (drafted.status === 'not_available') {
			return { status: 'not_available' };
		}
		const response = await this.addStepDraftResponse(server.versionId, drafted.draft);
		track('drafted');
		return response;
	}

	private async addStepDraftResponse(
		versionId: string,
		draft: ToolDraft,
	): Promise<McpServerWorkflowToolDraftResponse> {
		const response: McpServerWorkflowToolDraftResponse = { status: 'drafted' };
		if (draft.toolName !== undefined) {
			const existing = await this.tools.listByVersion(versionId);
			const taken = new Set(existing.map((tool) => tool.toolName));
			response.toolName = uniqueToolName(draft.toolName, taken);
		}
		if (draft.description !== undefined) {
			response.description = draft.description;
		}
		if (draft.inputDescriptions) {
			response.inputDescriptions = draft.inputDescriptions;
		}
		return response;
	}

	private async runDraftModelCall(
		user: User,
		context: Parameters<typeof buildToolDraftPrompt>[0],
		request: ToolDraftRequest | undefined,
		inputNames: string[],
		meta: {
			serverId: string;
			toolId?: string;
			workflowId?: string;
			track: (status: McpServerToolDraftStatus) => void;
		},
	): Promise<{ status: 'not_available' } | { status: 'drafted'; draft: ToolDraft }> {
		const prompt = buildToolDraftPrompt(context, request);
		let result: TextDraftResult;
		try {
			result = await this.textDrafts.draft(user, prompt);
		} catch {
			meta.track('model_failed');
			throw new McpServerToolDraftUnavailableError();
		}
		if (result.status === 'not_available') {
			meta.track('not_available');
			return { status: 'not_available' };
		}
		if (result.status === 'no_credits') {
			meta.track('no_credits');
			throw new PaymentRequiredError(
				'You have no n8n Assistant credits left, so n8n cannot write a draft.',
			);
		}

		const answer = parseToolDraftAnswer(result.text, request?.field, inputNames);
		if (!answer.ok) {
			this.logger.warn('The draft of a custom MCP server tool broke the rules', {
				serverId: meta.serverId,
				...(meta.toolId ? { toolId: meta.toolId } : {}),
				...(meta.workflowId ? { workflowId: meta.workflowId } : {}),
				error: answer.error,
			});
			meta.track('invalid_answer');
			throw new McpServerToolDraftUnavailableError(answer.error);
		}
		return { status: 'drafted', draft: answer.draft };
	}

	/** Builds the drafted tool response without persisting it, still avoiding sibling name collisions. */
	private async previewDraft(tool: McpServerTool, draft: ToolDraft): Promise<McpServerTool> {
		let toolName = tool.toolName;
		if (draft.toolName !== undefined) {
			const others = await this.tools.listByVersion(tool.versionId);
			const taken = new Set(
				others.filter((other) => other.key !== tool.key).map((other) => other.toolName),
			);
			toolName = uniqueToolName(draft.toolName, taken);
		}
		return {
			...tool,
			toolName,
			description: draft.description ?? tool.description,
			draftSource: 'ai',
		};
	}

	/**
	 * A drafted name that another tool of the server has gets `_2`, `_3`, and so on. The first
	 * draft (no `field`) writes an input description only where the builder has none.
	 */
	private async saveToolDraft(
		projectId: string,
		tool: McpServerTool,
		draft: ToolDraft,
		actor: McpServerActor,
		field?: McpServerToolDraftField,
		draftVersionId?: string,
	): Promise<McpServerTool> {
		const { inputDescriptions, ...text } = draft;
		for (let attempt = 1; ; attempt++) {
			try {
				return await this.saveDraft(
					projectId,
					tool.serverId,
					actor,
					draftVersionId,
					async ({ versionId, ctx }) => {
						const changes: McpServerToolChanges = {
							...text,
							// The description of one input is not the tool text.
							...(field !== 'inputDescription' && { draftSource: 'ai' }),
						};
						if (draft.toolName !== undefined) {
							const others = await this.tools.listByVersion(versionId, ctx);
							const taken = new Set(
								others.filter((other) => other.key !== tool.key).map((other) => other.toolName),
							);
							changes.toolName = uniqueToolName(draft.toolName, taken);
						}
						// The model call takes seconds. Input settings come from the row at write time, so
						// a fixed value that the builder saved meanwhile stays fixed.
						return await this.tools.updateInVersionFromCurrent(
							versionId,
							tool.key,
							(current) => {
								const toolData = inputDescriptions
									? draftedInputSettings(
											current.toolData,
											inputDescriptions,
											field === 'inputDescription',
										)
									: undefined;
								return { ...changes, ...(toolData && { toolData }) };
							},
							ctx,
						);
					},
				);
			} catch (error) {
				if (!(error instanceof McpServerToolNameTakenError) || attempt >= DRAFT_SAVE_ATTEMPTS)
					throw error;
			}
		}
	}

	/**
	 * Writes the change of `apply` to a new draft of the server. `null` from `apply` means that the
	 * tool is gone: nothing is saved, and the answer is 404.
	 */
	private async saveDraft<T>(
		projectId: string,
		serverId: string,
		actor: McpServerActor,
		seenDraftVersionId: string | undefined,
		apply: (draft: McpServerDraft) => Promise<T | null>,
	): Promise<T> {
		const { result } = await this.drafts.save(
			projectId,
			serverId,
			{ seenDraftVersionId, userId: actor.userId },
			async (draft) => {
				const value = await apply(draft);
				if (value === null) throw new McpServerToolNotFoundError();
				return value;
			},
		);
		return result;
	}

	async removeTool(
		projectId: string,
		serverId: string,
		toolId: string,
		actor: McpServerActor,
		draftVersionId?: string,
	): Promise<void> {
		const meta: { serverId: string; toolKind?: McpServerToolKind } = { serverId };
		await this.withFailureEvent('remove_tool', actor, meta, async () => {
			const tool = await this.findTool(projectId, serverId, toolId);
			meta.toolKind = tool.kind;
			const deleted = await this.saveDraft(
				projectId,
				tool.serverId,
				actor,
				draftVersionId,
				async (draft) =>
					(await this.tools.deleteInVersion(draft.versionId, tool.key, draft.ctx)) || null,
			);
			if (deleted) {
				const toolAgeSeconds =
					tool.createdAt instanceof Date
						? Math.max(0, Math.floor((Date.now() - tool.createdAt.getTime()) / 1000))
						: 0;
				this.events.emit('mcp-server-tool-removed', {
					...actor,
					serverId: tool.serverId,
					toolId: tool.key,
					toolKind: tool.kind,
					toolAgeSeconds,
				});
			}
		});
	}

	/**
	 * Counts broken tools across the given active servers, grouped by broken reason.
	 * Uses the same per-tool checks as `listTools`, batched and cancellable for the daily snapshot.
	 */
	async countBrokenToolsByReason(
		servers: Array<{ id: string; projectId: string }>,
		toolsByServer: Map<string, McpServerTool[]>,
		signal?: AbortSignal,
	): Promise<Partial<Record<McpServerToolBrokenReason, number>>> {
		const counts: Partial<Record<McpServerToolBrokenReason, number>> = {};
		const increment = (reason: McpServerToolBrokenReason | null) => {
			if (reason) counts[reason] = (counts[reason] ?? 0) + 1;
		};

		for (const server of servers) {
			if (signal?.aborted) return counts;
			const serverTools = toolsByServer.get(server.id);
			if (!serverTools || serverTools.length === 0) continue;

			const skillChecks = await this.checkSkills(server.projectId, serverTools);
			const collectionChecks = await this.checkCollections(server.projectId, serverTools);
			for (let i = 0; i < serverTools.length; i += CHECK_BATCH_SIZE) {
				if (signal?.aborted) return counts;
				const batch = serverTools.slice(i, i + CHECK_BATCH_SIZE);
				const reasons = await Promise.all(
					batch.map(async (tool) => {
						if (tool.kind === 'skill') {
							const check = skillChecks.get(tool.targetId ?? '');
							return !check || !check.available ? (check?.reason ?? 'deleted') : null;
						}
						if (tool.kind === 'collection') {
							const check = collectionChecks.get(tool.targetId ?? '');
							return !check || !check.available ? (check?.reason ?? 'deleted') : null;
						}
						return await this.brokenReason(server.projectId, tool);
					}),
				);
				for (const reason of reasons) increment(reason);
			}
		}
		return counts;
	}

	private async withFailureEvent<T>(
		action: McpServerBuilderAction,
		actor: McpServerActor,
		meta: { serverId: string; toolKind?: McpServerToolKind },
		fn: () => Promise<T>,
	): Promise<T> {
		try {
			return await fn();
		} catch (error) {
			const { errorReason, errorName } = classifyMcpServerBuilderError(error);
			this.events.emit('mcp-server-builder-action-failed', {
				...actor,
				action,
				errorReason,
				errorName,
				// The id comes from the request path. Send only a valid id, never other text.
				...(isId(meta.serverId) && { serverId: meta.serverId }),
				...(meta.toolKind !== undefined && { toolKind: meta.toolKind }),
			});
			throw error;
		}
	}

	/**
	 * Checks access to agents and collections that the restore adds. The checks run before the save
	 * transaction. The save refuses the restore if the draft changed after these checks.
	 */
	async assertCanRestoreTools(
		user: User,
		{
			projectId,
			serverId,
			versionId,
			draftVersionId,
		}: { projectId: string; serverId: string; versionId: string; draftVersionId: string },
	): Promise<void> {
		const addedTargets = async (kind: 'agent' | 'collection') => {
			const targetsOf = async (id: string) => {
				const rows = await this.tools.listByVersionAndKind(id, kind);
				return new Set(
					rows.filter((tool) => tool.serverId === serverId).map((tool) => tool.targetId),
				);
			};
			const restored = await targetsOf(versionId);
			if (restored.size === 0) return [];
			const current = await targetsOf(draftVersionId);
			return [...restored].filter((id) => !current.has(id));
		};
		if ((await addedTargets('agent')).length > 0) await this.assertCanAddAgents(user, projectId);
		const collectionIds = await addedTargets('collection');
		if (collectionIds.length === 0) return;
		const readable = new Set(
			(await this.collections.search(user, projectId)).map((c) => c.collectionId),
		);
		if (collectionIds.some((id) => id === null || !readable.has(id))) {
			throw new ForbiddenError('You must be able to read each collection that you add.');
		}
	}

	private async assertCanAddAgents(user: User, projectId: string): Promise<void> {
		if (!(await this.agents.canAddAgents(user, projectId))) {
			throw new ForbiddenError(
				'You need the permission to list and run the agents of this project.',
			);
		}
	}

	private async findServer(projectId: string, serverId: string): Promise<McpServerRecord> {
		const server = isId(serverId) ? await this.servers.findInProject(projectId, serverId) : null;
		if (!server) throw new McpServerNotFoundError();
		return server;
	}

	private async findTool(
		projectId: string,
		serverId: string,
		toolId: string,
	): Promise<McpServerTool> {
		const server = await this.findServer(projectId, serverId);
		const tool = isId(toolId) ? await this.tools.findInVersion(server.versionId, toolId) : null;
		if (!tool) throw new McpServerToolNotFoundError();
		return tool;
	}

	/**
	 * `targetId` has no foreign key, so n8n finds out at read time if the workflow still fits.
	 * A tool with fixed inputs also loads the trigger inputs, because a fixed value can stop
	 * matching the type of its input after the workflow changes.
	 */
	private async brokenReason(
		projectId: string,
		tool: McpServerTool,
		ctx?: OperationContext,
	): Promise<McpServerToolBrokenReason | null> {
		if (tool.kind === 'node') {
			const node = readNodeTool(tool.toolData);
			return node ? await this.nodes.unavailableReason(projectId, node) : 'node_unavailable';
		}
		if (!tool.targetId) return null;
		switch (tool.kind) {
			case 'workflow':
				return await this.workflowBrokenReason(projectId, tool, tool.targetId, ctx);
			case 'agent': {
				const described = await this.agents.describe(projectId, tool.targetId, { ctx });
				return described.callable
					? (described.reason ?? null)
					: toAgentBrokenReason(described.reason);
			}
			default:
				return null;
		}
	}

	private async workflowBrokenReason(
		projectId: string,
		tool: McpServerTool,
		workflowId: string,
		ctx?: OperationContext,
	): Promise<McpServerToolBrokenReason | null> {
		const settings = readInputSettings(tool.toolData);
		const hasFixedInput = [...settings.values()].some((setting) => setting.mode === 'fixed');
		if (!hasFixedInput) {
			const check = await this.workflows.check(projectId, workflowId, ctx);
			return check.callable ? null : toBrokenReason(check.reason);
		}
		const described = await this.workflows.describe(projectId, workflowId, { ctx });
		if (!described.callable) return toBrokenReason(described.reason);
		return invalidFixedInputs(described.inputSchema, settings).length > 0
			? 'invalid_fixed_value'
			: null;
	}
}
