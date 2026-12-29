import type { CustomFieldDefinitionResponse } from '@n8n/api-types';
import { TelemetryProxy } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

// The module registers its routes only with the feature flag on. Set it before the server starts.
process.env.N8N_ENV_FEAT_CUSTOM_FIELDS = 'true';

const testServer = utils.setupTestServer({
	endpointGroups: ['custom-fields'],
	modules: ['custom-fields'],
	enabledFeatures: ['feat:sharing', 'feat:customRoles'],
});

const body = {
	key: 'department',
	label: 'Department',
	type: 'single-select',
	appliesTo: ['workflow'],
	options: ['Finance', 'Sales'],
};

let owner: User;
let admin: User;
let member: User;

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
});

afterEach(async () => {
	await testDb.truncate(['CustomFieldDefinition']);
	vi.restoreAllMocks();
});

afterAll(async () => {
	await testDb.truncate(['User']);
	delete process.env.N8N_ENV_FEAT_CUSTOM_FIELDS;
});

const createAsOwner = async (overrides: Record<string, unknown> = {}) => {
	const response = await testServer
		.authAgentFor(owner)
		.post('/custom-fields')
		.send({ ...body, ...overrides })
		.expect(200);
	return response.body.data as CustomFieldDefinitionResponse;
};

describe('POST /custom-fields', () => {
	test('an owner creates a definition with its options, and telemetry reports it', async () => {
		const track = vi.spyOn(Container.get(TelemetryProxy), 'track');

		const created = await createAsOwner();

		expect(created).toMatchObject({
			key: 'department',
			label: 'Department',
			type: 'single-select',
			required: false,
			appliesTo: ['workflow'],
		});
		expect(created.options.map((option) => option.label)).toEqual(['Finance', 'Sales']);
		// Compare by name: the module loads `@n8n/telemetry` from its build, so the entry is another object.
		expect(track).toHaveBeenCalledWith(
			expect.objectContaining({
				name: TELEMETRY_EVENT.CUSTOM_FIELDS.USER_CREATED_CUSTOM_FIELD.name,
			}),
			{
				user_id: owner.id,
				custom_field_id: created.id,
				custom_field_type: 'single-select',
				applies_to: ['workflow'],
				required: false,
				option_count: 2,
			},
		);
	});

	test('an admin creates a definition', async () => {
		await testServer.authAgentFor(admin).post('/custom-fields').send(body).expect(200);
	});

	test('a member gets 403', async () => {
		await testServer.authAgentFor(member).post('/custom-fields').send(body).expect(403);
	});

	test.each([
		['an invalid key', { key: 'Department' }],
		['option labels that differ only in case', { options: ['Sales', 'SALES'] }],
		['an option label that is too long in lowercase', { options: ['İ'.repeat(128)] }],
		['options for the user type', { type: 'user', options: ['Ada'] }],
		['a resource type two times', { appliesTo: ['workflow', 'workflow'] }],
	])('%s gets 400', async (_, change) => {
		await testServer
			.authAgentFor(owner)
			.post('/custom-fields')
			.send({ ...body, ...change })
			.expect(400);

		const response = await testServer.authAgentFor(owner).get('/custom-fields').expect(200);
		expect(response.body.data).toEqual([]);
	});

	test('a key in use gets 409', async () => {
		await createAsOwner();

		await testServer.authAgentFor(owner).post('/custom-fields').send(body).expect(409);
	});

	test('two creates with the same key at the same time give one 200 and one 409', async () => {
		const responses = await Promise.all([
			testServer.authAgentFor(owner).post('/custom-fields').send(body),
			testServer.authAgentFor(owner).post('/custom-fields').send(body),
		]);

		expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
	});
});

describe('GET /custom-fields', () => {
	test('a member gets 200 with the definitions', async () => {
		await createAsOwner();

		const response = await testServer.authAgentFor(member).get('/custom-fields').expect(200);

		expect(response.body.data).toHaveLength(1);
		expect(response.body.data[0].key).toBe('department');
	});

	test('a user with an existing custom field read grant can list definitions', async () => {
		const role = await createCustomRoleWithScopeSlugs(['customField:read'], {
			roleType: 'global',
		});
		const user = await createUser({ role });

		const response = await testServer.authAgentFor(user).get('/custom-fields').expect(200);

		expect(response.body.data).toEqual([]);
	});

	test('a request without a session gets 401', async () => {
		await testServer.authlessAgent.get('/custom-fields').expect(401);
	});
});

describe('PATCH /custom-fields/:id', () => {
	test('an owner changes the label and adds an option', async () => {
		const created = await createAsOwner();

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/custom-fields/${created.id}`)
			.send({ label: 'Team', options: [{ label: 'Legal' }] })
			.expect(200);

		expect(response.body.data.label).toBe('Team');
		expect(response.body.data.options.map((o: { label: string }) => o.label)).toEqual([
			'Finance',
			'Sales',
			'Legal',
		]);
	});

	test('a different key gets 400', async () => {
		const created = await createAsOwner();

		await testServer
			.authAgentFor(owner)
			.patch(`/custom-fields/${created.id}`)
			.send({ key: 'team' })
			.expect(400);
	});

	test('an unknown id gets 404', async () => {
		await testServer
			.authAgentFor(owner)
			.patch('/custom-fields/unknown')
			.send({ label: 'Team' })
			.expect(404);
	});

	test('a member gets 403', async () => {
		const created = await createAsOwner();

		await testServer
			.authAgentFor(member)
			.patch(`/custom-fields/${created.id}`)
			.send({ label: 'Team' })
			.expect(403);
	});
});

describe('DELETE /custom-fields/:id', () => {
	test('an owner deletes a definition', async () => {
		const created = await createAsOwner();

		await testServer.authAgentFor(owner).delete(`/custom-fields/${created.id}`).expect(200);

		const response = await testServer.authAgentFor(owner).get('/custom-fields').expect(200);
		expect(response.body.data).toEqual([]);
	});

	test('a member gets 403', async () => {
		const created = await createAsOwner();

		await testServer.authAgentFor(member).delete(`/custom-fields/${created.id}`).expect(403);
	});

	test('an unknown id gets 404', async () => {
		await testServer.authAgentFor(owner).delete('/custom-fields/unknown').expect(404);
	});
});

describe('DELETE /custom-fields/:id/options/:optionId', () => {
	test('an owner deletes an option', async () => {
		const created = await createAsOwner();
		const [finance, sales] = created.options;

		const response = await testServer
			.authAgentFor(owner)
			.delete(`/custom-fields/${created.id}/options/${finance.id}`)
			.expect(200);

		expect(response.body.data.options.map((o: { id: string }) => o.id)).toEqual([sales.id]);
	});

	test('an option of another definition gets 404', async () => {
		const created = await createAsOwner();
		const other = await createAsOwner({ key: 'team' });

		await testServer
			.authAgentFor(owner)
			.delete(`/custom-fields/${created.id}/options/${other.options[0].id}`)
			.expect(404);
	});

	test('a member gets 403', async () => {
		const created = await createAsOwner();

		await testServer
			.authAgentFor(member)
			.delete(`/custom-fields/${created.id}/options/${created.options[0].id}`)
			.expect(403);
	});
});
