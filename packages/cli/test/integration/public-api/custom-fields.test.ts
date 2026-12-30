import { testDb, testModules } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { packagedModules } from '@/modules/modules.manifest';

import { createMemberWithApiKey, createOwnerWithApiKey } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

beforeAll(async () => await testModules.loadModules(['skills', 'agents'], packagedModules));

const testServer = utils.setupTestServer({
	endpointGroups: ['publicApi'],
	modules: ['custom-fields'],
});

let owner: User;
let member: User;
let ownerAgent: SuperAgentTest;
let memberAgent: SuperAgentTest;

const departmentBody = {
	key: 'department',
	label: 'Department',
	type: 'single-select',
	appliesTo: ['workflow', 'agent'],
	options: ['Finance', 'Sales'],
};

const workflowBody = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	nodes: [
		{
			id: 'uuid-1234',
			parameters: {},
			name: 'Start',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [240, 300],
		},
	],
	connections: {},
	settings: {},
	...extra,
});

const createDepartment = async () =>
	(await ownerAgent.post('/custom-fields').send(departmentBody).expect(201)).body;

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	member = await createMemberWithApiKey();
});

beforeEach(() => {
	ownerAgent = testServer.publicApiAgentFor(owner);
	memberAgent = testServer.publicApiAgentFor(member);
});

afterEach(async () => {
	process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
	await testDb.truncate([
		'WorkflowCustomFieldValue',
		'AgentCustomFieldValue',
		'CustomFieldDefinition',
		'SharedWorkflow',
		'WorkflowEntity',
	]);
	await Container.get(AgentRepository).delete({});
});

afterAll(() => {
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
});

describe('/custom-fields', () => {
	test('creates, reads, lists, updates and deletes a definition', async () => {
		const created = await createDepartment();
		expect(created).toMatchObject({
			id: expect.any(String),
			key: 'department',
			type: 'single-select',
			options: [
				expect.objectContaining({ label: 'Finance' }),
				expect.objectContaining({ label: 'Sales' }),
			],
		});

		await ownerAgent.get(`/custom-fields/${created.id}`).expect(200);

		const updated = await ownerAgent
			.patch(`/custom-fields/${created.id}`)
			.send({ label: 'Team', options: [{ label: 'Legal' }] })
			.expect(200);
		expect(updated.body.label).toBe('Team');
		expect(updated.body.options).toHaveLength(3);

		const deleted = await ownerAgent.delete(`/custom-fields/${created.id}`).expect(200);
		expect(deleted.body.id).toBe(created.id);
		await ownerAgent.get(`/custom-fields/${created.id}`).expect(404);
	});

	test('pages the list with a cursor', async () => {
		await createDepartment();
		await ownerAgent
			.post('/custom-fields')
			.send({ key: 'owner', label: 'Owner', type: 'user', appliesTo: ['workflow'] })
			.expect(201);

		const first = await ownerAgent.get('/custom-fields?limit=1').expect(200);
		expect(first.body.data).toHaveLength(1);
		expect(first.body.nextCursor).toEqual(expect.any(String));

		const second = await ownerAgent
			.get(`/custom-fields?limit=1&cursor=${first.body.nextCursor}`)
			.expect(200);
		expect(second.body.data).toHaveLength(1);
		expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
		expect(second.body.nextCursor).toBeNull();
	});

	test('rejects unknown body fields', async () => {
		await ownerAgent
			.post('/custom-fields')
			.send({ ...departmentBody, extra: true })
			.expect(400);
	});

	test('a member can read but not change definitions', async () => {
		const created = await createDepartment();

		const list = await memberAgent.get('/custom-fields').expect(200);
		expect(list.body.data).toHaveLength(1);
		await memberAgent.get(`/custom-fields/${created.id}`).expect(200);

		await memberAgent
			.post('/custom-fields')
			.send({ ...departmentBody, key: 'other' })
			.expect(403);
		await memberAgent.patch(`/custom-fields/${created.id}`).send({ label: 'X' }).expect(403);
		await memberAgent.delete(`/custom-fields/${created.id}`).expect(403);
	});

	test('the list needs the customField:list scope and a single read needs customField:read', async () => {
		const created = await createDepartment();
		const listOnly = testServer.publicApiAgentFor(
			await createOwnerWithApiKey({ scopes: ['customField:list'] }),
		);
		const readOnly = testServer.publicApiAgentFor(
			await createOwnerWithApiKey({ scopes: ['customField:read'] }),
		);

		await listOnly.get('/custom-fields').expect(200);
		await listOnly.get(`/custom-fields/${created.id}`).expect(403);
		await readOnly.get('/custom-fields').expect(403);
		await readOnly.get(`/custom-fields/${created.id}`).expect(200);
	});

	test('returns 404 when the feature is off', async () => {
		const created = await createDepartment();
		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

		await ownerAgent.get('/custom-fields').expect(404);
		await ownerAgent.get(`/custom-fields/${created.id}`).expect(404);
		await ownerAgent.post('/custom-fields').send(departmentBody).expect(404);
		await ownerAgent.patch(`/custom-fields/${created.id}`).send({ label: 'X' }).expect(404);
		await ownerAgent.delete(`/custom-fields/${created.id}`).expect(404);
	});
});

