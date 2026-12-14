import { randomUUID } from 'node:crypto';

import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	testModules,
} from '@n8n/backend-test-utils';
import { WorkflowDependencies, WorkflowDependencyRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { createAgent } from '@test-integration/db/agents';

import { createMember, createOwner } from '../shared/db/users';
import { setupTestServer } from '../shared/utils';

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const server = setupTestServer({ endpointGroups: ['ai'] });

describe('GET /projects/:projectId/agents/v2/:agentId/workflows', () => {
	async function createProjectAgent(projectId: string) {
		const name = 'Support Agent';
		return await createAgent({
			id: randomUUID(),
			name,
			projectId,
			schema: { name, model: 'anthropic/claude-sonnet-4-5', instructions: 'Help' },
			integrations: [],
			tools: {},
			versionId: randomUUID(),
		});
	}

	async function indexAgentCall(workflow: { id: string; versionCounter: number }, agentId: string) {
		const dependencies = new WorkflowDependencies(workflow.id, workflow.versionCounter);
		dependencies.add({
			dependencyType: 'nodeType',
			dependencyKey: 'n8n-nodes-base.messageAnAgent',
			dependencyInfo: { nodeId: 'node', nodeVersion: 1, agentId },
		});
		await Container.get(WorkflowDependencyRepository).updateDependenciesForWorkflow(
			workflow.id,
			dependencies,
			{},
		);
	}

	it('returns the callers in any project that the user can read', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const agentProject = await createTeamProject('Agent project', owner);
		const otherProject = await createTeamProject('Other project', owner);
		const hiddenProject = await createTeamProject('Hidden project', owner);
		await linkUserToProject(member, agentProject, 'project:editor');
		await linkUserToProject(member, otherProject, 'project:viewer');
		const agent = await createProjectAgent(agentProject.id);

		const sameProject = await createWorkflow({ name: 'Alpha', nodes: [] }, agentProject);
		const crossProject = await createWorkflow({ name: 'Bravo', nodes: [] }, otherProject);
		const hidden = await createWorkflow({ name: 'Charlie', nodes: [] }, hiddenProject);
		for (const workflow of [sameProject, crossProject, hidden]) {
			await indexAgentCall(workflow, agent.id);
		}

		const response = await server
			.authAgentFor(member)
			.get(`/projects/${agentProject.id}/agents/v2/${agent.id}/workflows`)
			.expect(200);

		expect(response.body.data).toEqual({
			workflows: [
				{ workflowId: sameProject.id, workflowName: 'Alpha', published: false },
				{ workflowId: crossProject.id, workflowName: 'Bravo', published: false },
			],
			inaccessibleCount: 1,
		});
	});

	it('counts the callers the user cannot access and does not return their names', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const agentProject = await createTeamProject('Agent project', owner);
		const hiddenProject = await createTeamProject('Hidden project', owner);
		await linkUserToProject(member, agentProject, 'project:editor');
		const agent = await createProjectAgent(agentProject.id);

		for (const name of ['Secret 1', 'Secret 2', 'Secret 3', 'Secret 4']) {
			const workflow = await createWorkflow({ name, nodes: [] }, hiddenProject);
			await indexAgentCall(workflow, agent.id);
		}

		const response = await server
			.authAgentFor(member)
			.get(`/projects/${agentProject.id}/agents/v2/${agent.id}/workflows`)
			.expect(200);

		expect(response.body.data).toEqual({ workflows: [], inaccessibleCount: 4 });
		expect(JSON.stringify(response.body)).not.toContain('Secret');
	});

	it('returns an empty list when no workflow calls the agent', async () => {
		const owner = await createOwner();
		const project = await createTeamProject('Empty', owner);
		const agent = await createProjectAgent(project.id);

		const response = await server
			.authAgentFor(owner)
			.get(`/projects/${project.id}/agents/v2/${agent.id}/workflows`)
			.expect(200);

		expect(response.body.data).toEqual({ workflows: [], inaccessibleCount: 0 });
	});

	it('returns 404 when the agent is not in the project', async () => {
		const owner = await createOwner();
		const agentProject = await createTeamProject('Agent project', owner);
		const otherProject = await createTeamProject('Other project', owner);
		const agent = await createProjectAgent(agentProject.id);

		await server
			.authAgentFor(owner)
			.get(`/projects/${otherProject.id}/agents/v2/${agent.id}/workflows`)
			.expect(404);
	});

	it('returns 403 when the user cannot read agents in the project', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const project = await createTeamProject('Private', owner);
		const agent = await createProjectAgent(project.id);

		await server
			.authAgentFor(member)
			.get(`/projects/${project.id}/agents/v2/${agent.id}/workflows`)
			.expect(403);
	});
});
