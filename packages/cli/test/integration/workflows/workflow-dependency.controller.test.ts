import { randomUUID } from 'node:crypto';

import type { AgentJsonConfig, DependenciesBatchResponse } from '@n8n/api-types';
import {
	createWorkflow,
	randomCredentialPayload,
	shareWorkflowWithUsers,
} from '@n8n/backend-test-utils';
import { ModuleRegistry } from '@n8n/backend-common';
import { DataSource, ProjectRepository, WorkflowDependency, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Repository } from '@n8n/typeorm';

import { createAgent } from '@test-integration/db/agents';

import { AgentCredentialDependency } from '@/modules/agents/entities/agent-credential-dependency.entity';
import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentWorkflowDependency } from '@/modules/agents/entities/agent-workflow-dependency.entity';
import { Agent } from '@/modules/agents/entities/agent.entity';
import { AgentCredentialDependencyRepository } from '@/modules/agents/repositories/agent-credential-dependency.repository';
import { AgentHistoryRepository } from '@/modules/agents/repositories/agent-history.repository';
import { AgentWorkflowDependencyRepository } from '@/modules/agents/repositories/agent-workflow-dependency.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { registerAgentUsageProvider } from '@/modules/agents/register-agent-usage-provider';
import { WorkflowIndexService } from '@/modules/workflow-index/workflow-index.service';

import { saveCredential } from '../shared/db/credentials';
import { createDataTable } from '../shared/db/data-tables';
import { createFolder } from '../shared/db/folders';
import { createMember, createOwner } from '../shared/db/users';
import * as utils from '../shared/utils';
import { storedAgentConfig } from '@/modules/agents/__tests__/test-utils/stored-agent-config';

let testServer: ReturnType<typeof utils.setupTestServer>;
let depRepo: Repository<WorkflowDependency>;
let agentDepRepo: AgentCredentialDependencyRepository;
let agentWorkflowDepRepo: AgentWorkflowDependencyRepository;
let agentHistoryRepo: AgentHistoryRepository;
let agentRepo: AgentRepository;
let projectRepo: ProjectRepository;

beforeAll(() => {
	const moduleRegistry = Container.get(ModuleRegistry);
	moduleRegistry.entities.push(
		Agent,
		AgentHistory,
		AgentCredentialDependency,
		AgentWorkflowDependency,
	);
});

testServer = utils.setupTestServer({
	endpointGroups: ['workflowDependencies'],
	enabledFeatures: ['feat:sharing', 'feat:advancedPermissions', 'feat:folders'],
	modules: ['data-table'],
});

beforeAll(() => {
	depRepo = Container.get(DataSource).getRepository(WorkflowDependency);
	agentDepRepo = Container.get(AgentCredentialDependencyRepository);
	agentWorkflowDepRepo = Container.get(AgentWorkflowDependencyRepository);
	agentHistoryRepo = Container.get(AgentHistoryRepository);
	agentRepo = Container.get(AgentRepository);
	projectRepo = Container.get(ProjectRepository);
	registerAgentUsageProvider();
});

/** Seed a workflow_dependency row (draft). */
async function seedDep(workflowId: string, dependencyType: string, dependencyKey: string) {
	await depRepo.save(
		depRepo.create({
			workflowId,
			workflowVersionId: 1,
			publishedVersionId: null,
			dependencyType: dependencyType as 'credentialId',
			dependencyKey,
			dependencyInfo: null,
			indexVersionId: 1,
		}),
	);
}

/** Seed a published agent whose draft and published config share `schema`, then index it. */
async function seedIndexedAgent(
	user: User,
	name: string,
	schema: Pick<AgentJsonConfig, 'credential' | 'tools'>,
) {
	const project = await projectRepo.getPersonalProjectForUserOrFail(user.id);
	const agent = await createAgent({
		name,
		projectId: project.id,
		schema: storedAgentConfig({
			name,
			model: 'openai/gpt-4.1-mini',
			instructions: 'Help the user',
			skills: [],
			...schema,
		}),
		integrations: [],
		tools: {},
		versionId: 'draft-version-1',
	});

	const publishedVersionId = randomUUID();
	await agentHistoryRepo.saveVersion(
		{
			versionId: publishedVersionId,
			agentId: agent.id,
			schema: agent.schema,
			tools: agent.tools,
			publishedBy: user,
		},
		{},
	);
	agent.activeVersionId = publishedVersionId;
	await agentRepo.save(agent);
	await agentDepRepo.refreshForAgent(agent.id, {});
	await agentWorkflowDepRepo.refreshForAgent(agent.id, {});

	return agent;
}

