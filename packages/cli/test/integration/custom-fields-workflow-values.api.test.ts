import type { CustomFieldDefinitionResponse } from '@n8n/api-types';
import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Person, WorkflowCustomFieldValue } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { createMember, createOwner } from '@test-integration/db/users';
import { makeWorkflow } from '@test-integration/utils';
import * as utils from '@test-integration/utils';

process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'custom-fields'],
	enabledFeatures: ['feat:sharing'],
	modules: ['custom-fields'],
});

let owner: User;
let member: Person;
let department: CustomFieldDefinitionResponse;
let region: CustomFieldDefinitionResponse;
let tier: CustomFieldDefinitionResponse;

const optionId = (definition: CustomFieldDefinitionResponse, label: string) =>
	definition.options.find((option) => option.label === label)!.id;

const defineField = async (body: Record<string, unknown>) => {
	const response = await testServer
		.authAgentFor(owner)
		.post('/custom-fields')
		.send({ appliesTo: ['workflow'], ...body })
		.expect(200);
	return response.body.data as CustomFieldDefinitionResponse;
};

const patch = (workflowId: string, body: Record<string, unknown>) =>
	testServer.authAgentFor(owner).patch(`/workflows/${workflowId}`).send(body);

const getWorkflow = async (workflowId: string) =>
	(await testServer.authAgentFor(owner).get(`/workflows/${workflowId}`).expect(200)).body.data;

beforeAll(async () => {
	owner = await createOwner();
	member = await createMember();
});

beforeEach(async () => {
	department = await defineField({
		key: 'department',
		label: 'Department',
		type: 'single-select',
		options: ['Finance', 'Sales'],
	});
	region = await defineField({
		key: 'region',
		label: 'Region',
		type: 'multi-select',
		options: ['EU', 'US'],
	});
	tier = await defineField({
		key: 'tier',
		label: 'Tier',
		type: 'single-select',
		required: true,
		options: ['Gold'],
	});
	await defineField({ key: 'steward', label: 'Steward', type: 'user' });
});

afterEach(async () => {
	await testDb.truncate([
		'WorkflowCustomFieldValue',
		'CustomFieldDefinition',
		'SharedWorkflow',
		'WorkflowEntity',
	]);
	process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
});

afterAll(async () => {
	await testDb.truncate(['User']);
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
});

