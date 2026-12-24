import type { McpServerSkillContent } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import {
	SkillPort,
	type SkillCheck,
	type SkillExtensionEntry,
	type SkillFileContents,
	type SkillListItem,
} from '@n8n/backend-module-mcp-servers';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';

import {
	McpSkillCodec,
	type McpSkillSource,
	parseSkillFileUri,
	SKILL_MD_PATH,
	toFileContents,
} from '@/modules/mcp/tools/skills/skill-codec';
import { SkillAccessService, SkillService, SkillsGate } from '@/modules/skills';

/**
 * The skills of custom MCP servers, through the codec of the instance MCP. A server serves the
 * skills of its project and the instance skills. Every person who connects gets them, because
 * the tools of the server run as the project. The skill setting "available to MCP" is for the
 * instance MCP only.
 */
@Service()
export class SkillAdapter extends SkillPort {
	constructor(
		private readonly skillService: SkillService,
		private readonly codec: McpSkillCodec,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly skillsGate: SkillsGate,
		private readonly skillAccess: SkillAccessService,
	) {
		super();
	}

	/**
	 * Without the skills module, the skill tables have no entities, and no skill exists. While
	 * `SkillsGate` is off, a server serves no skill, as every other entry point of skills.
	 */
	private get skillsActive(): boolean {
		return this.moduleRegistry.isActive('skills') && this.skillsGate.isEnabled;
	}

	async canDelete(user: User, skillId: string): Promise<boolean> {
		if (!this.skillsActive) return false;
		try {
			await this.skillAccess.requireAccess(user, skillId, 'delete');
			return true;
		} catch (error) {
			// A skill that the user cannot see answers 404, and a skill that they cannot delete 403.
			if (error instanceof NotFoundError || error instanceof ForbiddenError) return false;
			throw error;
		}
	}

	async check(
		projectId: string,
		skillIds: string[],
		reader?: User,
	): Promise<Map<string, SkillCheck>> {
		if (!this.skillsActive) {
			return new Map(skillIds.map((id) => [id, { available: false, reason: 'deleted' }]));
		}
		return await this.skillService.checkForMcpServer(projectId, skillIds, reader);
	}

	async liveVersionIds(skillIds: string[], ctx: OperationContext): Promise<Map<string, string>> {
		if (!this.skillsActive) return new Map();
		return await this.skillService.latestVersionIdsForMcpServer(skillIds, ctx);
	}

	async search(
		user: User,
		projectId: string,
		{ query, limit }: { query?: string; limit: number },
	): Promise<{ skills: SkillListItem[]; more: boolean }> {
		if (!this.skillsActive) return { skills: [], more: false };
		const page = await this.skillService.searchForMcpServer(user, projectId, {
			search: query,
			take: limit,
		});
		return {
			skills: page.skills.map(({ id, name, description, scope }) => ({
				skillId: id,
				name,
				description,
				scope,
			})),
			more: page.count > page.skills.length,
		};
	}

	async content(
		user: User,
		projectId: string,
		skillId: string,
	): Promise<McpServerSkillContent | null> {
		if (!this.skillsActive) return null;
		const found = await this.skillService.readForMcpServerBuilder(user, projectId, skillId);
		if (!found) return null;
		return {
			skillId: found.id,
			name: found.skill.name,
			description: found.skill.description,
			instructions: found.skill.instructions,
			scope: found.projectId ? 'project' : 'instance',
			files: (found.skill.references ?? []).map((file) => file.path),
		};
	}

	async list(
		projectId: string,
		skillIds: string[],
		skip: number,
		take: number,
	): Promise<{ skills: SkillExtensionEntry[]; nextCursor?: string }> {
		if (!this.skillsActive) return { skills: [] };
		return await this.codec.list(this.sourceFor(projectId, skillIds), skip, take);
	}

	async get(
		projectId: string,
		skillIds: string[],
		uri: string,
	): Promise<SkillExtensionEntry | null> {
		if (!this.skillsActive) return null;
		const found = await this.codec.get(this.sourceFor(projectId, skillIds), uri);
		return found?.entry ?? null;
	}

	async readFile(
		projectId: string,
		skillIds: string[],
		uri: string,
	): Promise<{ skillId: string; isSkillMd: boolean; contents: SkillFileContents } | null> {
		const address = parseSkillFileUri(uri);
		if (!address || !this.skillsActive) return null;
		const found = await this.codec.readFile(this.sourceFor(projectId, skillIds), address);
		if (!found) return null;
		return {
			skillId: found.id,
			isSkillMd: found.file.path === SKILL_MD_PATH,
			contents: toFileContents(uri, found.file),
		};
	}

	/** Only the skills of the server. A skill id that is not one of them reads nothing. */
	private sourceFor(projectId: string, skillIds: string[]): McpSkillSource {
		const onServer = new Set(skillIds);
		return {
			list: async (skip, take, isKnown) =>
				await this.skillService.listForMcpServer(projectId, skillIds, skip, take, isKnown),
			read: async (skillId) =>
				onServer.has(skillId) ? await this.skillService.readForMcpServer(projectId, skillId) : null,
			readFile: async (skillId, path) =>
				onServer.has(skillId)
					? await this.skillService.readFileForMcpServer(projectId, skillId, path)
					: null,
		};
	}
}