describe('workflow custom field values', () => {
	test('sets, keeps and clears values through create and update', async () => {
		await createDepartment();

		const created = await ownerAgent
			.post('/workflows')
			.send(workflowBody('Invoices', { customFields: { department: { label: 'Finance' } } }))
			.expect(200);
		expect(created.body.customFields).toEqual({
			department: { type: 'single-select', value: { id: expect.any(String), label: 'Finance' } },
		});

		const id = created.body.id as string;
		const kept = await ownerAgent.put(`/workflows/${id}`).send(workflowBody('Renamed')).expect(200);
		expect(kept.body.customFields.department.value.label).toBe('Finance');

		const fetched = await ownerAgent.get(`/workflows/${id}`).expect(200);
		expect(fetched.body.customFields.department.value.label).toBe('Finance');

		const optionId: string = fetched.body.customFields.department.value.id;
		expect(optionId).toMatch(/^[1-9]\d*$/);
		const updated = await ownerAgent
			.put(`/workflows/${id}`)
			.send(workflowBody('Renamed', { customFields: { department: optionId } }))
			.expect(200);
		expect(updated.body.customFields.department.value).toEqual({ id: optionId, label: 'Finance' });

		const cleared = await ownerAgent
			.put(`/workflows/${id}`)
			.send(workflowBody('Renamed', { customFields: { department: null } }))
			.expect(200);
		expect(cleared.body.customFields).toEqual({});
	});

	test('rejects an unknown key', async () => {
		await ownerAgent
			.post('/workflows')
			.send(workflowBody('Invoices', { customFields: { unknown: 'x' } }))
			.expect(400);
	});

	test('filters the list by custom field values', async () => {
		await createDepartment();
		await ownerAgent
			.post('/workflows')
			.send(workflowBody('Finance flow', { customFields: { department: { label: 'Finance' } } }))
			.expect(200);
		await ownerAgent
			.post('/workflows')
			.send(workflowBody('Sales flow', { customFields: { department: { label: 'Sales' } } }))
			.expect(200);

		const filter = encodeURIComponent(JSON.stringify({ department: 'finance' }));
		const response = await ownerAgent.get(`/workflows?customFields=${filter}`).expect(200);
		expect(response.body.data.map((w: { name: string }) => w.name)).toEqual(['Finance flow']);
		expect(response.body.data[0].customFields.department.value.label).toBe('Finance');

		const id = response.body.data[0].customFields.department.value.id;
		const idFilter = encodeURIComponent(JSON.stringify({ department: { id } }));
		const byId = await ownerAgent.get(`/workflows?customFields=${idFilter}`).expect(200);
		expect(byId.body.data.map((w: { name: string }) => w.name)).toEqual(['Finance flow']);

		await ownerAgent.get('/workflows?customFields=not-json').expect(400);
	});

	test('ignores values, input and filters when the feature is off', async () => {
		await createDepartment();
		const created = await ownerAgent
			.post('/workflows')
			.send(workflowBody('Finance flow', { customFields: { department: { label: 'Finance' } } }))
			.expect(200);
		await ownerAgent.post('/workflows').send(workflowBody('Other flow')).expect(200);

		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

		const fetched = await ownerAgent.get(`/workflows/${created.body.id}`).expect(200);
		expect(fetched.body).not.toHaveProperty('customFields');

		const updated = await ownerAgent
			.put(`/workflows/${created.body.id}`)
			.send(workflowBody('Finance flow', { customFields: { department: null } }))
			.expect(200);
		expect(updated.body).not.toHaveProperty('customFields');

		const filter = encodeURIComponent(JSON.stringify({ department: 'Finance' }));
		const list = await ownerAgent.get(`/workflows?customFields=${filter}`).expect(200);
		expect(list.body.data).toHaveLength(2);
		expect(list.body.data[0]).not.toHaveProperty('customFields');

		process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
		const after = await ownerAgent.get(`/workflows/${created.body.id}`).expect(200);
		expect(after.body.customFields.department.value.label).toBe('Finance');
	});
});

