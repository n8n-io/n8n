import { testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';

import { cleanupRolesAndScopes, createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['execution-limits'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS, LICENSE_FEATURES.PROJECT_ROLE_ADMIN],
});

const INSTANCE_PATH = '/execution-limits/instance';

let owner: User;
let admin: User;
let member: User;
let readOnlyUser: User;

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
	const readOnlyRole = await createCustomRoleWithScopeSlugs(['executionLimit:read'], {
		roleType: 'global',
	});
	readOnlyUser = await createUser({ role: readOnlyRole });
});

afterEach(async () => {
	await testDb.truncate(['Settings', 'ExecutionLimitAudit']);
});

afterAll(async () => {
	await testDb.truncate(['User']);
	await cleanupRolesAndScopes();
});

describe('Internal API /rest/execution-limits/instance', () => {
	test('reads default settings on a fresh instance', async () => {
		const response = await testServer.authAgentFor(owner).get(INSTANCE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
		});
	});

	test('allows an admin to read and write', async () => {
		const write = await testServer.authAgentFor(admin).put(INSTANCE_PATH).send({
			periodUnit: 'week',
			maxExecutions: 100_000,
		});

		expect(write.statusCode).toBe(200);
		expect(write.body.data).toEqual({
			periodUnit: 'week',
			maxExecutions: 100_000,
		});

		const read = await testServer.authAgentFor(admin).get(INSTANCE_PATH);
		expect(read.statusCode).toBe(200);
		expect(read.body.data).toEqual(write.body.data);

		// A GET body round-trips as a valid PUT body.
		const roundTrip = await testServer.authAgentFor(admin).put(INSTANCE_PATH).send(read.body.data);
		expect(roundTrip.statusCode).toBe(200);
		expect(roundTrip.body.data).toEqual(read.body.data);
	});

	test.each([
		['missing periodUnit', { maxExecutions: 100 }],
		['missing maxExecutions', { periodUnit: 'month' }],
		[
			'removed defaultProjectMaxExecutions field',
			{ periodUnit: 'month', maxExecutions: 100, defaultProjectMaxExecutions: null },
		],
		[
			'extra unknown field',
			{
				periodUnit: 'month',
				maxExecutions: 100,
				unknownField: true,
			},
		],
	])('rejects %s with 400', async (_, body) => {
		const response = await testServer.authAgentFor(owner).put(INSTANCE_PATH).send(body);

		expect(response.statusCode).toBe(400);
	});

	test('rejects unauthenticated requests with 401', async () => {
		expect((await testServer.authlessAgent.get(INSTANCE_PATH)).statusCode).toBe(401);
		expect(
			(
				await testServer.authlessAgent.put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: null,
				})
			).statusCode,
		).toBe(401);
	});

	test('rejects callers missing the required scope with 403', async () => {
		expect((await testServer.authAgentFor(member).get(INSTANCE_PATH)).statusCode).toBe(403);
		expect(
			(
				await testServer.authAgentFor(member).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
				})
			).statusCode,
		).toBe(403);

		// A caller with only executionLimit:read can GET but not PUT.
		expect((await testServer.authAgentFor(readOnlyUser).get(INSTANCE_PATH)).statusCode).toBe(200);
		expect(
			(
				await testServer.authAgentFor(readOnlyUser).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
				})
			).statusCode,
		).toBe(403);
	});

	test('rejects requests with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await testServer.authAgentFor(owner).get(INSTANCE_PATH)).statusCode).toBe(403);
		expect(
			(
				await testServer.authAgentFor(owner).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
				})
			).statusCode,
		).toBe(403);
	});
});
