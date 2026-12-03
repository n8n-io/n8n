import { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLimitsService } from '@n8n/backend-module-execution-limits';
import { testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import {
	createAdminWithApiKey,
	createMemberWithApiKey,
	createOwnerWithApiKey,
} from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const testServer = utils.setupTestServer({
	endpointGroups: [publicApiEndpoints],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS, LICENSE_FEATURES.PROJECT_ROLE_ADMIN],
	quotas: { 'quota:maxTeamProjects': -1 },
});

const INSTANCE_PATH = '/execution-limits/instance';
const USAGE_PATH = '/execution-limits/instance/usage';

const instanceUsageTable = () =>
	Container.get(DataSource).getRepository<{
		day: string;
		entityType: string;
		startedCount: number;
		blockedCount: number;
	}>('ExecutionLimitInstanceUsage');

/** Counts runs on the current UTC day, which is in the current period of each period unit. */
const countToday = async (startedCount: number, blockedCount = 0) => {
	await instanceUsageTable().insert({
		day: new Date().toISOString().slice(0, 10),
		entityType: 'workflow',
		startedCount,
		blockedCount,
	});
};

let owner: User;
let admin: User;
let member: User;
let unscopedOwner: User;
let readOnlyOwner: User;

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	admin = await createAdminWithApiKey();
	member = await createMemberWithApiKey({
		scopes: ['executionLimit:read', 'executionLimit:update'],
	});
	unscopedOwner = await createOwnerWithApiKey({ scopes: ['tag:list'] });
	readOnlyOwner = await createOwnerWithApiKey({ scopes: ['executionLimit:read'] });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await testDb.truncate(['Settings', 'ExecutionLimitAudit', 'ProjectExecutionLimit']);
	await instanceUsageTable().clear();
});

