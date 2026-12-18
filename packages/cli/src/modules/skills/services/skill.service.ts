import {
	hasSkillInstructions,
	SaveSkillDto,
	SKILL_INSTRUCTIONS_REQUIRED_MESSAGE,
	skillNameKey,
	type AgentSkill,
	type CreateSkillDto,
	type ListSkillAgentsQueryDto,
	type ListSkillsQueryDto,
	type SkillCreateMethod,
	type SkillAgentOption,
	type SkillDetail,
	type SkillListCollapsedSource,
	type SkillListItem,
	type SkillListResponse,
	type SkillNewNameQueryDto,
	type SkillNewNameResponse,
	type SkillSaveResponse,
	type SkillSortOption,
	type SkillUserDto,
	type SkillVersionDetail,
	type SkillVersionListItem,
	type SkillVersionSummary,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { InstanceWriteAccessService, ProjectScopeService } from '@n8n/backend-services';
import {
	accountSummary,
	SharedWorkflowRepository,
	TransactionRunner,
	UserRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import {
	ConflictError,
	ForbiddenError,
	NotFoundError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { generateNanoId } from '@n8n/utils/generate-nano-id';

import type { SkillFrontmatter, SkillVersion } from '../database/entities/skill-version.entity';
import type { Skill, SkillSource } from '../database/entities/skill.entity';
import { SkillSourceRepository } from '../database/repositories/skill-source.repository';
import {
	SkillRepository,
	type SkillGroupSize,
	type SkillListSort,
	type SkillMatchFilter,
	type SkillVisibility,
} from '../database/repositories/skill.repository';
import { SkillNameTakenError } from '../errors/skill-name-taken.error';
import { SkillSyncedError } from '../errors/skill-synced.error';
import { SkillSourceClientRegistry } from '../sources/skill-source-client-registry.service';
import { skillSourceRepositoryKey } from '../sources/skill-source-client';
import {
	isSameSkillTarget,
	skillScopeOf,
	syncedSourceLabel,
	toAgentSkill,
	toLatestSkill,
	toSkillContent,
	trimmedName,
	withTrimmedName,
	type LatestSkill,
	type McpServerSkillOption,
	type McpServerSkillCheck,
	type McpSkillContent,
	type McpSkillFile,
	type McpSkillListItem,
	type ResolvedSkillRow,
	type SkillAvailability,
	type SkillMoveOptions,
	type SkillSaveResult,
	type SkillTarget,
	type SkillUpdate,
} from '../utils/skill-content';
import { compareSkillFilePaths, skillContentHash } from '../utils/skill-content-hash';
import { skillGroupPage, type SkillSourceGroup } from '../utils/skill-group-page';
import { getSkillHash } from '../utils/skill-hash';
import {
	normalizeSkillSnapshotId,
	planSkillSnapshotWrites,
	prepareSkillSnapshotImport,
	type SkillSnapshotImportInput,
	type SkillSnapshotImportResult,
	type SkillSnapshotMapping,
} from '../utils/skill-snapshot-import';
import { withUnsentSkillFiles } from '../utils/skill-model-update';
import { withSkillWorkflowMentionHint } from '../utils/skill-workflow-mention-hint';
import {
	addedWorkflowMentionIds,
	hasWorkflowMentions,
	INSTANCE_SKILL_WORKFLOWS_MESSAGE,
	mentionedWorkflowIds,
	skillWithWorkflowsMoveMessage,
} from '../utils/skill-workflow-mentions';
import { SkillAccessService } from './skill-access.service';
import { SkillRuntimeService } from './skill-runtime.service';
import { SkillSyncGate } from './skill-sync-gate';
import { WorkflowsInSkillsFlagGate } from './workflows-in-skills-flag-gate';
import { SkillSyncedFromService } from './skill-synced-from.service';
import {
	blocksDelete,
	deleteRefusalMessage,
	findLosingAgents,
	isNameTaken,
	losingAgentsMessage,
	nextFreeName,
	type VisibleProjects,
} from './skill.policy';
import { SkillUsageProxy } from './skill-usage-proxy.service';
import {
	SkillsTelemetry,
	type SkillTelemetryMethod,
	type SkillTelemetryRef,
	type SkillTelemetrySource,
} from './skills-telemetry.service';

const LIST_SORTS: Record<SkillSortOption, SkillListSort> = {
	'name:asc': { by: 'name', order: 'ASC' },
	'name:desc': { by: 'name', order: 'DESC' },
	'updatedAt:asc': { by: 'updatedAt', order: 'ASC' },
	'updatedAt:desc': { by: 'updatedAt', order: 'DESC' },
};

/**
 * Orders source groups for an update sort: by the newest skill when descending, by the
 * oldest when ascending. A source without matching skills goes after the others. A name
 * sort leaves the groups in repository order.
 */
function compareByUpdate(
	a: SkillGroupSize | undefined,
	b: SkillGroupSize | undefined,
	sort: SkillListSort | undefined,
): number {
	if (sort?.by === 'name') return 0;
	if (!a || !b) return Number(!a) - Number(!b);
	return sort?.order === 'ASC'
		? a.firstUpdatedAt - b.firstUpdatedAt
		: b.lastUpdatedAt - a.lastUpdatedAt;
}

function toMcpSkillContent(row: ResolvedSkillRow): McpSkillContent {
	return {
		id: row.skill.id,
		projectId: row.skill.projectId,
		versionId: row.version.id,
		skill: toAgentSkill(row),
	};
}

function assertUnchangedSince(
	latest: ResolvedSkillRow,
	baseVersionId: string | null | undefined,
	checkedTarget: SkillTarget | undefined,
): void {
	if (checkedTarget && !isSameSkillTarget(latest.skill, checkedTarget)) {
		throw new ConflictError('The skill scope changed. Reload the skill and try again.');
	}
	if (baseVersionId !== undefined && baseVersionId !== latest.version.id) {
		throw new ConflictError(
			'The skill was changed somewhere else. Reload to get the latest version.',
		);
	}
}

function createMethodOf(
	source: SkillTelemetrySource,
	method: SkillCreateMethod | undefined,
): SkillTelemetryMethod {
	if (source === 'ui') return method ?? 'manual';
	if (source === 'api') return 'api';
	return 'ai';
}

function assertHasInstructions(skill: AgentSkill): void {
	if (!hasSkillInstructions(skill.instructions)) {
		throw new UserError(SKILL_INSTRUCTIONS_REQUIRED_MESSAGE);
	}
}

function toVersionSummary(
	version: Pick<SkillVersion, 'id' | 'version' | 'createdById' | 'createdAt' | 'versionNote'>,
	users: Map<string, SkillUserDto>,
): SkillVersionSummary {
	return {
		id: version.id,
		version: version.version,
		createdBy: version.createdById ? (users.get(version.createdById) ?? null) : null,
		createdAt: version.createdAt.toISOString(),
		versionNote: version.versionNote,
	};
}

const STALE_SKILL_MESSAGE =
	'The skill was changed somewhere else. Reload to get the latest version.';

/**
 * User actions on skills and the rules of every write: list, read, create, save, move and
 * delete. REST, MCP tools, n8n Assistant tools and the agent builder call the same
 * methods. A user action takes the `User` and checks access through `SkillAccessService`.
 * A `*Trusted` write is for a caller that checked access itself and composes the write
 * into its own transaction. What depends on agents comes from `SkillUsageProxy`.
 */
@Service()
export class SkillService {
	constructor(
		private readonly logger: Logger,
		private readonly skillRepository: SkillRepository,
		private readonly txRunner: TransactionRunner,
		private readonly projectScopeService: ProjectScopeService,
		private readonly userRepository: UserRepository,
		private readonly skillUsage: SkillUsageProxy,
		private readonly skillAccess: SkillAccessService,
		private readonly skillRuntime: SkillRuntimeService,
		private readonly skillsTelemetry: SkillsTelemetry,
		private readonly syncedFrom: SkillSyncedFromService,
		private readonly sourceRepository: SkillSourceRepository,
		private readonly skillSyncGate: SkillSyncGate,
		private readonly sourceClients: SkillSourceClientRegistry,
		private readonly workflowsInSkillsFlagGate: WorkflowsInSkillsFlagGate,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
	) {}

	assertWritable(): void {
		if (this.instanceWriteAccess.isReadOnly()) {
			throw new ForbiddenError('Cannot modify Skills on a protected instance.');
		}
	}

	/** Callers must check access to each returned Skill before reading its content. */
	async findIdsInProjects(projectIds: string[]): Promise<string[]> {
		return await this.skillRepository.findIdsInProjects(projectIds);
	}

	async isSourceManaged(skillId: string, ctx: OperationContext = {}): Promise<boolean> {
		return await this.sourceRepository.isLinked(skillId, ctx);
	}

	async countFollowingAgents(skillId: string): Promise<number> {
		return (await this.skillUsage.findFollowingAgentIds(skillId, {})).length;
	}

	/** The caller checks delete access before opening its transaction. */
	async assertCanDelete(skillId: string, ctx: OperationContext = {}): Promise<void> {
		this.assertWritable();
		if ((await this.skillUsage.findUsingAgentIds(skillId, ctx)).length > 0) {
			throw new ConflictError('A consumer still uses this Skill. Remove its references first.');
		}
	}

	/** Recheck a reviewed deletion under the same lock used by Skill edits. */
	async deleteChecked(checked: LatestSkill, ctx: OperationContext): Promise<void> {
		await this.txRunner.run(ctx, async (txCtx) => {
			await this.skillRepository.lockForEdit([checked.id], txCtx);
			const latest = (await this.skillRepository.findLatestSaved([checked.id], txCtx)).get(
				checked.id,
			);
			if (!latest) throw new ConflictError('The Skill was removed after planning.');
			assertUnchangedSince(latest, checked.versionId, checked.target);
			await this.assertCanDelete(checked.id, txCtx);
			if (await this.isSourceManaged(checked.id, txCtx)) {
				throw new ConflictError('The destination Skill is managed by a source.');
			}
			await this.deleteSkill(checked.id, 'all', txCtx);
		});
	}

	// ---------------------------------------------------------------- user actions

	async list(user: User, query: ListSkillsQueryDto): Promise<SkillListResponse> {
		if (query.groupBy === 'source' || query.sourceIds) {
			this.skillSyncGate.assertEnabled();
		}
		if (query.attachableTo !== undefined && (query.scope || query.projectId || query.agentId)) {
			throw new UserError('Filter by attachableTo alone, without scope, projectId or agentId.');
		}
		const projectIds = await this.projectScopeService.getProjectIds(user, ['projectSkill:list']);
		// A project the user may not list answers like a project without skills.
		if (query.projectId && projectIds !== null && !projectIds.includes(query.projectId)) {
			return { count: 0, data: [] };
		}
		const [usedBySkillIds, attachableToProjectId] = await Promise.all([
			this.usedByFilter(user, query.agentId),
			this.attachTarget(query.attachableTo),
		]);
		if (usedBySkillIds === null) return { count: 0, data: [] };
		const visibility = visibilityOf(projectIds);
		const match: SkillMatchFilter = {
			scope: query.scope,
			projectId: query.projectId || undefined,
			attachableToProjectId,
			usedBySkillIds,
			createdById: query.createdById,
			sourceIds: query.sourceIds,
			search: query.search,
			sort: query.sortBy && LIST_SORTS[query.sortBy],
		};
		if (query.groupBy === 'source') {
			const page = await this.findGroupedPage(
				visibility,
				match,
				new Set(query.collapsedSourceIds ?? []),
				query.page ?? 0,
				query.take,
				query.focusSourceId,
			);
			return {
				count: page.count,
				data: await this.toListItems(user, page.skills),
				collapsedSources: page.collapsedSources,
				sourceRanges: page.sourceRanges,
				page: page.page,
				pageCount: page.pageCount,
			};
		}
		const { skills, count } = await this.skillRepository.findVisiblePage(visibility, {
			...match,
			skip: query.skip,
			take: query.take,
		});
		return { count, data: await this.toListItems(user, skills) };
	}

	private async findGroupedPage(
		visibility: SkillVisibility,
		match: SkillMatchFilter,
		collapsed: Set<string>,
		pageIndex: number,
		take: number | undefined,
		focusSourceId?: string,
	) {
		// Source searches and selections keep empty sources. Skill filters require a matching skill.
		const includeEmptySources =
			!match.createdById &&
			!match.usedBySkillIds &&
			!match.attachableToProjectId &&
			(Boolean(match.search || match.sourceIds) || (!match.scope && !match.projectId));
		const sources = (
			await this.sourceRepository.findVisibleSourcesForGrouping(visibility.projectIds)
		).filter(
			(source) =>
				(!match.sourceIds || match.sourceIds.includes(source.id)) &&
				(!match.projectId || source.projectId === match.projectId) &&
				(!match.scope || skillScopeOf(source) === match.scope),
		);
		const search = match.search?.toLowerCase();
		const searchSourceIds = search
			? sources
					.filter((source) =>
						this.sourceClients
							.get(source.type)
							?.describe(source.locator)
							.label.toLowerCase()
							.includes(search),
					)
					.map((source) => source.id)
			: undefined;
		const groupedMatch = { ...match, searchSourceIds };
		const sizes = new Map(
			(await this.skillRepository.findSourceGroupSizes(visibility, groupedMatch)).map((group) => [
				group.sourceId,
				group,
			]),
		);
		const groups: SkillSourceGroup[] = sources
			.filter(
				(source) =>
					sizes.has(source.id) ||
					(includeEmptySources && (!search || searchSourceIds?.includes(source.id))),
			)
			.map((source) => {
				const identity = this.sourceClients.get(source.type)?.identity(source.locator);
				return {
					id: source.id,
					repository: identity ? skillSourceRepositoryKey(identity) : source.type,
					path: identity?.path ?? '',
				};
			})
			.sort(
				(a, b) =>
					compareByUpdate(sizes.get(a.id), sizes.get(b.id), match.sort) ||
					a.repository.localeCompare(b.repository) ||
					a.path.localeCompare(b.path) ||
					a.id.localeCompare(b.id),
			)
			.map(({ id }) => ({ sourceId: id, count: sizes.get(id)?.count ?? 0 }));
		const localCount = sizes.get(null)?.count;
		if (localCount) groups.push({ sourceId: null, count: localCount });
		const page = skillGroupPage(groups, pageIndex, take, focusSourceId);
		const openGroups = page.groups.filter(
			(group) => group.take > 0 && !collapsed.has(group.sourceId),
		);
		const [sourceSkills, localSkills] = await Promise.all([
			this.skillRepository.findVisibleSourceSkills(
				visibility,
				groupedMatch,
				openGroups.map((group) => group.sourceId),
				{
					skip: openGroups[0]?.skip ?? 0,
					take: openGroups.reduce((total, group) => total + group.take, 0),
				},
			),
			page.localTake > 0
				? this.skillRepository.findVisibleSlice(visibility, {
						...groupedMatch,
						withoutSource: true,
						skip: page.localSkip,
						take: page.localTake,
					})
				: [],
		]);
		const collapsedSources: SkillListCollapsedSource[] = [];
		let index = 0;
		for (const group of page.groups) {
			if (group.count === 0 || collapsed.has(group.sourceId)) {
				collapsedSources.push({ sourceId: group.sourceId, index, skillCount: group.count });
			} else index += group.take;
		}
		return {
			skills: [...sourceSkills, ...localSkills],
			count: page.count,
			page: page.page,
			pageCount: page.pageCount,
			collapsedSources,
			sourceRanges: page.groups
				.filter((group) => group.take > 0)
				.map((group) => ({
					sourceId: group.sourceId,
					start: group.skip + 1,
					end: group.skip + group.take,
					total: group.count,
				})),
		};
	}

	/** The users who created a skill that the user may see, for the creator filter. */
	async listCreators(user: User): Promise<SkillUserDto[]> {
		const projectIds = await this.projectScopeService.getProjectIds(user, ['projectSkill:list']);
		const creatorIds = await this.skillRepository.findVisibleCreatorIds(visibilityOf(projectIds));
		return [...(await this.findCreators(creatorIds)).values()];
	}

	/** The agents the user may read, for the agent filter. Global readers see every agent. */
	async listAgents(user: User, query: ListSkillAgentsQueryDto): Promise<SkillAgentOption[]> {
		const projectIds = await this.projectScopeService.getProjectIds(user, ['agent:read']);
		return await this.skillUsage.findAgentSummaries(projectIds, {
			search: query.search,
			limit: query.take,
		});
	}

	/**
	 * One page of the latest saved versions the user may list, for the MCP skills extension.
	 * Reads no content for a version that `isKnown` accepts, so a repeated list reads no files.
	 */
	async listForMcp(
		user: User,
		skip: number,
		take: number,
		isKnown: (versionId: string) => boolean = () => false,
	): Promise<{ count: number; skills: McpSkillListItem[] }> {
		const projectIds = await this.projectScopeService.getProjectIds(user, ['projectSkill:list']);
		const page = await this.skillRepository.findVisiblePage(visibilityOf(projectIds), {
			skip,
			take,
			availableToMCP: true,
		});
		return { count: page.count, skills: await this.mcpListItems(page.skills, isKnown) };
	}

	/** The id of the latest version of each skill, keyed by skill id, for a custom MCP server. */
	async latestVersionIdsForMcpServer(
		skillIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string>> {
		if (skillIds.length === 0) return new Map();
		return await this.skillRepository.findLatestVersionIds(skillIds, ctx);
	}

	/**
	 * The latest saved version of these skills, in the given order, for one MCP list page.
	 * Reads no content for a version that `isKnown` accepts.
	 */
	private async mcpListItems(
		skills: Skill[],
		isKnown: (versionId: string) => boolean,
	): Promise<McpSkillListItem[]> {
		const versionIds = await this.skillRepository.findLatestVersionIds(
			skills.map((skill) => skill.id),
		);
		const rows = await this.skillRepository.findVersionsByIds(
			[...versionIds.values()].filter((versionId) => !isKnown(versionId)),
		);
		const hintsWorkflowMentions = await this.workflowsInSkillsFlagGate.isEnabled();
		const contents = new Map(
			[...rows].map(
				([versionId, row]) =>
					[versionId, withMentionHint(toMcpSkillContent(row), hintsWorkflowMentions)] as const,
			),
		);
		return skills.flatMap((skill) => {
			const versionId = versionIds.get(skill.id);
			if (!versionId) return [];
			const content = contents.get(versionId);
			return [{ id: skill.id, versionId, ...(content ? { content } : {}) }];
		});
	}

	/** The latest saved version of a project or instance skill, for the MCP skills extension. */
	async readForMcp(user: User, skillId: string): Promise<McpSkillContent | null> {
		const row = (await this.skillRepository.findLatestSaved([skillId])).get(skillId);
		if (
			!row ||
			!row.skill.availableToMCP ||
			!(await this.skillAccess.canAccess(user, row.skill, 'read'))
		) {
			return null;
		}
		return {
			...withMentionHint(toMcpSkillContent(row), await this.workflowsInSkillsFlagGate.isEnabled()),
			...(await this.mcpOriginOf(skillId)),
		};
	}

	/**
	 * One file of the latest saved version, for an MCP resource read. Reads the content of this
	 * file only, so a client that reads every file of a skill does not load the skill each time.
	 */
	async readFileForMcp(user: User, skillId: string, path: string): Promise<McpSkillFile | null> {
		const [skill] = await this.skillRepository.findByIds([skillId]);
		if (
			!skill ||
			!skill.availableToMCP ||
			!(await this.skillAccess.canAccess(user, skill, 'read'))
		) {
			return null;
		}
		return await this.latestMcpFile(skill, path);
	}

	// ---------------------------------------------------------- custom MCP servers

	/**
	 * Whether each skill can be a skill of a custom MCP server in this project. A server can
	 * serve a skill of the project or an instance skill. The server gives its skills to every
	 * person who connects, because its tools run as the project. `availableToMCP` does not apply.
	 * With `reader`, a skill that this user cannot read answers like a deleted one: a builder
	 * adds only the skills that they can read.
	 */
	async checkForMcpServer(
		projectId: string,
		skillIds: string[],
		reader?: User,
	): Promise<Map<string, McpServerSkillCheck>> {
		const ids = [...new Set(skillIds)];
		const [skills, summaries, canRead] = await Promise.all([
			this.skillRepository.findByIds(ids),
			this.skillRepository.findLatestSummaries(ids),
			reader ? this.skillAccess.accessCheck(reader, 'read') : () => true,
		]);
		const byId = new Map(skills.map((skill) => [skill.id, skill]));
		return new Map(
			ids.map((skillId): [string, McpServerSkillCheck] => {
				const skill = byId.get(skillId);
				const summary = summaries.get(skillId);
				if (!skill || !summary || !canRead(skill)) {
					return [skillId, { available: false, reason: 'deleted' }];
				}
				if (!isServableBy(skill, projectId)) {
					return [skillId, { available: false, reason: 'moved' }];
				}
				return [
					skillId,
					{
						available: true,
						name: summary.name,
						description: summary.description,
						scope: skill.projectId ? 'project' : 'instance',
					},
				];
			}),
		);
	}

	/**
	 * The skills of the project and the instance skills, by name, for the skill picker of a server.
	 * The skills of the project are left out when `user` cannot read them.
	 */
	async searchForMcpServer(
		user: User,
		projectId: string,
		{ search, take }: { search?: string; take: number },
	): Promise<{ count: number; skills: McpServerSkillOption[] }> {
		const canReadProject = await this.skillAccess.canAccess(user, { projectId }, 'read');
		const visibility = visibilityOf(canReadProject ? [projectId] : []);
		const page = await this.skillRepository.findVisiblePage(visibility, {
			attachableToProjectId: projectId,
			search: search?.trim() || undefined,
			sort: { by: 'name', order: 'ASC' },
			skip: 0,
			take,
		});
		const summaries = await this.skillRepository.findLatestSummaries(
			page.skills.map((skill) => skill.id),
		);
		return {
			count: page.count,
			skills: page.skills.flatMap((skill) => {
				const summary = summaries.get(skill.id);
				if (!summary) return [];
				return [
					{
						id: skill.id,
						name: summary.name,
						description: summary.description,
						scope: skill.projectId ? ('project' as const) : ('instance' as const),
					},
				];
			}),
		};
	}

	/**
	 * One page of the skills of a custom MCP server, in the order of `skillIds`. Skills that the
	 * server cannot serve are left out, as for `checkForMcpServer`.
	 */
	async listForMcpServer(
		projectId: string,
		skillIds: string[],
		skip: number,
		take: number,
		isKnown: (versionId: string) => boolean = () => false,
	): Promise<{ count: number; skills: McpSkillListItem[] }> {
		const servable = await this.servableSkills(projectId, skillIds);
		return {
			count: servable.length,
			skills: await this.mcpListItems(servable.slice(skip, skip + take), isKnown),
		};
	}

	/** The latest saved version of one skill of a custom MCP server. */
	async readForMcpServer(projectId: string, skillId: string): Promise<McpSkillContent | null> {
		const row = (await this.skillRepository.findLatestSaved([skillId])).get(skillId);
		if (!row || !isServableBy(row.skill, projectId)) return null;
		return withMentionHint(
			toMcpSkillContent(row),
			await this.workflowsInSkillsFlagGate.isEnabled(),
		);
	}

	/**
	 * The latest saved version of one skill of a custom MCP server, as the builder sees it.
	 * `null` when `user` cannot read the skill.
	 */
	async readForMcpServerBuilder(
		user: User,
		projectId: string,
		skillId: string,
	): Promise<McpSkillContent | null> {
		const row = (await this.skillRepository.findLatestSaved([skillId])).get(skillId);
		if (!row || !isServableBy(row.skill, projectId)) return null;
		if (!(await this.skillAccess.canAccess(user, row.skill, 'read'))) return null;
		return toMcpSkillContent(row);
	}

	/** One file of the latest saved version of one skill of a custom MCP server. */
	async readFileForMcpServer(
		projectId: string,
		skillId: string,
		path: string,
	): Promise<McpSkillFile | null> {
		const [skill] = await this.skillRepository.findByIds([skillId]);
		if (!skill || !isServableBy(skill, projectId)) return null;
		return await this.latestMcpFile(skill, path);
	}

	private async servableSkills(projectId: string, skillIds: string[]): Promise<Skill[]> {
		const ids = [...new Set(skillIds)];
		const byId = new Map(
			(await this.skillRepository.findByIds(ids)).map((skill) => [skill.id, skill]),
		);
		return ids.flatMap((skillId) => {
			const skill = byId.get(skillId);
			return skill && isServableBy(skill, projectId) ? [skill] : [];
		});
	}

	private async latestMcpFile(skill: Skill, path: string): Promise<McpSkillFile | null> {
		const found = await this.skillRepository.findLatestFile(skill.id, path);
		if (!found) return null;
		const { name, file } = found;
		return {
			id: skill.id,
			projectId: skill.projectId,
			name,
			file: {
				path: file.path,
				content: file.content,
				...(file.isBinary ? { isBinary: true as const } : {}),
			},
			...(await this.mcpOriginOf(skill.id)),
		};
	}

	/** The origin is only for telemetry: a failed lookup must not break the read. */
	private async mcpOriginOf(skillId: string): Promise<Pick<McpSkillContent, 'origin'>> {
		const synced = await this.sourceRepository.findSyncedFrom(skillId).catch((error: unknown) => {
			this.logger.warn('Could not find the source of a synced skill', {
				skillId,
				error: ensureError(error).message,
			});
			return null;
		});
		if (!synced) return {};
		return {
			origin: { provider: synced.type, access: synced.credentialId ? 'credential' : 'public' },
		};
	}

	async get(user: User, skillId: string): Promise<SkillDetail> {
		return await this.toDetail(user, await this.skillAccess.requireAccess(user, skillId, 'read'));
	}

	/** A free name for a new skill. Needs the create permission there, so it shows no other scope. */
	async newName(user: User, query: SkillNewNameQueryDto): Promise<SkillNewNameResponse> {
		const target = await this.skillAccess.resolveCreateTarget(user, query);
		return { name: await this.freeName(query.name, target) };
	}

	async create(
		user: User,
		payload: CreateSkillDto,
		source: SkillTelemetrySource = 'ui',
	): Promise<SkillDetail> {
		this.assertWritable();
		const target = await this.skillAccess.resolveCreateTarget(user, payload);
		await this.skillAccess.assertCanReadMentionedWorkflows(user, payload.skill);
		const input = {
			checkNameTaken: true,
			target,
			skill: payload.skill,
			source,
			createdById: user.id,
		};
		const id =
			payload.availableToAssistant || payload.availableToMCP
				? await this.txRunner.run({}, async (ctx) => {
						const createdId = await this.createTrusted(input, ctx);
						if (payload.availableToAssistant) {
							await this.setAssistantAvailability(createdId, true, target, ctx);
						}
						if (payload.availableToMCP) {
							await this.setMcpAvailability(createdId, true, target, ctx);
						}
						return createdId;
					})
				: await this.createTrusted(input);
		await this.skillsTelemetry.created(
			user.id,
			[{ id, ...target }],
			source,
			createMethodOf(source, payload.method),
			await this.skillsTelemetry.experimentContext(user, payload.telemetry),
		);
		return await this.getAfterWrite(user, id);
	}

	/** No second access check: a custom role can create or move skills it cannot read later. */
	async getAfterWrite(user: User, skillId: string): Promise<SkillDetail> {
		const [skill] = await this.skillRepository.findByIds([skillId]);
		if (!skill) throw new NotFoundError('Skill not found');
		return await this.toDetail(user, skill);
	}

	/** Saves the changes as the next version. Unchanged content creates nothing. */
	async update(
		user: User,
		skillId: string,
		payload: SaveSkillDto,
		source: SkillTelemetrySource = 'ui',
		options: {
			/**
			 * For a caller that reads binary files without their content, such as a model. Its
			 * `references` replace the text files, and the binary files that it does not name stay.
			 */
			keepUnnamedBinaryFiles?: boolean;
		} = {},
	): Promise<SkillSaveResponse> {
		this.assertWritable();
		const skill = await this.skillAccess.requireAccess(user, skillId, 'update');
		const { scope, projectId, availableToAssistant, availableToMCP, ...update } = payload;
		if (options.keepUnnamedBinaryFiles && update.references) {
			const references = await this.withStoredBinaryFiles(skillId, update.references);
			const result = SaveSkillDto.schema.shape.references.safeParse(references);
			if (!result.success) {
				throw new UserError(`Invalid skill files: ${result.error.issues[0].message}`);
			}
			update.references = references;
		}
		const target = scope
			? await this.skillAccess.resolveCreateTarget(user, { scope, projectId })
			: undefined;
		const moves = target !== undefined && target.projectId !== skill.projectId;

		const checkedSource = moves ? await this.skillAccess.assertCanMove(user, skillId) : undefined;

		if (
			addedWorkflowMentionIds({
				instructions: update.instructions ?? '',
				references: update.references,
			}).length > 0
		) {
			const latest = (await this.findLatest([skillId])).get(skillId);
			if (latest) {
				if (getSkillHash(latest.skill) !== update.baseSkillHash) {
					throw new ConflictError(STALE_SKILL_MESSAGE);
				}
				await this.skillAccess.assertCanReadMentionedWorkflows(
					user,
					{
						instructions: update.instructions ?? latest.skill.instructions,
						references: update.references ?? latest.skill.references,
					},
					latest.skill,
				);
			}
		}

		if (!moves && availableToAssistant === undefined && availableToMCP === undefined) {
			const { followingAgentIds: _following, ...saved } = await this.saveTrusted(
				skillId,
				update,
				user.id,
			);
			if (saved.created) {
				// No move, so the skill stays where `requireAccess` read it.
				await this.skillsTelemetry.updated(user.id, skill, source, saved.version, false);
			}
			return { id: skillId, ...saved, skillHash: getSkillHash(saved.skill) };
		}

		// A refused move names only the agents the user may read, as the detail does.
		const agentProjectIds = await this.projectScopeService.getProjectIds(user, ['agent:read']);
		// Keep availability, scope, and content changes atomic. Move first so the name
		// check uses the destination scope.
		const { followingAgentIds, ...saved } = await this.txRunner.run({}, async (ctx) => {
			if (moves) {
				await this.moveTrusted(skillId, target, undefined, ctx, {
					nameAfterMove: update.name,
					contentAfterMove: { instructions: update.instructions, references: update.references },
					checkedSource,
					agentProjectIds: agentProjectIds ?? 'all',
				});
			}
			if (availableToAssistant !== undefined) {
				await this.setAssistantAvailability(skillId, availableToAssistant, target ?? skill, ctx);
			}
			if (availableToMCP !== undefined) {
				await this.setMcpAvailability(skillId, availableToMCP, target ?? skill, ctx);
			}
			return await this.saveTrusted(skillId, update, user.id, ctx);
		});
		// `saveTrusted` leaves the refresh to the caller when it joins a transaction.
		await this.refreshFollowingAgents(followingAgentIds);
		if (saved.created) {
			await this.skillsTelemetry.updated(
				user.id,
				target ? { id: skillId, ...target } : skill,
				source,
				saved.version,
				moves,
			);
		}
		return { id: skillId, ...saved, skillHash: getSkillHash(saved.skill) };
	}

	private async withStoredBinaryFiles(
		skillId: string,
		references: NonNullable<AgentSkill['references']>,
	): Promise<NonNullable<AgentSkill['references']>> {
		const latest = (await this.skillRepository.findLatestSaved([skillId])).get(skillId);
		const stored = (latest?.files ?? []).map((file) => ({
			path: file.path,
			content: file.content,
			...(file.isBinary ? { isBinary: true as const } : {}),
		}));
		return withUnsentSkillFiles(stored, references);
	}

	/** Every saved version of the skill, newest first, so the first one is the latest. Needs read access. */
	async listVersions(user: User, skillId: string): Promise<SkillVersionListItem[]> {
		await this.skillAccess.requireAccess(user, skillId, 'read');
		const versions = await this.skillRepository.findVersionList(skillId);
		const users = await this.findCreators(versions.flatMap((version) => version.createdById ?? []));
		return versions.map((version, index) => ({
			...toVersionSummary(version, users),
			isLatest: index === 0,
		}));
	}

	/** One saved version with its content. Needs read access. */
	async getVersion(user: User, skillId: string, version: number): Promise<SkillVersionDetail> {
		await this.skillAccess.requireAccess(user, skillId, 'read');
		const row = await this.skillRepository.findVersionByNumber(skillId, version);
		if (!row) throw new NotFoundError('Skill version not found');
		const users = await this.findCreators(row.version.createdById ? [row.version.createdById] : []);
		return { ...toVersionSummary(row.version, users), skill: toAgentSkill(row) };
	}

	/**
	 * The latest saved version of each skill, keyed by skill id. Unknown ids are absent.
	 * Checks no access: the caller checks it.
	 */
	async findLatest(
		skillIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, LatestSkill>> {
		const rows = await this.skillRepository.findLatestSaved(skillIds, ctx);
		return new Map([...rows].map(([id, row]) => [id, toLatestSkill(row)]));
	}

	/** Read saved content and transfer identities. The caller checks read access. */
	async findForExport(skillIds: string[], versionIds: string[], ctx: OperationContext = {}) {
		const [latest, pinned] = await Promise.all([
			this.skillRepository.findLatestSaved(skillIds, ctx),
			this.skillRepository.findVersionsByIds(versionIds, ctx),
		]);
		const versions = (rows: Map<string, ResolvedSkillRow>) =>
			new Map(
				[...rows].map(([id, row]) => [
					id,
					{
						...toLatestSkill(row),
						snapshotId: row.version.originVersionId ?? row.version.id,
						availableToAssistant: row.skill.availableToAssistant,
						availableToMCP: row.skill.availableToMCP,
					},
				]),
			);
		return { latest: versions(latest), pinned: versions(pinned) };
	}

	/** The caller checks read access. A missing Skill has no entry. */
	async findAvailability(
		skillIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, SkillAvailability>> {
		if (skillIds.length === 0) return new Map();
		const skills = await this.skillRepository.findByIds(skillIds, ctx);
		return new Map(
			skills.map(({ id, availableToAssistant, availableToMCP }) => [
				id,
				{ availableToAssistant, availableToMCP },
			]),
		);
	}

	/** The caller checks read access. Missing identities stay absent; they never use latest. */
	async findImportSnapshots(
		skillId: string,
		originVersionIds: string[],
		target: SkillTarget,
		ctx: OperationContext = {},
	): Promise<Map<string, SkillSnapshotMapping>> {
		const identities = [...new Set(originVersionIds.map(normalizeSkillSnapshotId))];
		const [skill] = await this.skillRepository.findByIds([skillId], ctx);
		if (!skill) throw new NotFoundError('Skill not found');
		if (!isSameSkillTarget(skill, target)) {
			throw new ConflictError('The skill scope changed. Reload the skill and try again.');
		}
		return await this.findSnapshotMappings(skillId, identities, ctx);
	}

	private async findSnapshotMappings(
		skillId: string,
		identities: string[],
		ctx: OperationContext,
	): Promise<Map<string, SkillSnapshotMapping>> {
		const versions = await this.skillRepository.findImportSnapshots(skillId, identities, ctx);
		const mappings = new Map<string, SkillSnapshotMapping>();
		for (const version of versions) {
			const identity = (version.originVersionId ?? version.id).toLowerCase();
			if (mappings.has(identity))
				throw new ConflictError(
					'Multiple saved versions match this skill version. Ask your instance administrator to check the skill’s version history.',
				);
			mappings.set(identity, {
				versionId: version.id,
				version: version.version,
				contentHash: version.contentHash,
			});
		}
		return mappings;
	}

	/** Preview the same writes as importSnapshots. The caller checks access and final names. */
	async previewSnapshotImport(input: SkillSnapshotImportInput, ctx: OperationContext = {}) {
		const prepared = prepareSkillSnapshotImport(input);
		const latest = (await this.skillRepository.findLatestSaved([input.skillId], ctx)).get(
			input.skillId,
		);
		if (latest) {
			assertUnchangedSince(latest, prepared.expectedVersionId, input.target);
		} else if (prepared.expectedVersionId !== null) throw new NotFoundError('Skill not found');
		for (const snapshot of input.snapshots) {
			await this.assertNoWorkflowsInInstanceSkill(input.target, snapshot.skill);
		}
		const mappings = latest
			? await this.findSnapshotMappings(input.skillId, [...prepared.snapshots.keys()], ctx)
			: new Map<string, SkillSnapshotMapping>();
		const { chosen, writes } = planSkillSnapshotWrites(prepared, latest, mappings);
		return {
			name: chosen.name,
			followingAgentIds:
				latest && writes.length
					? (await this.skillUsage.findFollowingAgentIds(input.skillId, ctx)).toSorted()
					: [],
			mappings,
			addedSnapshots: writes
				.filter((write) => write.originVersionId !== null)
				.map(({ originVersionId, version }) => ({ originVersionId, version })),
			preservationCopy: writes.find((write) => write.originVersionId === null)?.versionNote ?? null,
		};
	}

	/**
	 * Import one Skill batch after conflict resolution. Recheck the plan under the edit lock.
	 * With an outer transaction, the caller refreshes following Agents after commit.
	 */
	async importSnapshots(
		user: User,
		input: SkillSnapshotImportInput,
		ctx: OperationContext = {},
	): Promise<SkillSnapshotImportResult> {
		this.assertWritable();
		const { skillId, target } = input;
		const prepared = prepareSkillSnapshotImport(input);
		const { expectedVersionId, snapshots } = prepared;
		for (const snapshot of input.snapshots) {
			await this.assertNoWorkflowsInInstanceSkill(target, snapshot.skill);
		}
		const result = await this.txRunner.run(ctx, async (txCtx) => {
			let latest: ResolvedSkillRow | undefined;
			if (expectedVersionId === null) {
				const canCreate = await this.skillAccess.accessCheck(user, 'create', txCtx);
				if (!canCreate(target))
					throw new ForbiddenError('You are not allowed to create skills in this scope.');
				if (
					target.projectId !== null &&
					!(await this.skillRepository.findProjects([target.projectId], txCtx)).has(
						target.projectId,
					)
				) {
					throw new NotFoundError('Project not found');
				}
				await this.skillRepository.lockNames(txCtx);
				if ((await this.skillRepository.findByIds([skillId], txCtx)).length) {
					throw new ConflictError(STALE_SKILL_MESSAGE);
				}
			} else {
				await this.skillRepository.lockForEdit([skillId], txCtx);
				latest = (await this.skillRepository.findLatestSaved([skillId], txCtx)).get(skillId);
				if (!latest) throw new NotFoundError('Skill not found');
				const canRead = await this.skillAccess.accessCheck(user, 'read', txCtx);
				if (!canRead(latest.skill)) throw new NotFoundError('Skill not found');
				const canUpdate = await this.skillAccess.accessCheck(user, 'update', txCtx);
				if (!canUpdate(latest.skill)) {
					throw new ForbiddenError('You can use but not edit this skill.');
				}
				assertUnchangedSince(latest, expectedVersionId, target);
			}
			const mappings = latest
				? await this.findSnapshotMappings(skillId, [...snapshots.keys()], txCtx)
				: new Map<string, SkillSnapshotMapping>();
			const { chosen, writes } = planSkillSnapshotWrites(prepared, latest, mappings);
			if (writes.length && latest && (await this.sourceRepository.isLinked(skillId, txCtx))) {
				throw new SkillSyncedError(latest.version.name, sourceLabelOf(latest.skill.source));
			}
			if (!latest) await this.assertNameFree(chosen.name, target, undefined, txCtx);
			else if (skillNameKey(chosen.name) !== skillNameKey(latest.version.name)) {
				await this.skillRepository.lockNames(txCtx);
				await this.assertCanRename(skillId, target, latest.version.name, chosen.name, txCtx);
			}
			let currentVersionId = latest?.version.id;
			let preservationVersionId: string | null = null;
			const addedVersionIds: string[] = [];
			for (const { content, version, ...metadata } of writes) {
				currentVersionId =
					version === 1
						? await this.skillRepository.createSkill(
								{ id: skillId, target, source: 'import', createdById: user.id },
								content,
								txCtx,
								metadata,
							)
						: await this.skillRepository.insertSavedVersion(
								skillId,
								version,
								content,
								user.id,
								txCtx,
								null,
								metadata,
							);
				if (metadata.originVersionId !== null) {
					mappings.set(metadata.originVersionId, {
						versionId: currentVersionId,
						version,
						contentHash: skillContentHash(content),
					});
				} else preservationVersionId = currentVersionId;
				addedVersionIds.push(currentVersionId);
			}
			if (!currentVersionId) throw new UnexpectedError('The import has no current Skill version');
			return {
				mappings,
				addedVersionIds,
				preservationVersionId,
				currentVersionId,
				followingAgentIds: writes.length
					? await this.skillUsage.findFollowingAgentIds(skillId, txCtx)
					: [],
			};
		});
		if (!ctx.trx) await this.refreshFollowingAgents(result.followingAgentIds);
		return result;
	}

	async delete(user: User, skillId: string, source: SkillTelemetrySource = 'ui'): Promise<void> {
		this.assertWritable();
		const skill = await this.skillAccess.requireAccess(user, skillId, 'delete');
		// The conflict message names only the agents the user may read, as the detail does.
		const agentProjectIds = await this.projectScopeService.getProjectIds(user, ['agent:read']);
		await this.deleteSkill(skillId, agentProjectIds ?? 'all');
		await this.skillsTelemetry.deleted(user.id, skill, source);
	}

	// ---------------------------------------------------------------- trusted writes

	/**
	 * Creates a skill with its v1. Returns the new id. `checkNameTaken` is for a name that a
	 * user or the builder chose. A caller that took a name from `freeNames` skips the check.
	 * `frontmatter` holds the SKILL.md keys other than name and description, stored as given.
	 */
	async createTrusted(
		input: {
			id?: string;
			target: SkillTarget;
			skill: AgentSkill;
			source: SkillSource;
			createdById: string;
			checkNameTaken?: boolean;
			frontmatter?: SkillFrontmatter | null;
			/** For a synced skill: the source revision of the content, such as a commit SHA. */
			sourceRevision?: string | null;
		},
		ctx: OperationContext = {},
	): Promise<string> {
		this.assertWritable();
		return await this.txRunner.run(ctx, async (txCtx) => {
			const skill = withTrimmedName(input.skill);
			assertHasInstructions(skill);
			await this.assertNoWorkflowsInInstanceSkill(input.target, skill);
			await this.skillRepository.lockNames(txCtx);
			if (input.checkNameTaken) {
				await this.assertNameFree(skill.name, input.target, undefined, txCtx);
			}
			const id = input.id ?? `skill_${generateNanoId()}`;
			await this.skillRepository.createSkill(
				{
					id,
					target: input.target,
					source: input.source,
					createdById: input.createdById,
					...(input.sourceRevision ? { sourceRevision: input.sourceRevision } : {}),
				},
				toSkillContent(skill, input.frontmatter ?? null),
				txCtx,
			);
			this.logger.debug('Created skill', { skillId: id });
			return id;
		});
	}

	/**
	 * Save: merges the update onto the latest version and stores the result as the next
	 * version, unless the content did not change. Every agent that follows the skill then
	 * runs the new version, and each one that was in sync with its published version
	 * shows unpublished changes. `baseSkillHash` is checked under the edit lock, so two
	 * saves from the same base cannot both pass.
	 *
	 * When `ctx` has a transaction, the caller calls `refreshFollowingAgents` after its
	 * commit. `pushRef` is the tab that saved: it gets no reload push.
	 *
	 * The content of a synced skill changes only with `allowSynced`. Only Skill Sync passes
	 * it, with content that it fetched from the source and the user accepted.
	 */
	async saveTrusted(
		skillId: string,
		update: SkillUpdate,
		userId: string,
		ctx: OperationContext = {},
		{
			pushRef,
			allowSynced = false,
			sourceRevision,
		}: {
			pushRef?: string;
			allowSynced?: boolean;
			sourceRevision?: string;
		} = {},
	): Promise<SkillSaveResult> {
		this.assertWritable();
		const { saved, following } = await this.txRunner.run(ctx, async (txCtx) => {
			await this.skillRepository.lockForEdit([skillId], txCtx);
			const latest = (await this.skillRepository.findLatestSaved([skillId], txCtx)).get(skillId);
			if (!latest) throw new NotFoundError('Skill not found');
			const current = toAgentSkill(latest);
			const {
				baseSkillHash,
				frontmatter,
				baseVersionId,
				checkedTarget,
				allowedTools: _ignored,
				...changes
			} = update;
			assertUnchangedSince(latest, baseVersionId, checkedTarget);
			// Only a new name is trimmed, so a save never renames a skill it did not rename.
			if (changes.name !== undefined) changes.name = trimmedName(changes.name);
			if (baseSkillHash !== getSkillHash(current)) {
				throw new ConflictError(STALE_SKILL_MESSAGE);
			}
			const skill: AgentSkill = { ...current, ...changes };
			// Reads return files sorted by path. Sort here too, so the returned skill hashes the same
			// as the stored version and a caller can send that hash back on its next save.
			if (skill.references?.length) {
				skill.references = [...skill.references].sort((a, b) =>
					compareSkillFilePaths(a.path, b.path),
				);
			} else delete skill.references;
			assertHasInstructions(skill);
			const content = toSkillContent(
				skill,
				frontmatter === undefined ? latest.version.frontmatter : frontmatter,
			);
			if (skillContentHash(content) === latest.version.contentHash) {
				const unchanged = { versionId: latest.version.id, version: latest.version.version };
				const result = { ...unchanged, created: false, skill: current, followingAgentIds: [] };
				return { saved: result, following: [] };
			}
			// Only Skill Sync changes the content of a synced skill: a skill with a link. A save
			// with unchanged content passes above, so a synced skill still accepts a no-op save.
			if (!allowSynced && (await this.sourceRepository.isLinked(skillId, txCtx))) {
				throw new SkillSyncedError(latest.version.name, sourceLabelOf(latest.skill.source));
			}
			await this.assertNoWorkflowsInInstanceSkill(latest.skill, skill);
			if (skillNameKey(skill.name) !== skillNameKey(current.name)) {
				await this.skillRepository.lockNames(txCtx);
			}
			await this.assertCanRename(skillId, latest.skill, latest.version.name, skill.name, txCtx);
			const version = await this.skillRepository.nextVersionNumber(skillId, txCtx);
			const versionId = await this.skillRepository.insertSavedVersion(
				skillId,
				version,
				content,
				userId,
				txCtx,
				sourceRevision,
			);
			const followingIds = await this.skillUsage.findFollowingAgentIds(skillId, txCtx);
			const result = { versionId, version, created: true, skill, followingAgentIds: followingIds };
			return { saved: result, following: followingIds };
		});
		if (!ctx.trx) await this.refreshFollowingAgents(following, pushRef);
		this.logger.debug('Saved skill', {
			skillId,
			version: saved.version,
			created: saved.created,
			following,
		});
		return saved;
	}

	/**
	 * Moves a skill to a project, one agent or the instance. Refused when an agent that uses
	 * the skill cannot add it in the new scope, so a move never takes a skill away from an
	 * agent. `keepAgentId` is the agent that asks for the move: it does not block it. The edit
	 * lock makes a concurrent attach wait, so the check and the move see the same agents.
	 */
	async moveTrusted(
		skillId: string,
		target: SkillTarget,
		keepAgentId: string | undefined,
		ctx: OperationContext = {},
		{
			nameAfterMove,
			contentAfterMove,
			checkedSource,
			agentProjectIds = 'all',
			movingSourceId,
		}: SkillMoveOptions = {},
	): Promise<void> {
		this.assertWritable();
		await this.txRunner.run(ctx, async (txCtx) => {
			await this.skillRepository.lockForEdit([skillId], txCtx);
			// `assertCanMove` ran before the lock. If another move changed the scope since,
			// the permission was checked on the wrong scope.
			if (checkedSource) {
				const [locked] = await this.skillRepository.findByIds([skillId], txCtx);
				if (!locked) throw new NotFoundError('Skill not found');
				if (locked.projectId !== checkedSource.projectId) {
					throw new ConflictError(
						'The skill was moved somewhere else. Reload to see where it is now.',
					);
				}
			}
			const name =
				nameAfterMove ??
				(await this.skillRepository.findLatestSummaries([skillId], txCtx)).get(skillId)?.name;
			// All skills of a source share its scope, so a synced skill moves only with its source.
			const link = await this.sourceRepository.findLinkBySkillId(skillId, txCtx);
			if (movingSourceId && link?.sourceId !== movingSourceId) {
				throw new ConflictError('The skill stopped syncing. Check the source and try again.');
			}
			if (link && link.sourceId !== movingSourceId) {
				const [skill] = await this.skillRepository.findByIds([skillId], txCtx);
				throw new SkillSyncedError(
					name ?? skillId,
					sourceLabelOf(skill?.source ?? 'github'),
					'move',
				);
			}
			const others = (await this.skillUsage.findUsingAgentIds(skillId, txCtx)).filter(
				(id) => id !== keepAgentId,
			);
			await this.assertAgentsKeepAccess(others, target, agentProjectIds, txCtx);
			await this.assertWorkflowsStayInProject(skillId, target, contentAfterMove, txCtx);
			await this.skillRepository.lockNames(txCtx);
			// The new scope must not already hold a name like the one the skill has after the move.
			if (name) await this.assertNameFree(name, target, skillId, txCtx);
			await this.skillRepository.updateTarget(skillId, target, txCtx);
		});
	}

	async setAssistantAvailability(
		skillId: string,
		available: boolean,
		checkedTarget: SkillTarget,
		ctx: OperationContext = {},
	): Promise<void> {
		this.assertWritable();
		await this.txRunner.run(ctx, async (txCtx) => {
			await this.lockInCheckedTarget(skillId, checkedTarget, txCtx);
			await this.skillRepository.setAssistantAvailability(skillId, available, txCtx);
		});
	}

	async setMcpAvailability(
		skillId: string,
		available: boolean,
		checkedTarget: SkillTarget,
		ctx: OperationContext = {},
	): Promise<void> {
		this.assertWritable();
		await this.txRunner.run(ctx, async (txCtx) => {
			await this.lockInCheckedTarget(skillId, checkedTarget, txCtx);
			await this.skillRepository.updateAvailableToMCP(skillId, available, txCtx);
		});
	}

	private async lockInCheckedTarget(
		skillId: string,
		checkedTarget: SkillTarget,
		ctx: OperationContext,
	): Promise<Skill> {
		await this.skillRepository.lockForEdit([skillId], ctx);
		const [skill] = await this.skillRepository.findByIds([skillId], ctx);
		if (!skill) throw new NotFoundError('Skill not found');
		if (skill.projectId !== checkedTarget.projectId) {
			throw new ConflictError('The skill scope changed. Reload the skill and try again.');
		}
		return skill;
	}

	/**
	 * After a save commits: following agents drop their cached runtime and their editors
	 * reload, except the tab of `excludePushRef`.
	 */
	async refreshFollowingAgents(agentIds: string[], excludePushRef?: string): Promise<void> {
		await this.skillUsage.refreshAgents(agentIds, excludePushRef);
	}

	async trackCreated(
		user: User,
		refs: SkillTelemetryRef[],
		source: SkillTelemetrySource,
		method: SkillTelemetryMethod,
		telemetry?: CreateSkillDto['telemetry'],
	): Promise<void> {
		await this.skillsTelemetry.created(
			user.id,
			refs,
			source,
			method,
			await this.skillsTelemetry.experimentContext(user, telemetry),
		);
	}

	async trackUpdated(
		userId: string,
		ref: SkillTelemetryRef,
		source: SkillTelemetrySource,
		version: number,
		scopeChanged: boolean,
	): Promise<void> {
		await this.skillsTelemetry.updated(userId, ref, source, version, scopeChanged);
	}

	// ---------------------------------------------------------------- rules

	/** A free name in the scope of `target`. The rule is `nextFreeName`. */
	private async freeName(requested: string, target: SkillTarget, ctx: OperationContext = {}) {
		const [name] = await this.freeNames([requested], target, ctx);
		return name;
	}

	/**
	 * `freeName` for many names, in one query. Each name counts as taken for the next ones,
	 * and so does each name in `alsoTaken`.
	 */
	async freeNames(
		requested: string[],
		target: SkillTarget,
		ctx: OperationContext = {},
		alsoTaken: string[] = [],
	): Promise<string[]> {
		if (requested.length === 0) return [];
		const inTarget = await this.skillRepository.findLatestNamesInTarget(
			{ projectId: target.projectId },
			ctx,
		);
		const taken = new Set([...inTarget.map(({ name }) => name), ...alsoTaken].map(skillNameKey));
		return requested.map((name) => {
			const free = nextFreeName(name, taken);
			taken.add(skillNameKey(free));
			return free;
		});
	}

	/**
	 * Refuses a name that is hard to tell apart from another skill's name in the same
	 * scope: one project or the instance, by the same rule as inside one agent.
	 */
	private async assertNameFree(
		name: string,
		target: SkillTarget,
		exceptSkillId: string | undefined,
		ctx: OperationContext,
		plannedNames?: ReadonlyMap<string, string>,
	): Promise<void> {
		if (await this.isNameTaken(name, target, exceptSkillId, ctx, plannedNames)) {
			throw new SkillNameTakenError(name);
		}
	}

	/**
	 * The rename checks of `saveTrusted`: no other skill in the scope, and no other skill of
	 * an agent that follows this skill, may have a name like the new one. A caller that plans
	 * a save runs them before it writes anything.
	 */
	async assertCanRename(
		skillId: string,
		target: SkillTarget,
		oldName: string,
		newName: string,
		ctx: OperationContext = {},
		plannedNames?: ReadonlyMap<string, string>,
	): Promise<void> {
		// A rename that only changes case or separators keeps the name key, so it can
		// clash with nothing new. The legacy rule skipped it too.
		if (skillNameKey(newName) === skillNameKey(oldName)) return;
		await this.assertNameFree(newName, target, skillId, ctx, plannedNames);
		await this.skillUsage.assertRenameKeepsNamesApart(skillId, oldName, newName, ctx, plannedNames);
	}

	/**
	 * Whether another skill in the scope has a name that is hard to tell apart from `name`.
	 * The rule is `isNameTaken`.
	 */
	async isNameTaken(
		name: string,
		target: SkillTarget,
		exceptSkillId: string | undefined,
		ctx: OperationContext = {},
		plannedNames?: ReadonlyMap<string, string>,
	): Promise<boolean> {
		// Callers may pass a whole skill, so only its target goes to the query.
		const names = await this.skillRepository.findLatestNamesInTarget(
			{ projectId: target.projectId },
			ctx,
		);
		return isNameTaken(
			name,
			names.map((entry) => ({ ...entry, name: plannedNames?.get(entry.skillId) ?? entry.name })),
			exceptSkillId,
		);
	}

	private async assertNoWorkflowsInInstanceSkill(
		target: SkillTarget,
		skill: Pick<AgentSkill, 'instructions' | 'references'>,
	): Promise<void> {
		if (target.projectId !== null || !hasWorkflowMentions(skill)) return;
		if (!(await this.workflowsInSkillsFlagGate.isEnabled())) return;
		throw new UserError(INSTANCE_SKILL_WORKFLOWS_MESSAGE);
	}

	private async assertWorkflowsStayInProject(
		skillId: string,
		target: SkillTarget,
		contentAfterMove: SkillMoveOptions['contentAfterMove'],
		ctx: OperationContext,
	): Promise<void> {
		if (!(await this.workflowsInSkillsFlagGate.isEnabled())) return;
		const latest = (
			await this.skillRepository.findLatestSaved([skillId], ctx, { textOnly: true })
		).get(skillId);
		const projectId = latest?.skill.projectId;
		if (!latest || projectId === null || projectId === target.projectId) return;
		const stored = toAgentSkill(latest);
		const content = {
			instructions: contentAfterMove?.instructions ?? stored.instructions,
			references: contentAfterMove?.references ?? stored.references,
		};
		if (!hasWorkflowMentions(content)) return;
		if (await this.areWorkflowsOwnedBy(mentionedWorkflowIds(content), target.projectId, ctx)) {
			return;
		}
		throw new ConflictError(skillWithWorkflowsMoveMessage(target.projectId === null));
	}

	/** Whether the project owns every workflow. An instance target owns no workflow. */
	private async areWorkflowsOwnedBy(
		workflowIds: string[],
		projectId: string | null,
		ctx: OperationContext,
	): Promise<boolean> {
		if (projectId === null) return false;
		return await this.sharedWorkflowRepository.isOwnerOfAllWorkflows(projectId, workflowIds, ctx);
	}

	/** Refuses a move that takes the skill away from one of `agentIds`. The rule is `findLosingAgents`. */
	private async assertAgentsKeepAccess(
		agentIds: string[],
		target: SkillTarget,
		agentProjectIds: VisibleProjects,
		ctx: OperationContext,
	): Promise<void> {
		if (agentIds.length === 0 || target.projectId === null) return;
		const agents = await this.skillUsage.findAgents(agentIds, ctx);
		const losing = findLosingAgents(agentIds, target, agents);
		if (losing.length > 0) {
			throw new ConflictError(losingAgentsMessage(losing, agents, agentProjectIds));
		}
	}

	/**
	 * Deletes a skill that no agent draft and no published agent version uses. The conflict
	 * names the agents in `agentProjectIds` and only counts the others.
	 */
	private async deleteSkill(
		skillId: string,
		agentProjectIds: VisibleProjects,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.txRunner.run(ctx, async (txCtx) => {
			await this.sourceRepository.invalidateSourceForSkill(skillId, txCtx);
			const [skill] = await this.skillRepository.findByIds([skillId], txCtx);
			if (!skill) throw new NotFoundError('Skill not found');
			await this.skillRepository.lockForEdit([skillId], txCtx);
			const usage = await this.skillUsage.findUsage(skillId, agentProjectIds, txCtx);
			if (blocksDelete(usage)) {
				const name =
					(await this.skillRuntime.latestNames([skillId], txCtx)).get(skillId) ?? skillId;
				throw new ConflictError(deleteRefusalMessage(name, usage));
			}
			await this.skillRepository.deleteSkill(skillId, txCtx);
		});
		this.logger.debug('Deleted skill', { skillId });
	}

	// ---------------------------------------------------------------- read models

	private async toDetail(user: User, skill: Skill): Promise<SkillDetail> {
		const [item] = await this.toListItems(user, [skill]);
		const latest = (await this.skillRepository.findLatestSaved([skill.id])).get(skill.id);
		if (!item || !latest) throw new NotFoundError('Skill not found');
		const content = toAgentSkill(latest);
		// Any user can read an instance skill, so "used by" only names the agents they can read.
		const agentProjectIds = await this.projectScopeService.getProjectIds(user, ['agent:read']);
		const [usedBy, syncedFrom] = await Promise.all([
			this.skillUsage.findUsage(skill.id, agentProjectIds ?? 'all'),
			this.syncedFrom.of(user, skill.id),
		]);
		return {
			...item,
			// Name, description and number from the same row as the content, so a save that
			// lands between the two reads cannot mix two versions.
			name: latest.version.name,
			description: latest.version.description,
			latestVersion: latest.version.version,
			skill: content,
			skillHash: getSkillHash(content),
			usedBy,
			syncedFrom: syncedFrom && {
				...syncedFrom,
				canStopSyncing: item.canStopSyncing && syncedFrom.canStopSyncing,
			},
		};
	}

	/**
	 * The agent filter: the skills the agent uses. Null when the agent does not exist or the
	 * user may not read it, so the list is empty and shows nothing about that agent.
	 */
	private async usedByFilter(
		user: User,
		agentId: string | undefined,
	): Promise<string[] | undefined | null> {
		if (agentId === undefined) return undefined;
		const [agents, readable] = await Promise.all([
			this.skillUsage.findAgents([agentId]),
			this.projectScopeService.getProjectIds(user, ['agent:read']),
		]);
		const agent = agents.get(agentId);
		if (!agent) return null;
		if (readable !== null && !readable.includes(agent.projectId)) return null;
		return await this.skillUsage.findSkillIdsUsedByAgent(agentId);
	}

	/** The project of an `attachableTo` agent. An unknown agent can attach nothing. */
	private async attachTarget(agentId: string | undefined): Promise<string | undefined> {
		if (agentId === undefined) return undefined;
		const agent = (await this.skillUsage.findAgents([agentId])).get(agentId);
		if (!agent) throw new NotFoundError('Agent not found');
		return agent.projectId;
	}

	private async toListItems(user: User, skills: Skill[]): Promise<SkillListItem[]> {
		const writable = !this.instanceWriteAccess.isReadOnly();
		const ids = skills.map((skill) => skill.id);
		const skillSyncOn = this.skillSyncGate.isEnabled;
		const [latest, usage, projects, creators, canEdit, canDelete, synced] = await Promise.all([
			this.skillRepository.findLatestSummaries(ids),
			this.skillUsage.countUsingAgents(ids),
			this.skillRepository.findProjects(skills.flatMap((skill) => skill.projectId ?? [])),
			this.findCreators(skills.flatMap((skill) => skill.createdById ?? [])),
			this.skillAccess.accessCheck(user, 'update'),
			this.skillAccess.accessCheck(user, 'delete'),
			this.sourceRepository.findSyncStates(ids),
		]);
		const items: SkillListItem[] = [];
		for (const skill of skills) {
			const summary = latest.get(skill.id);
			if (!summary) continue;
			const { projectId } = skill;
			items.push({
				id: skill.id,
				name: summary.name,
				description: summary.description,
				scope: skillScopeOf(skill),
				projectId,
				projectName: projectId ? (projects.get(projectId)?.name ?? null) : null,
				projectType: projectId ? (projects.get(projectId)?.type ?? null) : null,
				projectIcon: projectId ? (projects.get(projectId)?.icon ?? null) : null,
				source: skill.source,
				createdBy: skill.createdById ? (creators.get(skill.createdById) ?? null) : null,
				latestVersion: summary.version,
				usedByAgents: usage.get(skill.id) ?? 0,
				availableToAssistant: skill.availableToAssistant,
				availableToMCP: skill.availableToMCP,
				// The source holds the content of a synced skill, so n8n cannot edit it.
				canEdit: writable && canEdit(skill) && !synced.has(skill.id),
				canDelete: writable && canDelete(skill),
				// Stop syncing needs the update permission of the scope that the skill shares with its source.
				// The route answers 404 while Skill Sync is off.
				canStopSyncing: writable && skillSyncOn && synced.has(skill.id) && canEdit(skill),
				syncState: synced.get(skill.id)?.state ?? null,
				sourceId: synced.get(skill.id)?.sourceId ?? null,
				createdAt: skill.createdAt.toISOString(),
				updatedAt: skill.updatedAt.toISOString(),
			});
		}
		return items;
	}

	/** The users with these ids, in one query. */
	private async findCreators(userIds: string[]): Promise<Map<string, SkillUserDto>> {
		const ids = [...new Set(userIds)];
		if (ids.length === 0) return new Map();
		const users = await this.userRepository.findManyByIds(ids);
		return new Map(users.map((creator) => [creator.id, accountSummary(creator)]));
	}
}

/** How a message names the source of a synced skill, such as GitHub. */
function sourceLabelOf(source: SkillSource): string {
	return syncedSourceLabel(source) ?? 'its source';
}

/**
 * The skills a user may list, from the projects where they hold `projectSkill:list`
 * (null for all).
 */
function visibilityOf(projectIds: string[] | null): SkillVisibility {
	return { projectIds: projectIds ?? 'all' };
}

/** A custom MCP server serves the skills of its project and the instance skills. */
function isServableBy(skill: Pick<Skill, 'projectId'>, projectId: string): boolean {
	return skill.projectId === null || skill.projectId === projectId;
}

function withMentionHint(
	content: McpSkillContent,
	hintsWorkflowMentions: boolean,
): McpSkillContent {
	if (!hintsWorkflowMentions) return content;
	return { ...content, skill: withSkillWorkflowMentionHint(content.skill) };
}
