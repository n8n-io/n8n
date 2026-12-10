import type {
	McpServerDetailResponse,
	McpServerSkillCandidatesResponse,
	McpServerToolDetailResponse,
	McpServerToolResponse,
} from '@n8n/api-types';
import { createTeamProject, linkUserToProject } from '@n8n/backend-test-utils';
import {
	clearMcpServerTables,
	createMcpServer,
	findMcpServerTools,
} from '@n8n/backend-module-mcp-servers/testing';
import { EventService, PostHogClient } from '@n8n/backend-services';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';

import {
	createSkill,
	createSkillVersion,
	deleteAllSkills,
	deleteSkill,
	moveSkill,
} from '@/modules/skills/testing';
import { SkillsGate } from '@/modules/skills';

import { createMember } from '../shared/db/users';
import * as utils from '../shared/utils/';
import { mcpServersEndpoints } from '@test-integration/endpoint-groups/mcp-servers';

const testServer = utils.setupTestServer({
	endpointGroups: [mcpServersEndpoints],
	modules: ['skills', 'mcp-servers'],
});

let editor: User;
let viewer: User;
let project: Project;
let otherProject: Project;
let serverId: string;

const base = () => `/projects/${project.id}/mcp-servers/${serverId}`;

beforeAll(async () => {
	editor = await createMember();
	viewer = await createMember();
});