describe('Public API /api/v1/execution-limits/instance', () => {
	test('reads default settings on a fresh instance', async () => {
		const response = await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
			defaultProjectMaxExecutions: null,
		});
	});

	test('allows an admin API key to read, write, and round-trip GET to PUT', async () => {
		const write = await testServer.publicApiAgentFor(admin).put(INSTANCE_PATH).send({
			periodUnit: 'day',
			maxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});

		expect(write.statusCode).toBe(200);
		expect(write.body).toEqual({
			periodUnit: 'day',
			maxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});

		const read = await testServer.publicApiAgentFor(admin).get(INSTANCE_PATH);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual(write.body);

		const roundTrip = await testServer.publicApiAgentFor(admin).put(INSTANCE_PATH).send(read.body);
		expect(roundTrip.statusCode).toBe(200);
		expect(roundTrip.body).toEqual(read.body);
	});

	test.each([
		['missing periodUnit', { maxExecutions: 100, defaultProjectMaxExecutions: null }],
		['missing maxExecutions', { periodUnit: 'month', defaultProjectMaxExecutions: null }],
		['missing defaultProjectMaxExecutions', { periodUnit: 'month', maxExecutions: 100 }],
		[
			'extra unknown field',
			{
				periodUnit: 'month',
				maxExecutions: 100,
				defaultProjectMaxExecutions: null,
				unknownField: true,
			},
		],
	])('rejects %s with 400', async (_, body) => {
		const response = await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send(body);

		expect(response.statusCode).toBe(400);
	});

	test('rejects defaultProjectMaxExecutions above maxExecutions with 400 and changes nothing', async () => {
		const response = await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send({
			periodUnit: 'month',
			maxExecutions: 100,
			defaultProjectMaxExecutions: 101,
		});

		expect(response.statusCode).toBe(400);

		const current = await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH);
		expect(current.body).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
			defaultProjectMaxExecutions: null,
		});
	});

	test('rejects unauthenticated requests with 401', async () => {
		expect((await testServer.publicApiAgentWithoutApiKey().get(INSTANCE_PATH)).statusCode).toBe(
			401,
		);
		expect(
			(
				await testServer.publicApiAgentWithoutApiKey().put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: null,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(401);
	});

	test('rejects callers missing the required API key or RBAC scope with 403', async () => {
		expect((await testServer.publicApiAgentFor(unscopedOwner).get(INSTANCE_PATH)).statusCode).toBe(
			403,
		);
		expect(
			(
				await testServer.publicApiAgentFor(unscopedOwner).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(403);

		expect((await testServer.publicApiAgentFor(member).get(INSTANCE_PATH)).statusCode).toBe(403);
		expect(
			(
				await testServer.publicApiAgentFor(member).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(403);

		// A key with only executionLimit:read can GET but not PUT.
		expect((await testServer.publicApiAgentFor(readOnlyOwner).get(INSTANCE_PATH)).statusCode).toBe(
			200,
		);
		expect(
			(
				await testServer.publicApiAgentFor(readOnlyOwner).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(403);
	});

	test('rejects requests with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH)).statusCode).toBe(403);
		expect(
			(
				await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(403);
	});

	test('returns 503 when the execution-limits module is not enabled', async () => {
		vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);

		expect((await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH)).statusCode).toBe(503);
		expect(
			(
				await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
					defaultProjectMaxExecutions: null,
				})
			).statusCode,
		).toBe(503);
	});

	test('applies defaultProjectMaxExecutions set via PUT to a newly created team project', async () => {
		const updateResponse = await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send({
			periodUnit: 'month',
			maxExecutions: 10_000,
			defaultProjectMaxExecutions: 500,
		});
		expect(updateResponse.statusCode).toBe(200);

		const createProjectResponse = await testServer
			.publicApiAgentFor(owner)
			.post('/projects')
			.send({ name: 'Public API Team Project' });
		expect(createProjectResponse.statusCode).toBe(201);

		const projectId = createProjectResponse.body.id as string;
		const limits = await Container.get(ExecutionLimitsService).getProjectLimits([projectId]);
		expect(limits).toEqual([{ projectId, maxExecutions: 500 }]);
	});
});

describe('Public API /api/v1/execution-limits/instance/usage', () => {
	// A frozen clock keeps the inserted day and the queried period in the same period.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('reads the usage when the instance has no limit', async () => {
		await countToday(7);

		const response = await testServer.publicApiAgentFor(owner).get(USAGE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			periodUnit: 'month',
			periodStart: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
			resetsAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/),
			maxExecutions: null,
			workflowExecutions: 7,
			remaining: null,
		});
	});

	test('reads the usage against the instance limit', async () => {
		await Container.get(ExecutionLimitsService).updateSettings(
			{ instanceMaxExecutions: 100 },
			owner.id,
		);
		await countToday(45, 5);

		const response = await testServer.publicApiAgentFor(admin).get(USAGE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body).toMatchObject({
			maxExecutions: 100,
			workflowExecutions: 40,
			remaining: 60,
		});
	});

	test('uses the period unit of the instance settings', async () => {
		await Container.get(ExecutionLimitsService).updateSettings({ periodUnit: 'day' }, owner.id);
		const today = new Date().toISOString().slice(0, 10);

		const response = await testServer.publicApiAgentFor(owner).get(USAGE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body).toMatchObject({ periodUnit: 'day', periodStart: today });
	});

	test('rejects unauthenticated requests with 401', async () => {
		expect((await testServer.publicApiAgentWithoutApiKey().get(USAGE_PATH)).statusCode).toBe(401);
	});

	test('allows callers with the read scope and rejects a missing API key or RBAC scope with 403', async () => {
		// The key does not have the scope.
		expect((await testServer.publicApiAgentFor(unscopedOwner).get(USAGE_PATH)).statusCode).toBe(
			403,
		);
		// The key has the scope, but the global role of the user does not.
		expect((await testServer.publicApiAgentFor(member).get(USAGE_PATH)).statusCode).toBe(403);

		expect((await testServer.publicApiAgentFor(readOnlyOwner).get(USAGE_PATH)).statusCode).toBe(
			200,
		);
	});

	test('rejects requests with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await testServer.publicApiAgentFor(owner).get(USAGE_PATH)).statusCode).toBe(403);
	});

	test('returns 503 when the execution-limits module is not enabled', async () => {
		vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);

		expect((await testServer.publicApiAgentFor(owner).get(USAGE_PATH)).statusCode).toBe(503);
	});
});