describe('POST /workflow-dependencies/counts', () => {
	it('should return counts only for workflows the user owns', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const ownerWorkflow = await createWorkflow({}, owner);
		const memberWorkflow = await createWorkflow({}, member);

		await seedDep(ownerWorkflow.id, 'credentialId', 'cred-1');
		await seedDep(memberWorkflow.id, 'credentialId', 'cred-2');

		// Member queries both workflows — should only see their own
		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [ownerWorkflow.id, memberWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).not.toHaveProperty(ownerWorkflow.id);
		expect(resp.body.data).toHaveProperty(memberWorkflow.id);
		expect(resp.body.data[memberWorkflow.id].credentialId).toBe(1);
	});

	it('should return counts for credential resources the user owns', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const ownerCred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const memberCred = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});

		// Create a workflow that uses both credentials
		const wf = await createWorkflow({}, owner);
		await seedDep(wf.id, 'credentialId', ownerCred.id);
		await seedDep(wf.id, 'credentialId', memberCred.id);

		// Member queries dependency counts for both credentials
		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [ownerCred.id, memberCred.id],
				resourceType: 'credential',
			});

		expect(resp.statusCode).toBe(200);
		// Member can only see their own credential
		expect(resp.body.data).not.toHaveProperty(ownerCred.id);
		expect(resp.body.data).toHaveProperty(memberCred.id);
		expect(resp.body.data[memberCred.id].workflowParent).toBe(1);
	});

	it('should count an agent once when draft and published versions use the credential', async () => {
		const owner = await createOwner();
		const credential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		await seedIndexedAgent(owner, 'Support Agent', { credential: credential.id, tools: [] });

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [credential.id], resourceType: 'credential' });

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data[credential.id].agentUsage).toBe(1);
	});

	it('should include counts for dependencies the user cannot access', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const memberWorkflow = await createWorkflow({}, member);
		const ownerCred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		// memberWorkflow uses a credential owned by the owner
		await seedDep(memberWorkflow.id, 'credentialId', ownerCred.id);

		// Member queries counts for their own workflow
		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [memberWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		// The credential count should include the inaccessible credential
		expect(resp.body.data[memberWorkflow.id].credentialId).toBe(1);
	});

	it('should count multiple dependency types on the same workflow', async () => {
		const owner = await createOwner();

		const workflow = await createWorkflow({}, owner);
		const subWorkflow = await createWorkflow({}, owner);
		const cred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		await seedDep(workflow.id, 'credentialId', cred.id);
		await seedDep(workflow.id, 'workflowCall', subWorkflow.id);

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [workflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data[workflow.id]).toMatchObject({
			credentialId: 1,
			workflowCall: 1,
			dataTableId: 0,
			workflowParent: 0,
		});
	});

	it('should return zero counts for an accessible resource with no dependencies', async () => {
		const owner = await createOwner();
		const workflow = await createWorkflow({}, owner);

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [workflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		// Accessible but no deps → empty object (no entry)
		expect(resp.body.data).not.toHaveProperty(workflow.id);
	});

	it('owner can see all workflows', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const ownerWorkflow = await createWorkflow({}, owner);
		const memberWorkflow = await createWorkflow({}, member);

		await seedDep(ownerWorkflow.id, 'credentialId', 'cred-1');
		await seedDep(memberWorkflow.id, 'credentialId', 'cred-2');

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({
				resourceIds: [ownerWorkflow.id, memberWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toHaveProperty(ownerWorkflow.id);
		expect(resp.body.data).toHaveProperty(memberWorkflow.id);
	});
});

describe('POST /workflow-dependencies/details', () => {
	it('should filter out inaccessible input resourceIds', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const memberWorkflow = await createWorkflow({}, member);
		const ownerWorkflow = await createWorkflow({}, owner);

		await seedDep(memberWorkflow.id, 'credentialId', 'cred-1');
		await seedDep(ownerWorkflow.id, 'credentialId', 'cred-2');

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [memberWorkflow.id, ownerWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toHaveProperty(memberWorkflow.id);
		expect(resp.body.data).not.toHaveProperty(ownerWorkflow.id);
	});

	it('should resolve names for accessible dependencies', async () => {
		const owner = await createOwner();

		const workflow1 = await createWorkflow({ name: 'Main WF' }, owner);
		const workflow2 = await createWorkflow({ name: 'Sub WF' }, owner);

		const cred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		await seedDep(workflow1.id, 'workflowCall', workflow2.id);
		await seedDep(workflow1.id, 'credentialId', cred.id);

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [workflow1.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		const result = resp.body.data[workflow1.id];
		expect(result.dependencies).toHaveLength(2);
		expect(result.inaccessibleCount).toBe(0);

		const subWf = result.dependencies.find((d: { type: string }) => d.type === 'workflowCall');
		expect(subWf).toMatchObject({ id: workflow2.id, name: 'Sub WF', type: 'workflowCall' });

		const credDep = result.dependencies.find((d: { type: string }) => d.type === 'credentialId');
		expect(credDep).toMatchObject({ id: cred.id, name: cred.name, type: 'credentialId' });
	});

	it('should return empty object when no resourceIds pass access filtering', async () => {
		const member = await createMember();
		const otherMember = await createMember();

		const otherWorkflow = await createWorkflow({}, otherMember);
		await seedDep(otherWorkflow.id, 'credentialId', 'cred-1');

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [otherWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toEqual({});
	});

	it('should return parent workflows for a credential resource', async () => {
		const owner = await createOwner();

		const cred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const parentWf = await createWorkflow({ name: 'Parent WF' }, owner);
		await seedDep(parentWf.id, 'credentialId', cred.id);

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [cred.id],
				resourceType: 'credential',
			});

		expect(resp.statusCode).toBe(200);
		const result = resp.body.data[cred.id];
		expect(result.dependencies).toHaveLength(1);
		expect(result.inaccessibleCount).toBe(0);
		expect(result.dependencies[0]).toMatchObject({
			id: parentWf.id,
			name: 'Parent WF',
			type: 'workflowParent',
		});
	});

	it('should resolve an accessible agent using a credential', async () => {
		const owner = await createOwner();
		const credential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const agent = await seedIndexedAgent(owner, 'Support Agent', {
			credential: credential.id,
			tools: [],
		});

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({ resourceIds: [credential.id], resourceType: 'credential' });

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data[credential.id]).toEqual({
			dependencies: [
				{
					id: agent.id,
					name: 'Support Agent',
					type: 'agentUsage',
					projectId: agent.projectId,
				},
			],
			inaccessibleCount: 0,
		});
	});

	it('should resolve an accessible agent using a workflow by id and by legacy name', async () => {
		const owner = await createOwner();
		const wfA = await createWorkflow({ name: 'Tool A' }, owner);
		const wfB = await createWorkflow({ name: 'Tool B' }, owner);
		const agent = await seedIndexedAgent(owner, 'Tool Agent', {
			tools: [
				{ type: 'workflow', workflow: 'Tool A', workflowId: wfA.id },
				{ type: 'workflow', workflow: 'Tool B' },
			],
		});

		const counts = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [wfA.id, wfB.id], resourceType: 'workflow' });

		expect(counts.statusCode).toBe(200);
		expect(counts.body.data[wfA.id].agentUsage).toBe(1);
		expect(counts.body.data[wfB.id].agentUsage).toBe(1);

		const details = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({ resourceIds: [wfA.id, wfB.id], resourceType: 'workflow' });

		expect(details.statusCode).toBe(200);
		const expected = {
			dependencies: [
				{ id: agent.id, name: 'Tool Agent', type: 'agentUsage', projectId: agent.projectId },
			],
			inaccessibleCount: 0,
		};
		expect(details.body.data[wfA.id]).toEqual(expected);
		expect(details.body.data[wfB.id]).toEqual(expected);
	});

	it('should report an inaccessible agent without exposing its details', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const credential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		await seedIndexedAgent(owner, 'Private Agent', { credential: credential.id, tools: [] });

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({ resourceIds: [credential.id], resourceType: 'credential' });

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data[credential.id]).toEqual({
			dependencies: [],
			inaccessibleCount: 1,
			inaccessibleAffectedCount: 1,
		});
	});

	it('should count an inaccessible caller once across both parent relationships', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const workflow = await createWorkflow({ name: 'Target workflow' }, member);
		const caller = await createWorkflow({ name: 'Private caller' }, owner);

		await seedDep(caller.id, 'workflowCall', workflow.id);
		await seedDep(caller.id, 'errorWorkflow', workflow.id);

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({ resourceIds: [workflow.id], resourceType: 'workflow' });

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data[workflow.id]).toEqual({
			dependencies: [],
			inaccessibleCount: 2,
			inaccessibleAffectedCount: 1,
		});
	});

	it('should exclude inaccessible deps and report inaccessibleCount', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const memberWorkflow = await createWorkflow({ name: 'Member WF' }, member);
		const ownerWorkflow = await createWorkflow({ name: 'Owner WF' }, owner);
		const memberSubWorkflow = await createWorkflow({ name: 'Member Sub' }, member);

		// memberWorkflow calls both an accessible and an inaccessible sub-workflow
		await seedDep(memberWorkflow.id, 'workflowCall', ownerWorkflow.id);
		await seedDep(memberWorkflow.id, 'workflowCall', memberSubWorkflow.id);

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [memberWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		const result = resp.body.data[memberWorkflow.id];
		expect(result.dependencies).toHaveLength(1);
		expect(result.inaccessibleCount).toBe(1);

		expect(result.dependencies[0]).toMatchObject({
			id: memberSubWorkflow.id,
			name: 'Member Sub',
			type: 'workflowCall',
		});
	});

	it('should drop dependencies referencing deleted resources instead of counting them as inaccessible', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const memberWorkflow = await createWorkflow({}, member);
		const memberCred = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		const ownerCred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});

		// One usable credential, one existing credential the member cannot use,
		// and one index entry left behind by a deleted credential
		await seedDep(memberWorkflow.id, 'credentialId', memberCred.id);
		await seedDep(memberWorkflow.id, 'credentialId', ownerCred.id);
		await seedDep(memberWorkflow.id, 'credentialId', 'deleted-cred-id');

		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [memberWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		const result = resp.body.data[memberWorkflow.id];
		expect(result.dependencies).toHaveLength(2);
		expect(result.dependencies).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: memberCred.id, type: 'credentialId' }),
				expect.objectContaining({ id: ownerCred.id, type: 'credentialId', unavailable: true }),
			]),
		);
		expect(result.inaccessibleCount).toBe(0);
	});

	it('should drop workflow call dependencies referencing deleted workflows', async () => {
		const owner = await createOwner();

		const workflow = await createWorkflow({ name: 'Main WF' }, owner);
		const subWorkflow = await createWorkflow({ name: 'Sub WF' }, owner);

		await seedDep(workflow.id, 'workflowCall', subWorkflow.id);
		await seedDep(workflow.id, 'workflowCall', 'deleted-wf-id');

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [workflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		const result = resp.body.data[workflow.id];
		expect(result.dependencies).toHaveLength(1);
		expect(result.dependencies[0]).toMatchObject({
			id: subWorkflow.id,
			name: 'Sub WF',
			type: 'workflowCall',
		});
		expect(result.inaccessibleCount).toBe(0);
	});

	it('should return details for a shared workflow', async () => {
		const owner = await createOwner();
		const member = await createMember();

		const sharedWorkflow = await createWorkflow({ name: 'Shared WF' }, owner);
		await shareWorkflowWithUsers(sharedWorkflow, [member]);

		const cred = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		await seedDep(sharedWorkflow.id, 'credentialId', cred.id);

		// Member can access the shared workflow
		const resp = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: [sharedWorkflow.id],
				resourceType: 'workflow',
			});

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toHaveProperty(sharedWorkflow.id);
		// Member can access the shared workflow but not the owner's credential,
		// so the credential is listed by name as unavailable, not hidden in the count
		expect(resp.body.data[sharedWorkflow.id].dependencies).toEqual([
			{ id: cred.id, name: cred.name, type: 'credentialId', unavailable: true },
		]);
		expect(resp.body.data[sharedWorkflow.id].inaccessibleCount).toBe(0);
	});

	it('should require resourceType in the request body', async () => {
		const owner = await createOwner();

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: ['some-id'],
			});

		expect(resp.statusCode).toBe(400);
	});

	it('should reject invalid resourceType', async () => {
		const owner = await createOwner();

		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({
				resourceIds: ['some-id'],
				resourceType: 'invalid',
			});

		expect(resp.statusCode).toBe(400);
	});

	it('should reject empty resourceIds array', async () => {
		const owner = await createOwner();

		const resp = await testServer.authAgentFor(owner).post('/workflow-dependencies/details').send({
			resourceIds: [],
			resourceType: 'workflow',
		});

		expect(resp.statusCode).toBe(400);
	});
});

