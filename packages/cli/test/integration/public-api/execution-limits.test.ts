import { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLimitsService } from '@n8n/backend-module-execution-limits';
import { createTeamProject, getPersonalProject, testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import {
	createAdminWithApiKey,
	createMemberWithApiKey,
	createOwnerWithApiKey,
} from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['publicApi'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS],
});

const INSTANCE_PATH = '/execution-limits/instance';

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

const dataSource = () => Container.get(DataSource);

/** Inserts a policy, assigns it to the project, and returns the policy ID. */
const givePolicy = async (
	projectId: string,
	policy: {
		name: string | null;
		periodUnit: 'day' | 'week' | 'month';
		maxExecutions: number | null;
	},
) => {
	const id = randomUUID();
	await dataSource()
		.getRepository('ExecutionLimitPolicy')
		.insert({ id, ...policy });
	await dataSource()
		.getRepository('ExecutionLimitPolicyAssignment')
		.insert({ policyId: id, projectId });
	return id;
};

/** Inserts a named policy, assigns it to the personalProjects scope, and returns the policy ID. */
const givePersonalScopePolicy = async (policy: {
	name: string;
	periodUnit: 'day' | 'week' | 'month';
	maxExecutions: number | null;
}) => {
	const id = randomUUID();
	await dataSource()
		.getRepository('ExecutionLimitPolicy')
		.insert({ id, ...policy });
	await dataSource()
		.getRepository('ExecutionLimitPolicyScopeAssignment')
		.insert({ policyId: id, scope: 'personalProjects' });
	return id;
};

const projectIdsOf = (items: Array<{ projectId: string }>) =>
	items.map(({ projectId }) => projectId);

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
	await testDb.truncate(['Settings', 'ExecutionLimitAudit']);
	await instanceUsageTable().clear();
	// The instance limit is a policy. The delete of a policy also deletes its assignments.
	await Container.get(DataSource).getRepository('ExecutionLimitPolicy').delete({});
});

describe('Public API /api/v1/execution-limits/instance', () => {
	test('reads a month with no maximum when no limit was ever set', async () => {
		const response = await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
		});
	});

	test('allows an admin API key to create the instance limit with a write, read it, and round-trip GET to PUT', async () => {
		const write = await testServer.publicApiAgentFor(admin).put(INSTANCE_PATH).send({
			periodUnit: 'day',
			maxExecutions: 100_000,
		});

		expect(write.statusCode).toBe(200);
		expect(write.body).toEqual({
			periodUnit: 'day',
			maxExecutions: 100_000,
		});

		const read = await testServer.publicApiAgentFor(admin).get(INSTANCE_PATH);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual(write.body);

		const roundTrip = await testServer.publicApiAgentFor(admin).put(INSTANCE_PATH).send(read.body);
		expect(roundTrip.statusCode).toBe(200);
		expect(roundTrip.body).toEqual(read.body);
	});

	test('keeps the period when a write sets no maximum', async () => {
		await testServer
			.publicApiAgentFor(owner)
			.put(INSTANCE_PATH)
			.send({ periodUnit: 'week', maxExecutions: 100 });

		const write = await testServer
			.publicApiAgentFor(owner)
			.put(INSTANCE_PATH)
			.send({ periodUnit: 'week', maxExecutions: null });
		expect(write.statusCode).toBe(200);
		expect(write.body).toEqual({ periodUnit: 'week', maxExecutions: null });

		const read = await testServer.publicApiAgentFor(owner).get(INSTANCE_PATH);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual({ periodUnit: 'week', maxExecutions: null });
	});

	test.each([
		['missing periodUnit', { maxExecutions: 100 }],
		['missing maxExecutions', { periodUnit: 'month' }],
		[
			'defaultProjectMaxExecutions field',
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
		const response = await testServer.publicApiAgentFor(owner).put(INSTANCE_PATH).send(body);

		expect(response.statusCode).toBe(400);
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
				})
			).statusCode,
		).toBe(403);

		expect((await testServer.publicApiAgentFor(member).get(INSTANCE_PATH)).statusCode).toBe(403);
		expect(
			(
				await testServer.publicApiAgentFor(member).put(INSTANCE_PATH).send({
					periodUnit: 'month',
					maxExecutions: 100,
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
				})
			).statusCode,
		).toBe(503);
	});
});