describe('agent custom field values', () => {
	test('sets, keeps and filters values through the public API', async () => {
		await createDepartment();

		const created = await ownerAgent
			.post('/agents')
			.send({ name: 'Finance agent', customFields: { department: { label: 'Finance' } } })
			.expect(201);
		expect(created.body.customFields.department.value.label).toBe('Finance');
		await ownerAgent.post('/agents').send({ name: 'Other agent' }).expect(201);

		const id = created.body.id as string;
		const { customFields: _, ...withoutValues } = created.body as Record<string, unknown>;
		const kept = await ownerAgent.put(`/agents/${id}`).send(withoutValues).expect(200);
		expect(kept.body.customFields.department.value.label).toBe('Finance');

		const changed = await ownerAgent
			.put(`/agents/${id}`)
			.send({ ...kept.body, customFields: { department: { label: 'Sales' } } })
			.expect(200);
		expect(changed.body.customFields.department.value.label).toBe('Sales');

		const filter = encodeURIComponent(JSON.stringify({ department: 'Sales' }));
		const list = await ownerAgent.get(`/agents?customFields=${filter}`).expect(200);
		expect(list.body.data.map((a: { id: string }) => a.id)).toEqual([id]);
		expect(list.body.data[0].customFields.department.value.label).toBe('Sales');

		const fetched = await ownerAgent.get(`/agents/${id}`).expect(200);
		expect(fetched.body.customFields.department.value.label).toBe('Sales');
	});

	test('refuses value changes on an archived agent without a configuration', async () => {
		await createDepartment();
		const created = await ownerAgent
			.post('/agents')
			.send({ name: 'Finance agent', customFields: { department: { label: 'Finance' } } })
			.expect(201);
		const id = created.body.id as string;
		await Container.get(AgentRepository).update(id, { isArchived: true, schema: null });

		await ownerAgent
			.put(`/agents/${id}`)
			.send({ ...created.body, config: null, customFields: { department: { label: 'Sales' } } })
			.expect(400);

		const fetched = await ownerAgent.get(`/agents/${id}`).expect(200);
		expect(fetched.body.customFields.department.value.label).toBe('Finance');
	});

	test('ignores values and filters when the feature is off', async () => {
		await createDepartment();
		const created = await ownerAgent
			.post('/agents')
			.send({ name: 'Finance agent', customFields: { department: { label: 'Finance' } } })
			.expect(201);
		await ownerAgent.post('/agents').send({ name: 'Other agent' }).expect(201);

		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

		const fetched = await ownerAgent.get(`/agents/${created.body.id}`).expect(200);
		expect(fetched.body).not.toHaveProperty('customFields');

		const filter = encodeURIComponent(JSON.stringify({ department: 'Finance' }));
		const list = await ownerAgent.get(`/agents?customFields=${filter}`).expect(200);
		expect(list.body.data).toHaveLength(2);
	});
});