describe('Workflow and credential ID collisions', () => {
	it('should report no dependents for an unused workflow that shares a credential ID', async () => {
		const owner = await createOwner();
		const credential = await saveCredential(randomCredentialPayload(), {
			user: owner,
			role: 'credential:owner',
		});
		const workflow = await createWorkflow({ id: credential.id, nodes: [] }, owner);
		const credentialUser = await createWorkflow({ name: 'Credential user' }, owner);
		await seedDep(credentialUser.id, 'credentialId', credential.id);

		const counts = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [workflow.id], resourceType: 'workflow' });
		const details = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({ resourceIds: [workflow.id], resourceType: 'workflow' });

		expect(counts.statusCode).toBe(200);
		expect(details.statusCode).toBe(200);
		expect.soft(counts.body.data).toEqual({});
		expect.soft(details.body.data).toEqual({});
	});

	it.each([
		{ scenario: 'a single workflow with distinct IDs', matchingIds: false, batch: false },
		{ scenario: 'a single workflow with matching IDs', matchingIds: true, batch: false },
		{ scenario: 'a batch with distinct IDs', matchingIds: false, batch: true },
		{ scenario: 'a batch with matching IDs', matchingIds: true, batch: true },
	])('should list only workflow callers for $scenario', async ({ matchingIds, batch }) => {
		const owner = await createOwner();
		const member = await createMember();
		const credential = await saveCredential(randomCredentialPayload(), {
			user: member,
			role: 'credential:owner',
		});
		const workflow = await createWorkflow(
			{ id: matchingIds ? credential.id : randomUUID(), name: 'Target workflow' },
			member,
		);
		const caller = await createWorkflow({ name: 'Workflow caller' }, member);
		const privateCaller = await createWorkflow({ name: 'Private workflow caller' }, owner);
		const credentialUser = await createWorkflow({ name: 'Credential user' }, member);
		await seedDep(caller.id, 'workflowCall', workflow.id);
		await seedDep(privateCaller.id, 'workflowCall', workflow.id);
		await seedDep(credentialUser.id, 'credentialId', credential.id);

		// A batch also loads the credential use through its source workflow.
		const resourceIds = batch ? [workflow.id, credentialUser.id] : [workflow.id];
		const counts = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds, resourceType: 'workflow' });
		const details = await testServer
			.authAgentFor(member)
			.post('/workflow-dependencies/details')
			.send({ resourceIds, resourceType: 'workflow' });

		expect(counts.statusCode).toBe(200);
		expect(details.statusCode).toBe(200);
		expect.soft(counts.body.data[workflow.id]).toEqual({
			agentUsage: 0,
			credentialId: 0,
			dataTableId: 0,
			errorWorkflow: 0,
			errorWorkflowParent: 0,
			workflowCall: 0,
			workflowParent: 2,
		});
		expect.soft(details.body.data[workflow.id]).toEqual({
			dependencies: [{ id: caller.id, name: caller.name, type: 'workflowParent' }],
			inaccessibleCount: 1,
			inaccessibleAffectedCount: 1,
		});

		if (batch) {
			expect.soft(counts.body.data[credentialUser.id]).toMatchObject({
				credentialId: 1,
				workflowParent: 0,
			});
			expect.soft(details.body.data[credentialUser.id]).toEqual({
				dependencies: [{ id: credential.id, name: credential.name, type: 'credentialId' }],
				inaccessibleCount: 0,
			});
		}
	});
});

