import type { McpObservability } from '@n8n/backend-services/observability';
import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpServerTool } from '../database/entities/mcp-server-tool.entity';
import type {
	McpServerRecord,
	McpServerRepository,
} from '../database/repositories/mcp-server.repository';
import type { McpServerToolRepository } from '../database/repositories/mcp-server-tool.repository';
import { McpServerSkillTakenError } from '../errors/mcp-server-skill-taken.error';
import { McpServerToolNameTakenError } from '../errors/mcp-server-tool-name-taken.error';
import type { SkillCheck } from '../ports/skill.port';
import { McpServerToolsService } from '../services/mcp-server-tools.service';
import { mockMcpServerPorts } from './test-utils/ports';
import { fakeDraft, fakeMcpServerDrafts } from './test-utils/drafts';

const PROJECT_ID = 'project-1';
const SERVER_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a01';
const TOOL_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a02';
const VERSION_ID = '7b0c2a52-3c1f-4f53-9a51-0c0d8c3a0a03';
const actor = { userId: 'user-1', source: 'ui' as const };
const user = mock<User>({ id: 'user-1' });

function skillRow(skillId: string, overrides: Partial<McpServerTool> = {}): McpServerTool {
	return {
		id: `row-${skillId}`,
		key: overrides.key ?? overrides.id ?? `row-${skillId}`,
		versionId: VERSION_ID,
		serverId: SERVER_ID,
		kind: 'skill',
		targetId: skillId,
		toolName: `skill:${skillId}`,
		description: 'Stored description',
		draftSource: 'defaults',
		toolData: { skillName: `Stored ${skillId}` },
		position: 0,
		createdAt: new Date('2026-12-01T00:00:00.000Z'),
		updatedAt: new Date('2026-12-01T00:00:00.000Z'),
		...overrides,
	} as McpServerTool;
}

function available(name: string): SkillCheck {
	return { available: true, name, description: `${name} description`, scope: 'project' };
}

function setup(rows: McpServerTool[] = []) {
	const servers = mock<McpServerRepository>();
	const tools = mock<McpServerToolRepository>();
	const events = mock<EventService>();
	const ports = mockMcpServerPorts();
	servers.findInProject.mockResolvedValue(
		mock<McpServerRecord>({ id: SERVER_ID, projectId: PROJECT_ID, versionId: VERSION_ID }),
	);
	// Only the version of the server has rows, so a read of the wrong version finds none.
	tools.listByVersion.mockImplementation(async (versionId) =>
		versionId === VERSION_ID ? rows : [],
	);
	tools.listByVersionAndKind.mockImplementation(async (versionId, kind) =>
		versionId === VERSION_ID ? rows.filter((row) => row.kind === kind) : [],
	);
	tools.addSkills.mockImplementation(async (_serverId, items) =>
		items.map((item, index) =>
			skillRow(item.skillId, {
				toolName: item.key,
				description: item.description,
				toolData: item.toolData,
				position: rows.length + index,
			}),
		),
	);
	const service = new McpServerToolsService(
		servers,
		tools,
		ports.workflows,
		ports.textDrafts,
		events,
		mock<Logger>(),
		ports.agents,
		ports.nodes,
		ports.skills,
		fakeMcpServerDrafts(),
		mock<McpObservability>(),
	);
	return { service, tools, events, skills: ports.skills };
}

