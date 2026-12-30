import {
	type McpServer,
	ProtocolError,
	ProtocolErrorCode,
	ResourceNotFoundError,
	ResourceTemplate,
} from '@modelcontextprotocol/server';
import { SKILLS_MAX_PAGE_SIZE } from '@n8n/api-types';
import { TelemetryProxy } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { SkillService } from '@/modules/skills';

import {
	fromUriPath,
	McpSkillCodec,
	type McpSkillSource,
	SKILL_MD_PATH,
	SKILLS_EXTENSION_ID,
	SKILLS_LIST_TTL_MS,
	skillsGetParams,
	skillsListParams,
	toFileContents,
} from '@/mcp-skills/skill-codec';

export { toSkillEntry, toSkillName } from '@/mcp-skills/skill-codec';

/** The skills of the instance MCP: the skills that the user may list and that are available to MCP. */
@Service()
export class McpSkillExtensionService {
	constructor(
		private readonly skillService: SkillService,
		private readonly codec: McpSkillCodec,
		private readonly telemetry: TelemetryProxy,
	) {}

	register(server: McpServer, user: User): void {
		const source = this.sourceFor(user);
		server.server.registerCapabilities({
			resources: {},
			extensions: { [SKILLS_EXTENSION_ID]: {} },
		});

		server.server.setRequestHandler(
			'skills/list',
			{ params: skillsListParams },
			async ({ cursor }) => {
				const page = await this.codec.list(source, Number(cursor ?? 0), SKILLS_MAX_PAGE_SIZE);
				this.telemetry.track(TELEMETRY_EVENT.CONTEXT.MCP_LISTED_SKILLS, {
					user_id: user.id,
					method: 'skills/list',
					count: page.skills.length,
				});
				return { ...page, ttlMs: SKILLS_LIST_TTL_MS, cacheScope: 'private' };
			},
		);

		server.server.setRequestHandler('skills/get', { params: skillsGetParams }, async ({ uri }) => {
			const found = await this.codec.get(source, uri);
			if (!found) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown skill: ${uri}`);
			}
			this.telemetry.track(TELEMETRY_EVENT.CONTEXT.MCP_LISTED_SKILLS, {
				user_id: user.id,
				method: 'skills/get',
				count: 1,
			});
			return { skill: found.entry, ttlMs: 0, cacheScope: 'private' };
		});

		server.registerResource(
			'skill-file',
			new ResourceTemplate('skill://{skillId}/{name}/{+path}', { list: undefined }),
			{ description: 'A file of a skill' },
			async (uri, { skillId, name, path }) => {
				const filePath = typeof path === 'string' ? fromUriPath(path) : undefined;
				const found =
					typeof skillId === 'string' && typeof name === 'string' && filePath !== undefined
						? await this.codec.readFile(source, { skillId, name, path: filePath })
						: null;
				if (!found) throw new ResourceNotFoundError(uri.href);
				const { file } = found;
				this.telemetry.track(TELEMETRY_EVENT.CONTEXT.MCP_READ_SKILL_FILE, {
					user_id: user.id,
					skill_id: found.id,
					scope: found.projectId ? 'project' : 'instance',
					project_id: found.projectId ?? undefined,
					file: file.path === SKILL_MD_PATH ? 'skill_md' : 'reference',
					...(found.origin
						? { source_provider: found.origin.provider, source_access: found.origin.access }
						: {}),
				});
				return { contents: [toFileContents(uri.href, file)] };
			},
		);
	}

	private sourceFor(user: User): McpSkillSource {
		return {
			list: async (skip, take, isKnown) =>
				await this.skillService.listForMcp(user, skip, take, isKnown),
			read: async (skillId) => await this.skillService.readForMcp(user, skillId),
			readFile: async (skillId, path) =>
				await this.skillService.readFileForMcp(user, skillId, path),
		};
	}
}