describe('Public API /api/v1/execution-limits/.../usage', () => {
	test.each([
		'/execution-limits/instance/usage',
		'/execution-limits/projects/usage',
		'/execution-limits/projects/{projectId}/usage',
	])('returns 404 for the removed route %s', async (route) => {
		const project = await createTeamProject();

		const response = await testServer
			.publicApiAgentFor(owner)
			.get(route.replace('{projectId}', project.id));

		expect(response.statusCode).toBe(404);
	});
});

describe('Public API /api/v1/execution-limits/.../status', () => {
	const INSTANCE_STATUS_PATH = '/execution-limits/instance/status';
	const PROJECT_STATUS_LIST_PATH = '/execution-limits/projects/status';
	const projectStatusPath = (projectId: string) => `/execution-limits/projects/${projectId}/status`;
	const RESETS_AT = /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/;

	const countProject = async (projectId: string, startedCount: number, blockedCount = 0) =>
		await dataSource()
			.getRepository('ExecutionLimitUsage')
			.insert({
				projectId,
				day: new Date().toISOString().slice(0, 10),
				entityType: 'workflow',
				startedCount,
				blockedCount,
			});

	// A frozen clock keeps the inserted day and the queried period in the same period.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(async () => {
		vi.useRealTimers();
		await dataSource().getRepository('ExecutionLimitUsage').clear();
	});

	describe('GET /instance/status', () => {
		test('reads a month with no maximum when no limit was ever set', async () => {
			const response = await testServer.publicApiAgentFor(owner).get(INSTANCE_STATUS_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({
				periodUnit: 'month',
				maxExecutions: null,
				remaining: null,
				resetsAt: expect.stringMatching(RESETS_AT),
			});
		});

		test('reads the remaining executions against the instance limit', async () => {
			await Container.get(ExecutionLimitsService).updateInstanceLimits(
				{ periodUnit: 'month', maxExecutions: 100 },
				{ userId: owner.id, publicApi: 'other' },
			);
			await countToday(45, 5);

			const response = await testServer.publicApiAgentFor(admin).get(INSTANCE_STATUS_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({
				periodUnit: 'month',
				maxExecutions: 100,
				remaining: 60,
				resetsAt: expect.stringMatching(RESETS_AT),
			});
		});

		test('returns 0 remaining executions when the executions are above the maximum', async () => {
			await Container.get(ExecutionLimitsService).updateInstanceLimits(
				{ periodUnit: 'month', maxExecutions: 10 },
				{ userId: owner.id, publicApi: 'other' },
			);
			await countToday(15);

			const response = await testServer.publicApiAgentFor(owner).get(INSTANCE_STATUS_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body).toMatchObject({ maxExecutions: 10, remaining: 0 });
		});

		test('allows a key with the read scope and rejects a missing API key or RBAC scope with 403', async () => {
			const agentFor = (user: User) => testServer.publicApiAgentFor(user).get(INSTANCE_STATUS_PATH);

			expect((await agentFor(readOnlyOwner)).statusCode).toBe(200);
			expect((await agentFor(unscopedOwner)).statusCode).toBe(403);
			expect((await agentFor(member)).statusCode).toBe(403);
		});

		test('rejects with 401 without an API key, 403 without the license feature, and 503 without the module', async () => {
			expect(
				(await testServer.publicApiAgentWithoutApiKey().get(INSTANCE_STATUS_PATH)).statusCode,
			).toBe(401);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect((await testServer.publicApiAgentFor(owner).get(INSTANCE_STATUS_PATH)).statusCode).toBe(
				403,
			);
			testServer.license.enable(LICENSE_FEATURES.EXECUTION_LIMITS);

			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);
			expect((await testServer.publicApiAgentFor(owner).get(INSTANCE_STATUS_PATH)).statusCode).toBe(
				503,
			);
		});
	});

	describe('GET /projects/{projectId}/status', () => {
		test('reads the policy and the remaining executions of a project', async () => {
			const project = await createTeamProject();
			const policyId = await givePolicy(project.id, {
				name: 'Team',
				periodUnit: 'day',
				maxExecutions: 50,
			});
			await countProject(project.id, 12, 2);

			const response = await testServer.publicApiAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({
				projectId: project.id,
				policy: {
					id: policyId,
					name: 'Team',
					periodUnit: 'day',
					maxExecutions: 50,
					remaining: 40,
					resetsAt: expect.stringMatching(RESETS_AT),
				},
			});
		});

		test('returns the policy of the project route with the remaining executions for a project with its own limits', async () => {
			const project = await createTeamProject();
			await givePolicy(project.id, { name: null, periodUnit: 'day', maxExecutions: 5 });
			const agent = testServer.publicApiAgentFor(owner);

			const limit = await agent.get(`/execution-limits/projects/${project.id}`);
			const response = await agent.get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({
				projectId: project.id,
				policy: {
					...limit.body.policy,
					remaining: 5,
					resetsAt: expect.stringMatching(RESETS_AT),
				},
			});
			expect(response.body.policy).toMatchObject({ id: null, name: null });
		});

		test('returns 0 remaining executions when the executions are above the maximum', async () => {
			const project = await createTeamProject();
			await givePolicy(project.id, { name: 'Team', periodUnit: 'day', maxExecutions: 10 });
			await countProject(project.id, 15);

			const response = await testServer.publicApiAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.policy).toMatchObject({ maxExecutions: 10, remaining: 0 });
		});

		test('returns null remaining executions for a policy with no maximum', async () => {
			const project = await createTeamProject();
			await givePolicy(project.id, { name: 'Unlimited', periodUnit: 'month', maxExecutions: null });
			await countProject(project.id, 15);

			const response = await testServer.publicApiAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.policy).toMatchObject({ maxExecutions: null, remaining: null });
		});

		test('returns 200 with a null policy for a project with no policy', async () => {
			const project = await createTeamProject();

			const response = await testServer.publicApiAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({ projectId: project.id, policy: null });
		});

		test('returns 404 for an unknown project', async () => {
			const response = await testServer.publicApiAgentFor(owner).get(projectStatusPath('unknown'));

			expect(response.statusCode).toBe(404);
		});

		test('returns a null policy for a personal project when the personalProjects scope has no policy', async () => {
			const personal = await getPersonalProject(owner);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(projectStatusPath(personal.id));

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({ projectId: personal.id, policy: null });
		});

		test('reads the status of a personal project against the personalProjects policy', async () => {
			const personal = await getPersonalProject(owner);
			const policyId = await givePersonalScopePolicy({
				name: 'Personal',
				periodUnit: 'week',
				maxExecutions: 50,
			});
			await countProject(personal.id, 12);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(projectStatusPath(personal.id));

			expect(response.statusCode).toBe(200);
			expect(response.body).toMatchObject({
				projectId: personal.id,
				policy: { id: policyId, name: 'Personal', maxExecutions: 50, remaining: 38 },
			});
		});

		test('allows a key with the read scope and rejects a missing API key or RBAC scope with 403', async () => {
			const path = projectStatusPath((await createTeamProject()).id);

			expect((await testServer.publicApiAgentFor(readOnlyOwner).get(path)).statusCode).toBe(200);
			expect((await testServer.publicApiAgentFor(unscopedOwner).get(path)).statusCode).toBe(403);
			expect((await testServer.publicApiAgentFor(member).get(path)).statusCode).toBe(403);
		});

		test('rejects with 401 without an API key, 403 without the license feature, and 503 without the module', async () => {
			const path = projectStatusPath((await createTeamProject()).id);

			expect((await testServer.publicApiAgentWithoutApiKey().get(path)).statusCode).toBe(401);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect((await testServer.publicApiAgentFor(owner).get(path)).statusCode).toBe(403);
			testServer.license.enable(LICENSE_FEATURES.EXECUTION_LIMITS);

			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);
			expect((await testServer.publicApiAgentFor(owner).get(path)).statusCode).toBe(503);
		});
	});

	describe('GET /projects/status', () => {
		test('lists only projects with a policy, including an unlimited policy, sorted by project ID', async () => {
			const [limited, unlimited] = [await createTeamProject(), await createTeamProject()];
			await createTeamProject();
			await givePolicy(limited.id, { name: null, periodUnit: 'week', maxExecutions: 50 });
			await givePolicy(unlimited.id, {
				name: 'Unlimited',
				periodUnit: 'month',
				maxExecutions: null,
			});
			await countProject(limited.id, 20);

			const response = await testServer.publicApiAgentFor(owner).get(PROJECT_STATUS_LIST_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body.nextCursor).toBeNull();
			const items: { projectId: string; policy: object }[] = response.body.data;
			expect(projectIdsOf(items)).toEqual([limited.id, unlimited.id].sort());
			expect(items.find(({ projectId }) => projectId === unlimited.id)?.policy).toMatchObject({
				name: 'Unlimited',
				periodUnit: 'month',
				maxExecutions: null,
				remaining: null,
			});
			expect(items.find(({ projectId }) => projectId === limited.id)?.policy).toMatchObject({
				id: null,
				name: null,
				periodUnit: 'week',
				maxExecutions: 50,
				remaining: 30,
			});
		});

		test('does not list a personal project, even when the personalProjects scope has a policy', async () => {
			const personal = await getPersonalProject(owner);
			await givePersonalScopePolicy({ name: 'Personal', periodUnit: 'month', maxExecutions: 10 });

			const response = await testServer.publicApiAgentFor(owner).get(PROJECT_STATUS_LIST_PATH);

			expect(response.statusCode).toBe(200);
			expect(projectIdsOf(response.body.data)).not.toContain(personal.id);
			expect(response.body.data).toEqual([]);
		});

		test('pages with a cursor and returns a null cursor on the last page', async () => {
			const projects = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			for (const project of projects) {
				await givePolicy(project.id, { name: null, periodUnit: 'month', maxExecutions: 10 });
			}
			const sortedIds = projects.map(({ id }) => id).sort();
			const agent = testServer.publicApiAgentFor(owner);

			const first = await agent.get(PROJECT_STATUS_LIST_PATH).query({ limit: 2 });
			const second = await agent
				.get(PROJECT_STATUS_LIST_PATH)
				.query({ cursor: first.body.nextCursor });

			expect(first.statusCode).toBe(200);
			expect(projectIdsOf(first.body.data)).toEqual(sortedIds.slice(0, 2));
			expect(first.body.nextCursor).toEqual(expect.any(String));
			expect(second.statusCode).toBe(200);
			expect(projectIdsOf(second.body.data)).toEqual(sortedIds.slice(2));
			expect(second.body.nextCursor).toBeNull();
		});

		test('returns an empty list when no project has a policy', async () => {
			const response = await testServer.publicApiAgentFor(owner).get(PROJECT_STATUS_LIST_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({ data: [], nextCursor: null });
		});

		test('rejects an invalid cursor with 400', async () => {
			const response = await testServer
				.publicApiAgentFor(owner)
				.get(PROJECT_STATUS_LIST_PATH)
				.query({ cursor: 'not-a-cursor' });

			expect(response.statusCode).toBe(400);
		});

		test('allows a key with the read scope and rejects a missing API key or RBAC scope with 403', async () => {
			const agentFor = (user: User) =>
				testServer.publicApiAgentFor(user).get(PROJECT_STATUS_LIST_PATH);

			expect((await agentFor(readOnlyOwner)).statusCode).toBe(200);
			expect((await agentFor(unscopedOwner)).statusCode).toBe(403);
			expect((await agentFor(member)).statusCode).toBe(403);
		});

		test('rejects with 401 without an API key, 403 without the license feature, and 503 without the module', async () => {
			expect(
				(await testServer.publicApiAgentWithoutApiKey().get(PROJECT_STATUS_LIST_PATH)).statusCode,
			).toBe(401);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect(
				(await testServer.publicApiAgentFor(owner).get(PROJECT_STATUS_LIST_PATH)).statusCode,
			).toBe(403);
			testServer.license.enable(LICENSE_FEATURES.EXECUTION_LIMITS);

			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);
			expect(
				(await testServer.publicApiAgentFor(owner).get(PROJECT_STATUS_LIST_PATH)).statusCode,
			).toBe(503);
		});
	});
});