describe('GET /workflow-dependencies/projects/:projectId/folders/:folderId', () => {
	it('should return deduplicated dependencies for every workflow in the folder hierarchy', async () => {
		const owner = await createOwner();
		const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);

		const folder = await createFolder(project, { name: 'Parent' });
		const subFolder = await createFolder(project, { name: 'Child', parentFolder: folder });

		const subWorkflow = await createWorkflow({ name: 'Sub WF' }, owner);
		const inFolder = await createWorkflow({ name: 'In folder', parentFolder: folder }, owner);
		const inSubFolder = await createWorkflow(
			{ name: 'In subfolder', parentFolder: subFolder },
			owner,
		);

		// Both workflows call the same sub-workflow, so the result must list it once.
		await seedDep(inFolder.id, 'workflowCall', subWorkflow.id);
		await seedDep(inSubFolder.id, 'workflowCall', subWorkflow.id);

		const resp = await testServer
			.authAgentFor(owner)
			.get(`/workflow-dependencies/projects/${project.id}/folders/${folder.id}`);

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toHaveLength(1);
		expect(resp.body.data[0]).toMatchObject({
			id: subWorkflow.id,
			name: 'Sub WF',
			type: 'workflowCall',
		});
	});

	it('should return the data tables used by the workflows in the folder hierarchy', async () => {
		const owner = await createOwner();
		const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);

		const folder = await createFolder(project, { name: 'Parent' });
		const subFolder = await createFolder(project, { name: 'Child', parentFolder: folder });

		const dataTable = await createDataTable(project, { name: 'Customers' });
		const inFolder = await createWorkflow({ name: 'In folder', parentFolder: folder }, owner);
		const inSubFolder = await createWorkflow(
			{ name: 'In subfolder', parentFolder: subFolder },
			owner,
		);

		await seedDep(inFolder.id, 'dataTableId', dataTable.id);
		await seedDep(inSubFolder.id, 'dataTableId', dataTable.id);

		const resp = await testServer
			.authAgentFor(owner)
			.get(`/workflow-dependencies/projects/${project.id}/folders/${folder.id}`);

		expect(resp.statusCode).toBe(200);
		expect(resp.body.data).toHaveLength(1);
		// The move warning compares `projectId` with the destination, so it must come back.
		expect(resp.body.data[0]).toEqual({
			id: dataTable.id,
			name: 'Customers',
			type: 'dataTableId',
			projectId: project.id,
		});
	});

	it('should deny a user without access to the project', async () => {
		const owner = await createOwner();
		const member = await createMember();
		const ownerProject = await projectRepo.getPersonalProjectForUserOrFail(owner.id);

		const folder = await createFolder(ownerProject, { name: 'Owner folder' });
		const subWorkflow = await createWorkflow({ name: 'Sub WF' }, owner);
		const inFolder = await createWorkflow({ name: 'In folder', parentFolder: folder }, owner);
		await seedDep(inFolder.id, 'workflowCall', subWorkflow.id);

		const resp = await testServer
			.authAgentFor(member)
			.get(`/workflow-dependencies/projects/${ownerProject.id}/folders/${folder.id}`);

		expect(resp.statusCode).toBe(403);
	});
});