describe('McpServerToolsService with skills', () => {
	describe('listTools', () => {
		it('shows the current name and description of each skill, with one check for all skills', async () => {
			const { service, skills } = setup([skillRow('a'), skillRow('b')]);
			skills.check.mockResolvedValue(
				new Map([
					['a', available('Brand voice')],
					['b', available('Release notes')],
				]),
			);

			const tools = await service.listTools(PROJECT_ID, SERVER_ID);

			expect(skills.check).toHaveBeenCalledTimes(1);
			expect(skills.check).toHaveBeenCalledWith(PROJECT_ID, ['a', 'b']);
			expect(
				tools.map(({ kind, toolName, description, brokenReason }) => ({
					kind,
					toolName,
					description,
					brokenReason,
				})),
			).toEqual([
				{
					kind: 'skill',
					toolName: 'Brand voice',
					description: 'Brand voice description',
					brokenReason: null,
				},
				{
					kind: 'skill',
					toolName: 'Release notes',
					description: 'Release notes description',
					brokenReason: null,
				},
			]);
		});

		it.each([
			[{ available: false, reason: 'deleted' } as const, 'Stored a', 'deleted'],
			// The new project can rename the skill, and this project must not see the new name.
			[{ available: false, reason: 'moved' } as const, 'Stored a', 'moved'],
		])(
			'keeps a skill that the server cannot serve, with the reason: %j',
			async (check, name, reason) => {
				const { service, skills } = setup([skillRow('a')]);
				skills.check.mockResolvedValue(new Map([['a', check]]));

				const [tool] = await service.listTools(PROJECT_ID, SERVER_ID);

				expect(tool).toMatchObject({ toolName: name, brokenReason: reason });
			},
		);
	});

	describe('addSkills', () => {
		it('adds each skill once, with a key that no tool name can have, and tracks the kind', async () => {
			const { service, tools, events, skills } = setup();
			skills.check.mockResolvedValue(new Map([['a', available('Brand voice')]]));

			const added = await service.addSkills(user, PROJECT_ID, SERVER_ID, ['a', 'a'], actor);

			expect(skills.check).toHaveBeenCalledWith(PROJECT_ID, ['a'], user);
			expect(tools.addSkills).toHaveBeenCalledWith(
				fakeDraft(SERVER_ID),
				[
					{
						skillId: 'a',
						key: 'skill:a',
						description: 'Brand voice description',
						toolData: { skillName: 'Brand voice' },
					},
				],
				{},
			);
			expect(added).toMatchObject([{ kind: 'skill', targetId: 'a', toolName: 'Brand voice' }]);
			expect(events.emit).toHaveBeenCalledWith('mcp-server-tool-added', {
				...actor,
				serverId: SERVER_ID,
				toolId: 'row-a',
				toolKind: 'skill',
				draftSource: 'defaults',
			});
		});

		it('refuses a skill that the server already has', async () => {
			const { service, skills } = setup([skillRow('a')]);
			skills.check.mockResolvedValue(new Map([['a', available('Brand voice')]]));

			await expect(service.addSkills(user, PROJECT_ID, SERVER_ID, ['a'], actor)).rejects.toThrow(
				McpServerSkillTakenError,
			);
		});

		it('refuses the skill when a parallel add saved it first', async () => {
			const { service, tools, skills } = setup();
			skills.check.mockResolvedValue(new Map([['a', available('Brand voice')]]));
			tools.addSkills.mockRejectedValue(new McpServerToolNameTakenError());

			await expect(service.addSkills(user, PROJECT_ID, SERVER_ID, ['a'], actor)).rejects.toThrow(
				McpServerSkillTakenError,
			);
		});

		it.each([
			{ available: false, reason: 'deleted' } as const,
			{ available: false, reason: 'moved' } as const,
		])('refuses a skill that the server cannot serve: %j', async (check) => {
			const { service, tools, skills } = setup();
			skills.check.mockResolvedValue(new Map([['a', check]]));

			await expect(service.addSkills(user, PROJECT_ID, SERVER_ID, ['a'], actor)).rejects.toThrow(
				BadRequestError,
			);
			expect(tools.addSkills).not.toHaveBeenCalled();
		});

		it('refuses more than 100 skills on one server', async () => {
			const rows = Array.from({ length: 99 }, (_, i) => skillRow(`s${i}`));
			const { service, tools, skills } = setup(rows);
			skills.check.mockResolvedValue(
				new Map([
					['x', available('X')],
					['y', available('Y')],
				]),
			);

			await expect(
				service.addSkills(user, PROJECT_ID, SERVER_ID, ['x', 'y'], actor),
			).rejects.toThrow('A server can hold at most 100 skills.');
			expect(tools.addSkills).not.toHaveBeenCalled();
		});
	});

	describe('findSkillCandidates', () => {
		it('marks the skills that the server already has', async () => {
			const { service, skills } = setup([skillRow('a')]);
			skills.search.mockResolvedValue({
				skills: [
					{ skillId: 'a', name: 'Alpha', description: 'A', scope: 'project' },
					{ skillId: 'b', name: 'Bravo', description: 'B', scope: 'instance' },
				],
				more: false,
			});

			const page = await service.findSkillCandidates(user, PROJECT_ID, SERVER_ID, { query: 'a' });

			expect(skills.search).toHaveBeenCalledWith(user, PROJECT_ID, { query: 'a', limit: 100 });
			expect(page).toEqual({
				candidates: [
					{
						skillId: 'a',
						name: 'Alpha',
						description: 'A',
						scope: 'project',
						reason: 'already_added',
					},
					{ skillId: 'b', name: 'Bravo', description: 'B', scope: 'instance', reason: null },
				],
				more: false,
			});
		});
	});

	describe('skillNames', () => {
		it('leaves out the skills of other projects and unknown skills', async () => {
			const { service, skills } = setup();
			skills.check.mockResolvedValue(
				new Map<string, SkillCheck>([
					['a', available('Alpha')],
					['b', { available: false, reason: 'moved' }],
					['c', { available: false, reason: 'deleted' }],
				]),
			);

			expect(await service.skillNames(user, PROJECT_ID, ['a', 'b', 'c'])).toEqual([
				{ skillId: 'a', name: 'Alpha' },
			]);
		});
	});

	describe('getToolDetail', () => {
		it('returns the content of the skill for the read-only dialog', async () => {
			const row = skillRow('a', { id: TOOL_ID });
			const { service, tools, skills } = setup([row]);
			tools.findInVersion.mockResolvedValue(row);
			skills.check.mockResolvedValue(new Map([['a', available('Brand voice')]]));
			const content = {
				skillId: 'a',
				name: 'Brand voice',
				description: 'Brand voice description',
				instructions: 'Write like us.',
				scope: 'project' as const,
				files: ['references/tone.md'],
			};
			skills.content.mockResolvedValue(content);

			const detail = await service.getToolDetail(user, PROJECT_ID, SERVER_ID, TOOL_ID);

			expect(skills.content).toHaveBeenCalledWith(user, PROJECT_ID, 'a');

			expect(detail).toMatchObject({
				kind: 'skill',
				toolName: 'Brand voice',
				brokenReason: null,
				sourceName: 'Brand voice',
				inputs: [],
				outputs: null,
				skill: content,
			});
		});
	});

	describe('getToolDetail without read access', () => {
		it('hides the content and the source name when the user cannot read the skill', async () => {
			const row = skillRow('a', { id: TOOL_ID });
			const { service, tools, skills } = setup([row]);
			tools.findInVersion.mockResolvedValue(row);
			skills.check.mockResolvedValue(new Map([['a', available('Brand voice')]]));
			skills.content.mockResolvedValue(null);

			const detail = await service.getToolDetail(user, PROJECT_ID, SERVER_ID, TOOL_ID);

			expect(detail.sourceName).toBeNull();
			expect(detail).not.toHaveProperty('skill');
		});
	});

	describe('draftTool', () => {
		it('refuses a skill before it checks the Assistant', async () => {
			const row = skillRow('a', { id: TOOL_ID });
			const { service, tools } = setup([row]);
			tools.findInVersion.mockResolvedValue(row);

			await expect(service.draftTool(user, PROJECT_ID, SERVER_ID, TOOL_ID, actor)).rejects.toThrow(
				BadRequestError,
			);
		});
	});

	describe('updateTool', () => {
		it('refuses to change a skill, because a skill keeps its own text', async () => {
			const row = skillRow('a', { id: TOOL_ID });
			const { service, tools } = setup([row]);
			tools.findInVersion.mockResolvedValue(row);

			await expect(
				service.updateTool(user, PROJECT_ID, SERVER_ID, TOOL_ID, { description: 'New' }, actor),
			).rejects.toThrow(BadRequestError);
		});
	});
});