describe('workflow custom field values', () => {
	test('create stores the values, and GET and the list return them', async () => {
		const created = await testServer
			.authAgentFor(owner)
			.post('/workflows')
			.send({
				...makeWorkflow(),
				customFields: {
					department: { label: 'Finance' },
					region: [optionId(region, 'US'), { label: 'eu' }],
					steward: member.id,
				},
			})
			.expect(200);

		const expected = {
			department: {
				type: 'single-select',
				value: { id: optionId(department, 'Finance'), label: 'Finance' },
			},
			// Option position order, not request order.
			region: {
				type: 'multi-select',
				value: [
					{ id: optionId(region, 'EU'), label: 'EU' },
					{ id: optionId(region, 'US'), label: 'US' },
				],
			},
			steward: {
				type: 'user',
				value: expect.objectContaining({ id: member.id, email: member.email }),
			},
		};
		const workflowId = created.body.data.id;
		expect(created.body.data.customFields).toEqual(expected);
		expect((await getWorkflow(workflowId)).customFields).toEqual(expected);

		const other = await createWorkflow({}, owner);
		const list = await testServer.authAgentFor(owner).get('/workflows').expect(200);
		const byId = new Map(list.body.data.map((w: { id: string }) => [w.id, w]));
		expect(byId.get(workflowId)).toMatchObject({ customFields: expected });
		expect(byId.get(other.id)).toMatchObject({ customFields: {} });
	});

	test('PATCH applies a partial map, keeps versionId and checksum, and clears with null or []', async () => {
		const workflow = await createWorkflow({}, owner);
		await patch(workflow.id, {
			customFields: {
				department: optionId(department, 'Finance'),
				region: [optionId(region, 'EU')],
			},
		}).expect(200);
		const before = await getWorkflow(workflow.id);

		const response = await patch(workflow.id, {
			customFields: { department: optionId(department, 'Sales'), region: [{ label: 'APAC' }] },
		}).expect(200);

		const { data } = response.body;
		expect(data.versionId).toBe(before.versionId);
		expect(data.checksum).toBe(before.checksum);
		expect(data.customFields.department.value.label).toBe('Sales');
		expect(data.customFields.region.value.map((o: { label: string }) => o.label)).toEqual(['APAC']);

		const cleared = await patch(workflow.id, {
			customFields: { department: null, region: [] },
		}).expect(200);
		expect(cleared.body.data.customFields).toEqual({});
	});

	test('a write that clears a required field fails, other partial writes do not', async () => {
		const workflow = await createWorkflow({}, owner);
		await patch(workflow.id, { customFields: { department: { label: 'Sales' } } }).expect(200);
		await patch(workflow.id, { customFields: { tier: optionId(tier, 'Gold') } }).expect(200);

		await patch(workflow.id, { customFields: { tier: null } }).expect(400);
		expect((await getWorkflow(workflow.id)).customFields.tier).toBeDefined();
	});

	test.each([
		['an unknown key', { nope: 'x' }],
		['an array for a single-select', { department: [{ label: 'Sales' }] }],
		['one value for a multi-select', { region: { label: 'EU' } }],
		['an unknown option id', { department: 'unknown-option' }],
		['an unknown user', { steward: '00000000-0000-4000-8000-000000000000' }],
		['a label for a user', { steward: { label: 'someone' } }],
	])('rejects %s with 400 and writes nothing', async (_, customFields) => {
		const workflow = await createWorkflow({}, owner);
		await patch(workflow.id, { customFields }).expect(400);
		expect((await getWorkflow(workflow.id)).customFields).toEqual({});
	});

	test('a duplicate that sends the loaded workflow back copies the values', async () => {
		const workflow = await createWorkflow({}, owner);
		await patch(workflow.id, {
			customFields: {
				department: { label: 'Finance' },
				region: [{ label: 'US' }],
				steward: member.id,
			},
		}).expect(200);
		const { name, nodes, connections, settings, customFields } = await getWorkflow(workflow.id);

		const copy = await testServer
			.authAgentFor(owner)
			.post('/workflows')
			.send({ name: `${name} copy`, nodes, connections, settings, customFields })
			.expect(200);

		expect(copy.body.data.customFields).toEqual(customFields);
	});

	test('a disabled user stays a valid value, but a write cannot set a disabled user', async () => {
		const leaver = await createMember();
		const workflow = await createWorkflow({}, owner);
		await patch(workflow.id, { customFields: { steward: leaver.id } }).expect(200);
		await Container.get(DataSource).getRepository(Person).update(leaver.id, { disabled: true });
		const { name, nodes, connections, settings, customFields } = await getWorkflow(workflow.id);

		await patch(workflow.id, { customFields }).expect(200);
		const copy = await testServer
			.authAgentFor(owner)
			.post('/workflows')
			.send({ name: `${name} copy`, nodes, connections, settings, customFields })
			.expect(200);
		expect(copy.body.data.customFields.steward.value.id).toBe(leaver.id);

		const other = await createWorkflow({}, owner);
		await patch(other.id, { customFields: { steward: leaver.id } }).expect(400);
	});

	test('concurrent single-value writes leave one row', async () => {
		const workflow = await createWorkflow({}, owner);
		const labels = ['Finance', 'Sales', 'Finance', 'Sales', 'Finance', 'Sales'];

		const responses = await Promise.all(
			labels.map(
				async (label) => await patch(workflow.id, { customFields: { department: { label } } }),
			),
		);

		expect(responses.map((r) => r.status)).toEqual(labels.map(() => 200));

		const rows = await Container.get(DataSource)
			.getRepository(WorkflowCustomFieldValue)
			.countBy({ workflowId: workflow.id, definitionId: Number(department.id) });
		expect(rows).toBe(1);
	});

	test('with the flag off, responses omit customFields and writes ignore them', async () => {
		const workflow = await createWorkflow({}, owner);
		delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;

		const response = await patch(workflow.id, {
			customFields: { department: { label: 'Finance' } },
		}).expect(200);
		expect(response.body.data).not.toHaveProperty('customFields');
		expect(await getWorkflow(workflow.id)).not.toHaveProperty('customFields');

		process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';
		expect((await getWorkflow(workflow.id)).customFields).toEqual({});
	});
});