// CONTEXT-711: a Data Table node can select its table "From list", "By ID" or "By Name".
// The dependency index must link the workflow to the table in every mode.
describe('Data table dependencies indexed from Data Table nodes', () => {
	async function createIndexedWorkflowUsingDataTable(
		owner: User,
		name: string,
		dataTableId: { mode: string; value: string },
	) {
		const workflow = await createWorkflow(
			{
				name,
				nodes: [
					{
						id: randomUUID(),
						name: 'Data table',
						type: 'n8n-nodes-base.dataTable',
						typeVersion: 1,
						position: [0, 0],
						parameters: { operation: 'get', dataTableId: { __rl: true, ...dataTableId } },
					},
				],
			},
			owner,
		);
		// `createWorkflow` seeds only node type rows, so index the workflow again from scratch.
		const workflowIndexService = Container.get(WorkflowIndexService);
		await workflowIndexService.removeDependenciesForWorkflow(workflow.id);
		await workflowIndexService.updateIndexForDraft(workflow);
		return workflow;
	}

	async function getDetails(
		owner: User,
		resourceIds: string[],
		resourceType: string,
	): Promise<DependenciesBatchResponse> {
		const resp = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/details')
			.send({ resourceIds, resourceType });
		expect(resp.statusCode).toBe(200);
		return resp.body.data as DependenciesBatchResponse;
	}

	it.each([
		['list', 'id'],
		['id', 'id'],
		['name', 'name'],
	] as const)(
		'should list the data table as a dependency of a workflow that selects it in "%s" mode',
		async (mode, valueSource) => {
			const owner = await createOwner();
			const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);
			const dataTable = await createDataTable(project, { name: `Customers ${mode}` });

			const workflow = await createIndexedWorkflowUsingDataTable(owner, `Uses table by ${mode}`, {
				mode,
				value: dataTable[valueSource],
			});

			const data = await getDetails(owner, [workflow.id], 'workflow');

			expect(data[workflow.id].dependencies).toContainEqual(
				expect.objectContaining({
					id: dataTable.id,
					name: dataTable.name,
					type: 'dataTableId',
					projectId: project.id,
				}),
			);
		},
	);

	it.each([
		['list', 'id'],
		['id', 'id'],
		['name', 'name'],
	] as const)(
		'should list a workflow that selects the data table in "%s" mode as a dependent of the data table',
		async (mode, valueSource) => {
			const owner = await createOwner();
			const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);
			const dataTable = await createDataTable(project, { name: `Orders ${mode}` });

			const workflow = await createIndexedWorkflowUsingDataTable(owner, `Uses table by ${mode}`, {
				mode,
				value: dataTable[valueSource],
			});

			const data = await getDetails(owner, [dataTable.id], 'dataTable');

			expect(data).toMatchObject({
				[dataTable.id]: {
					dependencies: expect.arrayContaining([
						expect.objectContaining({ id: workflow.id, type: 'workflowParent' }),
					]),
				},
			});
		},
	);

	it('should count a data table selected by name in both directions', async () => {
		const owner = await createOwner();
		const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);
		const dataTable = await createDataTable(project, { name: 'Counted table' });
		const workflow = await createIndexedWorkflowUsingDataTable(owner, 'Counts by name', {
			mode: 'name',
			value: dataTable.name,
		});

		const workflowCounts = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [workflow.id], resourceType: 'workflow' });
		const dataTableCounts = await testServer
			.authAgentFor(owner)
			.post('/workflow-dependencies/counts')
			.send({ resourceIds: [dataTable.id], resourceType: 'dataTable' });

		expect(workflowCounts.body.data[workflow.id].dataTableId).toBe(1);
		expect(dataTableCounts.body.data[dataTable.id].workflowParent).toBe(1);
	});

	it('should match a data table name without regard to case', async () => {
		const owner = await createOwner();
		const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);
		const dataTable = await createDataTable(project, { name: 'Mixed Case Table' });
		const workflow = await createIndexedWorkflowUsingDataTable(owner, 'Uses lower case name', {
			mode: 'name',
			value: 'mixed case table',
		});

		const workflowData = await getDetails(owner, [workflow.id], 'workflow');
		const dataTableData = await getDetails(owner, [dataTable.id], 'dataTable');

		expect(workflowData[workflow.id].dependencies).toContainEqual(
			expect.objectContaining({ id: dataTable.id, type: 'dataTableId' }),
		);
		expect(dataTableData[dataTable.id].dependencies).toContainEqual(
			expect.objectContaining({ id: workflow.id, type: 'workflowParent' }),
		);
	});

	it('should not link a workflow to a data table of the same name in another project', async () => {
		const owner = await createOwner();
		const otherUser = await createMember();
		const project = await projectRepo.getPersonalProjectForUserOrFail(owner.id);
		const otherProject = await projectRepo.getPersonalProjectForUserOrFail(otherUser.id);
		const ownTable = await createDataTable(project, { name: 'Shared name' });
		const otherTable = await createDataTable(otherProject, { name: 'Shared name' });
		const workflow = await createIndexedWorkflowUsingDataTable(owner, 'Uses own table', {
			mode: 'name',
			value: 'Shared name',
		});

		const workflowData = await getDetails(owner, [workflow.id], 'workflow');
		const otherTableData = await getDetails(owner, [otherTable.id], 'dataTable');

		const dataTableIds = workflowData[workflow.id].dependencies
			.filter((dependency) => dependency.type === 'dataTableId')
			.map((dependency) => dependency.id);
		expect(dataTableIds).toEqual([ownTable.id]);
		expect(otherTableData[otherTable.id]).toBeUndefined();
	});

	it('should not list a data table selected by a name that no data table has', async () => {
		const owner = await createOwner();
		const workflow = await createIndexedWorkflowUsingDataTable(owner, 'Uses missing table', {
			mode: 'name',
			value: 'No such table',
		});

		const data = await getDetails(owner, [workflow.id], 'workflow');

		expect(data[workflow.id]?.dependencies ?? []).toEqual([]);
	});
});