beforeEach(async () => {
	await clearMcpServerTables();
	await deleteAllSkills();
	project = await createTeamProject('Marketing');
	otherProject = await createTeamProject('Finance');
	await linkUserToProject(editor, project, 'project:editor');
	await linkUserToProject(viewer, project, 'project:viewer');
	// Skills are on while agents, the Assistant or instance MCP access is on.
	vi.spyOn(Container.get(SkillsGate), 'isEnabled', 'get').mockReturnValue(true);
	vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockImplementation(
		async (flag) => (flag === '155_custom_mcp_servers' ? 'test' : undefined),
	);
	serverId = uuidv7();
	await createMcpServer({
		id: serverId,
		projectId: project.id,
		name: 'Marketing tools',
		slug: `marketing-tools-${serverId.slice(-8)}`,
		description: '',
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function addSkills(skillIds: string[], user = editor) {
	return testServer.authAgentFor(user).post(`${base()}/skills`).send({ skillIds });
}

describe('GET /projects/:projectId/mcp-servers/:serverId/skill-candidates', () => {
	it('lists the skills of the project and the instance skills in name order, and marks a skill that the server has', async () => {
		const projectSkill = await createSkill({
			projectId: project.id,
			content: { name: 'Brand voice', description: 'Write in our voice' },
		});
		const instanceSkill = await createSkill({
			content: { name: 'Accessibility check', description: 'Check a page' },
		});
		await createSkill({ projectId: otherProject.id, content: { name: 'Budget rules' } });
		await addSkills([projectSkill.id]);

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base()}/skill-candidates`)
			.expect(200);

		const page = response.body.data as McpServerSkillCandidatesResponse;
		expect(page).toEqual({
			candidates: [
				{
					skillId: instanceSkill.id,
					name: 'Accessibility check',
					description: 'Check a page',
					scope: 'instance',
					reason: null,
				},
				{
					skillId: projectSkill.id,
					name: 'Brand voice',
					description: 'Write in our voice',
					scope: 'project',
					reason: 'already_added',
				},
			],
			more: false,
		});
	});

	it('searches the name and the description', async () => {
		await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		await createSkill({
			projectId: project.id,
			content: { name: 'Release notes', description: 'Write the changelog' },
		});

		const response = await testServer
			.authAgentFor(editor)
			.get(`${base()}/skill-candidates`)
			.query({ search: 'changelog' })
			.expect(200);

		const page = response.body.data as McpServerSkillCandidatesResponse;
		expect(page.candidates.map(({ name }) => name)).toEqual(['Release notes']);

		const byName = await testServer
			.authAgentFor(editor)
			.get(`${base()}/skill-candidates`)
			.query({ search: 'brand' })
			.expect(200);
		const namePage = byName.body.data as McpServerSkillCandidatesResponse;
		expect(namePage.candidates.map(({ name }) => name)).toEqual(['Brand voice']);
	});

	it('refuses a person who cannot change the server', async () => {
		await testServer.authAgentFor(viewer).get(`${base()}/skill-candidates`).expect(403);
	});
});

describe('POST /projects/:projectId/mcp-servers/:serverId/skills', () => {
	it('adds the skills with their own name and description, and tracks each add', async () => {
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const projectSkill = await createSkill({
			projectId: project.id,
			content: { name: 'Brand voice', description: 'Write in our voice' },
		});
		const instanceSkill = await createSkill({ content: { name: 'Accessibility check' } });

		const response = await addSkills([projectSkill.id, instanceSkill.id]).expect(200);

		const added = response.body.data as McpServerToolResponse[];
		expect(added).toMatchObject([
			{
				kind: 'skill',
				targetId: projectSkill.id,
				toolName: 'Brand voice',
				description: 'Write in our voice',
				brokenReason: null,
			},
			{ kind: 'skill', targetId: instanceSkill.id, toolName: 'Accessibility check' },
		]);
		const rows = await findMcpServerTools(serverId);
		expect(rows.map(({ kind, targetId }) => ({ kind, targetId }))).toEqual([
			{ kind: 'skill', targetId: projectSkill.id },
			{ kind: 'skill', targetId: instanceSkill.id },
		]);
		const addedEvents = emit.mock.calls.filter(([name]) => name === 'mcp-server-tool-added');
		expect(addedEvents).toEqual([
			[
				'mcp-server-tool-added',
				{
					userId: editor.id,
					source: 'ui',
					serverId,
					toolId: expect.any(String),
					toolKind: 'skill',
					draftSource: 'defaults',
				},
			],
			[
				'mcp-server-tool-added',
				{
					userId: editor.id,
					source: 'ui',
					serverId,
					toolId: expect.any(String),
					toolKind: 'skill',
					draftSource: 'defaults',
				},
			],
		]);
	});

	it('refuses a skill that the server already has', async () => {
		const skill = await createSkill({ projectId: project.id });
		await addSkills([skill.id]).expect(200);

		await addSkills([skill.id]).expect(409);
	});

	it('refuses a skill of another project and a skill that does not exist, and saves nothing', async () => {
		const own = await createSkill({ projectId: project.id });
		const foreign = await createSkill({ projectId: otherProject.id });

		await addSkills([own.id, foreign.id]).expect(400);
		await addSkills(['skill_missing']).expect(400);

		expect(await findMcpServerTools(serverId)).toEqual([]);
	});

	it('refuses a person who cannot change the server', async () => {
		const skill = await createSkill({ projectId: project.id });

		await addSkills([skill.id], viewer).expect(403);
	});
});

describe('The skill routes', () => {
	it('answer 404 when the flag is off', async () => {
		const skill = await createSkill({ projectId: project.id });
		vi.mocked(Container.get(PostHogClient).getFeatureFlagForInstance).mockResolvedValue(undefined);

		await testServer.authAgentFor(editor).get(`${base()}/skill-candidates`).expect(404);
		await addSkills([skill.id]).expect(404);
	});

	it('refuse a person outside the project', async () => {
		const outsider = await createMember();
		const skill = await createSkill({ projectId: project.id });

		await testServer.authAgentFor(outsider).get(`${base()}/skill-candidates`).expect(403);
		await addSkills([skill.id], outsider).expect(403);
	});
});

describe('A skill on the server', () => {
	async function serverTools() {
		const response = await testServer
			.authAgentFor(viewer)
			.get(`/projects/${project.id}/mcp-servers/${serverId}`)
			.expect(200);
		return (response.body.data as McpServerDetailResponse).tools;
	}

	it('shows the latest saved name and description of the skill', async () => {
		const skill = await createSkill({ projectId: project.id, content: { name: 'Brand voice' } });
		await addSkills([skill.id]).expect(200);
		await createSkillVersion(skill.id, { name: 'Brand voice v2', description: 'Newer text' });

		expect(await serverTools()).toMatchObject([
			{ toolName: 'Brand voice v2', description: 'Newer text', brokenReason: null },
		]);
	});

	it('stays on the server with the reason when the skill is deleted or moves to another project', async () => {
		const deleted = await createSkill({ projectId: project.id, content: { name: 'Gone' } });
		const moved = await createSkill({ projectId: project.id, content: { name: 'Moved' } });
		await addSkills([deleted.id, moved.id]).expect(200);
		await deleteSkill(deleted.id);
		await moveSkill(moved.id, otherProject.id);

		expect(await serverTools()).toMatchObject([
			{ targetId: deleted.id, toolName: 'Gone', brokenReason: 'deleted' },
			{ targetId: moved.id, toolName: 'Moved', brokenReason: 'moved' },
		]);
	});

	it('gives the content of the skill to the read-only dialog', async () => {
		const skill = await createSkill({
			projectId: project.id,
			content: {
				name: 'Brand voice',
				description: 'Write in our voice',
				instructions: 'Use short sentences.',
				files: [{ path: 'references/tone.md', content: '# Tone' }],
			},
		});
		const [added] = (await addSkills([skill.id]).expect(200)).body.data as McpServerToolResponse[];

		const response = await testServer
			.authAgentFor(viewer)
			.get(`${base()}/tools/${added.id}`)
			.expect(200);

		expect(response.body.data as McpServerToolDetailResponse).toMatchObject({
			kind: 'skill',
			sourceName: 'Brand voice',
			skill: {
				skillId: skill.id,
				name: 'Brand voice',
				description: 'Write in our voice',
				instructions: 'Use short sentences.',
				scope: 'project',
				files: ['references/tone.md'],
			},
		});
	});

	it('keeps its own text: an edit is refused', async () => {
		const skill = await createSkill({ projectId: project.id });
		const [added] = (await addSkills([skill.id]).expect(200)).body.data as McpServerToolResponse[];

		await testServer
			.authAgentFor(editor)
			.patch(`${base()}/tools/${added.id}`)
			.send({ description: 'Other text' })
			.expect(400);
	});

	it('leaves the server when the builder removes it', async () => {
		const skill = await createSkill({ projectId: project.id });
		const [added] = (await addSkills([skill.id]).expect(200)).body.data as McpServerToolResponse[];

		await testServer.authAgentFor(editor).delete(`${base()}/tools/${added.id}`).expect(200);

		expect(await findMcpServerTools(serverId)).toEqual([]);
	});
});
