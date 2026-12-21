import type { CustomFieldDefinitionResponse } from '@n8n/api-types';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

beforeAll(async () => {
	await testModules.loadModules(['agents']);
});

const testServer = utils.setupTestServer({
	endpointGroups: ['ai', 'custom-fields'],
	modules: ['custom-fields'],
});

let owner: User;
let project: Project;
let department: CustomFieldDefinitionResponse;

const optionId = (definition: CustomFieldDefinitionResponse, label: string) =>
	definition.options.find((option) => option.label === label)!.id;

const defineField = async (body: Record<string, unknown>) => {
	const response = await testServer
		.authAgentFor(owner)
		.post('/custom-fields')
		.send({ appliesTo: ['agent'], ...body })
		.expect(200);
	return response.body.data as CustomFieldDefinitionResponse;
};

const agentsUrl = () => `/projects/${project.id}/agents/v2`;

const createAgent = (body: Record<string, unknown>) =>
	testServer
		.authAgentFor(owner)
		.post(agentsUrl())
		.send({ name: 'Support Agent', ...body });

const getAgent = async (agentId: string) =>
	(await testServer.authAgentFor(owner).get(`${agentsUrl()}/${agentId}`).expect(200)).body.data;

beforeAll(async () => {
	owner = await createOwner();
	project = await createTeamProject('Custom fields', owner);
});

beforeEach(async () => {
	department = await defineField({
		key: 'department',
		label: 'Department',
		type: 'single-select',
		options: ['Finance', 'Sales'],
	});
	await defineField({
		key: 'region',
		label: 'Region',
		type: 'multi-select',
		options: ['EU', 'US'],
	});
	await defineField({
		key: 'workflow_only',
		label: 'Workflow only',
		type: 'single-select',
		appliesTo: ['workflow'],
		options: ['A'],
	});
});

afterEach(async () => {
	await testDb.truncate(['AgentCustomFieldValue', 'CustomFieldDefinition']);
	await Container.get(AgentRepository).delete({});
});

afterAll(async () => {
	await testDb.truncate(['User']);
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
});

describe('agent custom field values', () => {
	test('create stores the values, and GET and both lists return them', async () => {
		const created = await createAgent({
			customFields: { department: { label: 'Finance' }, region: [{ label: 'US' }] },
		}).expect(200);

		const expected = {
			department: {
				type: 'single-select',
				value: { id: optionId(department, 'Finance'), label: 'Finance' },
			},
			region: { type: 'multi-select', value: [expect.objectContaining({ label: 'US' })] },
		};
		const agentId = created.body.data.id;
		expect(created.body.data.customFields).toEqual(expected);
		expect((await getAgent(agentId)).customFields).toEqual(expected);

		const other = (await createAgent({ name: 'Other Agent' }).expect(200)).body.data;

		const projectList = await testServer.authAgentFor(owner).get(agentsUrl()).expect(200);
		const globalList = await testServer.authAgentFor(owner).get('/agents/v2').expect(200);
		for (const list of [projectList, globalList]) {
			const byId = new Map(list.body.data.map((agent: { id: string }) => [agent.id, agent]));
			expect(byId.get(agentId)).toMatchObject({ customFields: expected });
			expect(byId.get(other.id)).toMatchObject({ customFields: {} });
		}
	});

	test('PUT applies a partial map, also when the config does not change', async () => {
		const agentId = (
			await createAgent({ customFields: { department: optionId(department, 'Finance') } }).expect(
				200,
			)
		).body.data.id;

		// A GET body sent back unchanged, with one changed value.
		const loaded = await getAgent(agentId);
		const updated = await testServer
			.authAgentFor(owner)
			.put(`${agentsUrl()}/${agentId}`)
			.send({ ...loaded, customFields: { ...loaded.customFields, region: [{ label: 'EU' }] } })
			.expect(200);

		expect(updated.body.data.customFields).toEqual({
			department: expect.objectContaining({ value: expect.objectContaining({ label: 'Finance' }) }),
			region: { type: 'multi-select', value: [expect.objectContaining({ label: 'EU' })] },
		});

		await testServer
			.authAgentFor(owner)
			.put(`${agentsUrl()}/${agentId}`)
			.send({
				config: loaded.config,
				baseConfigHash: loaded.configHash,
				customFields: { department: null },
			})
			.expect(200);
		expect((await getAgent(agentId)).customFields).toEqual({
			region: expect.objectContaining({ type: 'multi-select' }),
		});
	});

	test('PUT /config saves config and values in one request', async () => {
		const agentId = (
			await createAgent({
				customFields: { department: { label: 'Finance' } },
			}).expect(200)
		).body.data.id;
		const loaded = await getAgent(agentId);

		await testServer
			.authAgentFor(owner)
			.put(`${agentsUrl()}/${agentId}/config`)
			.send({
				config: { ...loaded.config, instructions: 'Answer in short sentences' },
				baseConfigHash: loaded.configHash,
				customFields: { department: { label: 'Sales' }, region: [{ label: 'EU' }] },
			})
			.expect(200);

		const saved = await getAgent(agentId);
		expect(saved.config.instructions).toBe('Answer in short sentences');
		expect(saved.customFields.department).toMatchObject({ value: { label: 'Sales' } });
		expect(saved.customFields.region).toMatchObject({ value: [{ label: 'EU' }] });
	});

	test('PUT with only changed values fails for an archived agent', async () => {
		const agentId = (await createAgent({}).expect(200)).body.data.id;
		const loaded = await getAgent(agentId);
		await Container.get(AgentRepository).update(agentId, { isArchived: true });

		await testServer
			.authAgentFor(owner)
			.put(`${agentsUrl()}/${agentId}`)
			.send({
				config: loaded.config,
				baseConfigHash: loaded.configHash,
				customFields: { department: { label: 'Finance' } },
			})
			.expect(400);
		await Container.get(AgentRepository).update(agentId, { isArchived: false });
		expect((await getAgent(agentId)).customFields).toEqual({});
	});

	test('a field that is not for agents fails the create, and no agent is saved', async () => {
		const response = await createAgent({ customFields: { workflow_only: { label: 'A' } } });

		expect(response.status).toBe(400);
		expect(await Container.get(AgentRepository).count()).toBe(0);
	});
});
