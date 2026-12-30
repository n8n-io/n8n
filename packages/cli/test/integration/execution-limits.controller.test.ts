import {
	ExecutionLimitAssignmentService,
	ExecutionLimitPolicyService,
	ExecutionLimitsService,
	ExecutionLimitsSnapshot,
} from '@n8n/backend-module-execution-limits';
import { PubSubEventBus } from '@n8n/backend-services';
import { createTeamProject, getPersonalProject, testDb } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { Telemetry } from '@/telemetry';
import { cleanupRolesAndScopes, createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['execution-limits'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS],
});

const INSTANCE_PATH = '/execution-limits/instance';
const INSTANCE_STATUS_PATH = '/execution-limits/instance/status';
const POLICIES_PATH = '/execution-limits/policies';
const RESETS_AT = /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/;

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
let readOnlyUser: User;

beforeAll(async () => {
	owner = await createOwner();
	admin = await createAdmin();
	member = await createMember();
	const readOnlyRole = await createCustomRoleWithScopeSlugs(['executionLimit:read'], {
		roleType: 'global',
	});
	readOnlyUser = await createUser({ role: readOnlyRole });

	const { diagnostics } = Container.get(GlobalConfig);
	const wasEnabled = diagnostics.enabled;
	diagnostics.enabled = true;
	await Container.get(TelemetryEventRelay).init();
	diagnostics.enabled = wasEnabled;
});

beforeEach(() => {
	vi.mocked(Container.get(Telemetry).track).mockClear();
});

afterEach(async () => {
	await testDb.truncate(['Settings', 'ExecutionLimitAudit']);
	await instanceUsageTable().clear();
	// The instance limit is a policy. The delete of a policy also deletes its assignments.
	await Container.get(DataSource).getRepository('ExecutionLimitPolicy').delete({});
});

afterAll(async () => {
	await testDb.truncate(['User']);
	await cleanupRolesAndScopes();
});

test('a main reloads its instance limit when it receives reload-execution-limits', async () => {
	Container.get(PubSubRegistry).init();
	const snapshot = Container.get(ExecutionLimitsSnapshot);
	await testServer
		.authAgentFor(owner)
		.put(INSTANCE_PATH)
		.send({ periodUnit: 'week', maxExecutions: 10 })
		.expect(200);
	// Only the command can refresh the snapshot while the periodic reload is off.
	snapshot.stop();
	onTestFinished(async () => await snapshot.start());

	// A write on another main changes the database but not this process's snapshot.
	await Container.get(DataSource)
		.getRepository('ExecutionLimitPolicy')
		.update({ maxExecutions: 10 }, { maxExecutions: 20 });
	expect(snapshot.read(null, null)?.instance?.maxExecutions).toBe(10);

	Container.get(PubSubEventBus).emit('reload-execution-limits');

	await vi.waitFor(() => expect(snapshot.read(null, null)?.instance?.maxExecutions).toBe(20));
});

describe('Internal API /rest/execution-limits/instance', () => {
	test('reads a month with no maximum when no limit was ever set', async () => {
		const response = await testServer.authAgentFor(owner).get(INSTANCE_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
		});
	});

	test('allows an admin to create the instance limit with a write and read it back', async () => {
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

	test('keeps the period when a write sets no maximum', async () => {
		await testServer
			.authAgentFor(owner)
			.put(INSTANCE_PATH)
			.send({ periodUnit: 'week', maxExecutions: 100 });

		const write = await testServer
			.authAgentFor(owner)
			.put(INSTANCE_PATH)
			.send({ periodUnit: 'week', maxExecutions: null });
		expect(write.statusCode).toBe(200);
		expect(write.body.data).toEqual({ periodUnit: 'week', maxExecutions: null });

		const read = await testServer.authAgentFor(owner).get(INSTANCE_PATH);
		expect(read.statusCode).toBe(200);
		expect(read.body.data).toEqual({ periodUnit: 'week', maxExecutions: null });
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

describe('Internal API /rest/execution-limits/.../usage', () => {
	test.each([
		'/execution-limits/instance/usage',
		'/execution-limits/projects/usage',
		'/execution-limits/projects/{projectId}/usage',
	])('returns 404 for the removed route %s', async (route) => {
		const project = await createTeamProject();

		const response = await testServer
			.authAgentFor(owner)
			.get(route.replace('{projectId}', project.id));

		expect(response.statusCode).toBe(404);
	});
});

describe('Internal API /rest/execution-limits/instance/status', () => {
	// A frozen clock keeps the inserted day and the queried period in the same period.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('reads the status when the instance has no limit', async () => {
		await countToday(7);

		const response = await testServer.authAgentFor(owner).get(INSTANCE_STATUS_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			periodUnit: 'month',
			maxExecutions: null,
			remaining: null,
			resetsAt: expect.stringMatching(RESETS_AT),
		});
	});

	test('reads the status against the instance limit', async () => {
		await Container.get(ExecutionLimitsService).updateInstanceLimits(
			{ periodUnit: 'month', maxExecutions: 100 },
			{ userId: owner.id, publicApi: false },
		);
		await countToday(45, 5);

		const response = await testServer.authAgentFor(admin).get(INSTANCE_STATUS_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			periodUnit: 'month',
			maxExecutions: 100,
			remaining: 60,
			resetsAt: expect.stringMatching(RESETS_AT),
		});
	});

	test('uses the period of the instance policy', async () => {
		await Container.get(ExecutionLimitsService).updateInstanceLimits(
			{ periodUnit: 'day', maxExecutions: null },
			{ userId: owner.id, publicApi: false },
		);
		const now = new Date();
		const nextMidnight = new Date(
			Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
		);

		const response = await testServer.authAgentFor(owner).get(INSTANCE_STATUS_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({
			periodUnit: 'day',
			resetsAt: nextMidnight.toISOString(),
		});
	});

	test('rejects unauthenticated requests with 401', async () => {
		expect((await testServer.authlessAgent.get(INSTANCE_STATUS_PATH)).statusCode).toBe(401);
	});

	test('allows callers with the read scope and rejects others with 403', async () => {
		expect((await testServer.authAgentFor(member).get(INSTANCE_STATUS_PATH)).statusCode).toBe(403);

		expect((await testServer.authAgentFor(readOnlyUser).get(INSTANCE_STATUS_PATH)).statusCode).toBe(
			200,
		);
	});

	test('rejects requests with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await testServer.authAgentFor(owner).get(INSTANCE_STATUS_PATH)).statusCode).toBe(403);
	});
});

describe('Internal API /rest/execution-limits/scopes/:scope', () => {
	const path = '/execution-limits/scopes/newProjects';

	test('returns no policy to a caller with only the read scope', async () => {
		const response = await testServer.authAgentFor(readOnlyUser).get(path);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({ policy: null });
	});

	test.each(['newProjects', 'personalProjects'])(
		'assigns and removes a named policy for %s',
		async (scope) => {
			const agent = testServer.authAgentFor(owner);
			const scopePath = `/execution-limits/scopes/${scope}`;
			const limits = {
				name: 'Standard',
				description: 'Monthly project limit',
				periodUnit: 'month',
				maxExecutions: 1000,
			} as const;
			const { id } = await Container.get(ExecutionLimitPolicyService).createPolicy(limits, {
				userId: owner.id,
				publicApi: false,
			});

			const assigned = await agent.put(scopePath).send({ policyId: id });

			expect(assigned.statusCode).toBe(200);
			expect(assigned.body.data).toEqual({ policy: { id, ...limits } });
			const read = await agent.get(scopePath);
			expect(read.statusCode).toBe(200);
			expect(read.body.data).toEqual(assigned.body.data);
			const track = vi.mocked(Container.get(Telemetry).track);
			const event =
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS;
			const assignment = { user_id: owner.id, target: scope, policy_id: id, public_api: false };
			expect(track).toHaveBeenCalledWith(
				event,
				expect.objectContaining({ ...assignment, action: 'assigned' }),
			);

			track.mockClear();
			const removed = await agent.delete(scopePath);
			expect(removed.statusCode).toBe(204);
			expect(track).toHaveBeenCalledWith(
				event,
				expect.objectContaining({ ...assignment, action: 'unassigned' }),
			);
			expect((await agent.get(scopePath)).body.data).toEqual({ policy: null });

			track.mockClear();
			expect((await agent.delete(scopePath)).statusCode).toBe(204);
			expect(track).not.toHaveBeenCalledWith(event, expect.anything());
		},
	);

	test.each(['instance', 'unknown'])('rejects the %s scope with 400', async (scope) => {
		const agent = testServer.authAgentFor(owner);
		const scopePath = `/execution-limits/scopes/${scope}`;
		const responses = [
			await agent.get(scopePath),
			await agent.put(scopePath).send({ policyId: randomUUID() }),
			await agent.delete(scopePath),
		];

		for (const response of responses) {
			expect(response.statusCode).toBe(400);
			expect(response.body.message).toBe(
				'request/params/scope Invalid option: expected one of "newProjects"|"personalProjects"',
			);
		}
	});

	test.each(['get', 'put', 'delete'] as const)(
		'rejects %s without authentication, the required scope or the license',
		async (method) => {
			const call = async (user?: User) => {
				const agent = user ? testServer.authAgentFor(user) : testServer.authlessAgent;
				const request = agent[method](path);
				return method === 'put' ? await request.send({ policyId: randomUUID() }) : await request;
			};

			expect((await call()).statusCode).toBe(401);
			expect((await call(member)).statusCode).toBe(403);
			if (method !== 'get') expect((await call(readOnlyUser)).statusCode).toBe(403);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect((await call(owner)).statusCode).toBe(403);
		},
	);

	test('rejects an unknown policy ID on PUT with 404', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.put(path)
			.send({ policyId: randomUUID() });

		expect(response.statusCode).toBe(404);
	});

	test('rejects a null policy ID on PUT', async () => {
		const response = await testServer.authAgentFor(owner).put(path).send({ policyId: null });

		expect(response.statusCode).toBe(400);
	});
});

describe('Internal API /rest/execution-limits/projects/.../status', () => {
	const PROJECT_LIST_PATH = '/execution-limits/projects/status';
	const projectStatusPath = (projectId: string) => `/execution-limits/projects/${projectId}/status`;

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

	const countProjectToday = async (projectId: string, startedCount: number) => {
		await dataSource()
			.getRepository('ExecutionLimitUsage')
			.insert({
				projectId,
				day: new Date().toISOString().slice(0, 10),
				entityType: 'workflow',
				startedCount,
				blockedCount: 0,
			});
	};

	// A frozen clock keeps the inserted day and the queried period in the same period.
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(async () => {
		vi.useRealTimers();
		await dataSource().getRepository('ExecutionLimitUsage').clear();
	});

	describe('GET /projects/:projectId/status', () => {
		test('reads the status of a project against its named policy', async () => {
			const project = await createTeamProject();
			const policyId = await givePolicy(project.id, {
				name: 'Team',
				periodUnit: 'week',
				maxExecutions: 50,
			});
			await countProjectToday(project.id, 12);

			const response = await testServer.authAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual({
				projectId: project.id,
				policy: {
					id: policyId,
					name: 'Team',
					periodUnit: 'week',
					maxExecutions: 50,
					remaining: 38,
					resetsAt: expect.stringMatching(RESETS_AT),
				},
			});
		});

		test('returns a null policy ID and name for a project with its own limits', async () => {
			const project = await createTeamProject();
			await givePolicy(project.id, {
				name: null,
				periodUnit: 'day',
				maxExecutions: 5,
			});

			const response = await testServer.authAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual({
				projectId: project.id,
				policy: {
					id: null,
					name: null,
					periodUnit: 'day',
					maxExecutions: 5,
					remaining: 5,
					resetsAt: expect.stringMatching(RESETS_AT),
				},
			});
		});

		test('returns 200 with a null policy for a project with no policy', async () => {
			const project = await createTeamProject();

			const response = await testServer.authAgentFor(owner).get(projectStatusPath(project.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual({ projectId: project.id, policy: null });
		});

		test('returns 404 to an owner for an unknown project', async () => {
			const unknown = await testServer.authAgentFor(owner).get(projectStatusPath('unknown'));

			expect(unknown.statusCode).toBe(404);
		});

		test('returns 200 with a null policy for a personal project when the personalProjects scope has no policy', async () => {
			const personal = await getPersonalProject(member);
			await countProjectToday(personal.id, 4);

			const response = await testServer.authAgentFor(owner).get(projectStatusPath(personal.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual({ projectId: personal.id, policy: null });
		});

		test('returns 200 with the status of a personal project against the personalProjects policy', async () => {
			const personal = await getPersonalProject(member);
			const policyId = randomUUID();
			await dataSource()
				.getRepository('ExecutionLimitPolicy')
				.insert({ id: policyId, name: 'Personal', periodUnit: 'week', maxExecutions: 50 });
			await dataSource()
				.getRepository('ExecutionLimitPolicyScopeAssignment')
				.insert({ policyId, scope: 'personalProjects' });
			await countProjectToday(personal.id, 12);

			const response = await testServer.authAgentFor(owner).get(projectStatusPath(personal.id));

			expect(response.statusCode).toBe(200);
			expect(response.body.data).toEqual({
				projectId: personal.id,
				policy: {
					id: policyId,
					name: 'Personal',
					periodUnit: 'week',
					maxExecutions: 50,
					remaining: 38,
					resetsAt: expect.stringMatching(RESETS_AT),
				},
			});
		});

		test('allows a project admin to read their project and rejects them for another project with 403', async () => {
			const projectAdmin = await createMember();
			const own = await createTeamProject(undefined, projectAdmin);
			const other = await createTeamProject();

			const ownResponse = await testServer
				.authAgentFor(projectAdmin)
				.get(projectStatusPath(own.id));
			const otherResponse = await testServer
				.authAgentFor(projectAdmin)
				.get(projectStatusPath(other.id));

			expect(ownResponse.statusCode).toBe(200);
			expect(otherResponse.statusCode).toBe(403);
		});

		test('rejects a member and a caller with only the global executionLimit:read scope with 403', async () => {
			const project = await createTeamProject();

			const memberResponse = await testServer
				.authAgentFor(member)
				.get(projectStatusPath(project.id));
			const readOnlyResponse = await testServer
				.authAgentFor(readOnlyUser)
				.get(projectStatusPath(project.id));

			expect(memberResponse.statusCode).toBe(403);
			expect(readOnlyResponse.statusCode).toBe(403);
		});

		test('rejects unauthenticated requests with 401, and requests with 403 when the license feature is disabled', async () => {
			const project = await createTeamProject();

			expect((await testServer.authlessAgent.get(projectStatusPath(project.id))).statusCode).toBe(
				401,
			);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect(
				(await testServer.authAgentFor(owner).get(projectStatusPath(project.id))).statusCode,
			).toBe(403);
		});
	});

	describe('GET /projects/status', () => {
		test('lists only projects with a policy, sorted by project ID, with different periods, an unlimited policy, and own limits', async () => {
			const [weekly, unlimited, own] = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			await createTeamProject();
			const weeklyPolicy = await givePolicy(weekly.id, {
				name: 'Weekly',
				periodUnit: 'week',
				maxExecutions: 50,
			});
			const unlimitedPolicy = await givePolicy(unlimited.id, {
				name: 'Unlimited',
				periodUnit: 'month',
				maxExecutions: null,
			});
			await givePolicy(own.id, { name: null, periodUnit: 'day', maxExecutions: 5 });
			await countProjectToday(weekly.id, 7);

			const response = await testServer.authAgentFor(owner).get(PROJECT_LIST_PATH);

			expect(response.statusCode).toBe(200);
			expect(response.body.data.count).toBe(3);
			const items: Array<{ projectId: string }> = response.body.data.data;
			expect(items.map(({ projectId }) => projectId)).toEqual(
				[weekly.id, unlimited.id, own.id].sort(),
			);
			const byId = new Map(items.map((item) => [item.projectId, item]));
			// Each project resets at the end of the period of its own policy.
			const now = new Date();
			const [year, month, day] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
			const nextMidnight = new Date(Date.UTC(year, month, day + 1));
			const nextMonday = new Date(Date.UTC(year, month, day + 7 - ((now.getUTCDay() + 6) % 7)));
			const nextMonth = new Date(Date.UTC(year, month + 1, 1));
			expect(byId.get(weekly.id)).toEqual({
				projectId: weekly.id,
				policy: {
					id: weeklyPolicy,
					name: 'Weekly',
					periodUnit: 'week',
					maxExecutions: 50,
					remaining: 43,
					resetsAt: nextMonday.toISOString(),
				},
			});
			expect(byId.get(unlimited.id)).toEqual({
				projectId: unlimited.id,
				policy: {
					id: unlimitedPolicy,
					name: 'Unlimited',
					periodUnit: 'month',
					maxExecutions: null,
					remaining: null,
					resetsAt: nextMonth.toISOString(),
				},
			});
			expect(byId.get(own.id)).toEqual({
				projectId: own.id,
				policy: {
					id: null,
					name: null,
					periodUnit: 'day',
					maxExecutions: 5,
					remaining: 5,
					resetsAt: nextMidnight.toISOString(),
				},
			});
		});

		test('returns the page that skip and take select, with the count of all projects', async () => {
			const projects = [
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
				await createTeamProject(),
			];
			for (const project of projects) {
				await givePolicy(project.id, { name: null, periodUnit: 'month', maxExecutions: 10 });
			}
			const sortedIds = projects.map(({ id }) => id).sort();

			const response = await testServer
				.authAgentFor(owner)
				.get(PROJECT_LIST_PATH)
				.query({ skip: 2, take: 1 });

			expect(response.statusCode).toBe(200);
			expect(response.body.data.count).toBe(4);
			expect(
				response.body.data.data.map(({ projectId }: { projectId: string }) => projectId),
			).toEqual([sortedIds[2]]);
		});

		test('allows a caller with the global read scope and rejects a project admin and a member with 403', async () => {
			const projectAdmin = await createMember();
			await createTeamProject(undefined, projectAdmin);

			expect((await testServer.authAgentFor(readOnlyUser).get(PROJECT_LIST_PATH)).statusCode).toBe(
				200,
			);
			expect((await testServer.authAgentFor(projectAdmin).get(PROJECT_LIST_PATH)).statusCode).toBe(
				403,
			);
			expect((await testServer.authAgentFor(member).get(PROJECT_LIST_PATH)).statusCode).toBe(403);
		});

		test('rejects unauthenticated requests with 401, and requests with 403 when the license feature is disabled', async () => {
			expect((await testServer.authlessAgent.get(PROJECT_LIST_PATH)).statusCode).toBe(401);

			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			expect((await testServer.authAgentFor(owner).get(PROJECT_LIST_PATH)).statusCode).toBe(403);
		});
	});
});

describe('Internal API /rest/execution-limits/policies', () => {
	const createPolicy = async (values: {
		name: string;
		description?: string | null;
		periodUnit?: 'day' | 'week' | 'month';
		maxExecutions?: number;
	}) =>
		await Container.get(ExecutionLimitPolicyService).createPolicy(
			{
				name: values.name,
				description: values.description ?? null,
				periodUnit: values.periodUnit ?? 'month',
				maxExecutions: values.maxExecutions ?? 1000,
			},
			{ userId: owner.id, publicApi: false },
		);

	test('returns named policies sorted by name with project counts and omits unnamed policies', async () => {
		const zeta = await createPolicy({
			name: 'Zeta',
			description: 'High volume',
			periodUnit: 'month',
			maxExecutions: 2000,
		});
		const alpha = await createPolicy({
			name: 'Alpha',
			periodUnit: 'week',
			maxExecutions: 500,
		});
		await Container.get(DataSource).getRepository('ExecutionLimitPolicy').insert({
			id: randomUUID(),
			name: null,
			periodUnit: 'month',
			maxExecutions: 100,
		});

		const project = await createTeamProject('Assigned Team', owner);
		await Container.get(ExecutionLimitAssignmentService).assignPolicyToProjects(
			alpha.id,
			[project.id],
			{
				userId: owner.id,
				publicApi: false,
			},
		);

		const response = await testServer.authAgentFor(owner).get(POLICIES_PATH);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			data: [
				{
					id: alpha.id,
					name: 'Alpha',
					description: null,
					periodUnit: 'week',
					maxExecutions: 500,
					projectCount: 1,
					scopes: [],
				},
				{
					id: zeta.id,
					name: 'Zeta',
					description: 'High volume',
					periodUnit: 'month',
					maxExecutions: 2000,
					projectCount: 0,
					scopes: [],
				},
			],
			nextCursor: null,
		});
	});

	test('pages through policies with limit and cursor and rejects an invalid cursor with 400', async () => {
		await createPolicy({ name: 'Policy A' });
		await createPolicy({ name: 'Policy B' });
		await createPolicy({ name: 'Policy C' });

		const first = await testServer.authAgentFor(owner).get(POLICIES_PATH).query({ limit: 2 });
		expect(first.statusCode).toBe(200);
		expect(first.body.data.data.map((policy: { name: string }) => policy.name)).toEqual([
			'Policy A',
			'Policy B',
		]);
		expect(first.body.data.nextCursor).toEqual(expect.any(String));

		const second = await testServer
			.authAgentFor(owner)
			.get(POLICIES_PATH)
			.query({ limit: 2, cursor: first.body.data.nextCursor });
		expect(second.statusCode).toBe(200);
		expect(second.body.data.data.map((policy: { name: string }) => policy.name)).toEqual([
			'Policy C',
		]);
		expect(second.body.data.nextCursor).toBeNull();

		const invalid = await testServer
			.authAgentFor(owner)
			.get(POLICIES_PATH)
			.query({ cursor: 'not-a-valid-cursor' });
		expect(invalid.statusCode).toBe(400);
	});

	test('creates a policy with 201 and reads it back with the same body', async () => {
		const agent = testServer.authAgentFor(owner);

		const created = await agent
			.post(POLICIES_PATH)
			.send({ name: '  Standard  ', periodUnit: 'week', maxExecutions: 500 });

		expect(created.statusCode).toBe(201);
		expect(created.body.data).toEqual({
			id: expect.any(String),
			name: 'Standard',
			description: null,
			periodUnit: 'week',
			maxExecutions: 500,
			projectCount: 0,
			scopes: [],
		});
		const read = await agent.get(`${POLICIES_PATH}/${created.body.data.id}`);
		expect(read.statusCode).toBe(200);
		expect(read.body.data).toEqual(created.body.data);
	});

	test('changes only the given fields of a policy', async () => {
		const { id } = await createPolicy({ name: 'Standard', periodUnit: 'week', maxExecutions: 500 });

		const response = await testServer
			.authAgentFor(owner)
			.patch(`${POLICIES_PATH}/${id}`)
			.send({ maxExecutions: 200 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({
			id,
			name: 'Standard',
			periodUnit: 'week',
			maxExecutions: 200,
		});
	});

	test('duplicates a policy with 201 and without its projects', async () => {
		const source = await createPolicy({
			name: 'Standard',
			description: 'Team limit',
			periodUnit: 'week',
			maxExecutions: 500,
		});
		const project = await createTeamProject('Assigned Team', owner);
		await Container.get(ExecutionLimitAssignmentService).assignPolicyToProjects(
			source.id,
			[project.id],
			{ userId: owner.id, publicApi: false },
		);

		const response = await testServer
			.authAgentFor(owner)
			.post(`${POLICIES_PATH}/${source.id}/duplicate`)
			.send({ name: 'Copy' });

		expect(response.statusCode).toBe(201);
		expect(response.body.data).toEqual({
			id: expect.not.stringMatching(source.id),
			name: 'Copy',
			description: 'Team limit',
			periodUnit: 'week',
			maxExecutions: 500,
			projectCount: 0,
			scopes: [],
		});
	});

	test('deletes a policy that nothing uses with 204', async () => {
		const { id } = await createPolicy({ name: 'Standard' });
		const agent = testServer.authAgentFor(owner);

		const response = await agent.delete(`${POLICIES_PATH}/${id}`);

		expect(response.statusCode).toBe(204);
		expect(response.body).toEqual({});
		expect((await agent.get(`${POLICIES_PATH}/${id}`)).statusCode).toBe(404);
	});

	type PolicyRoute = { method: 'get' | 'post' | 'patch' | 'delete'; path: string; body?: object };

	const listRoute: PolicyRoute = { method: 'get', path: POLICIES_PATH };
	const createRoute: PolicyRoute = {
		method: 'post',
		path: POLICIES_PATH,
		body: { name: 'New', periodUnit: 'month', maxExecutions: 10 },
	};
	const policyIdRoutes = (id: string): PolicyRoute[] => [
		{ method: 'get', path: `${POLICIES_PATH}/${id}` },
		{ method: 'patch', path: `${POLICIES_PATH}/${id}`, body: { maxExecutions: 1 } },
		{ method: 'delete', path: `${POLICIES_PATH}/${id}` },
		{ method: 'post', path: `${POLICIES_PATH}/${id}/duplicate`, body: { name: 'Copy' } },
	];
	const projectsPathOf = (id: string) => `${POLICIES_PATH}/${id}/projects`;
	const policyProjectsRoutes = (id: string, projectId: string): PolicyRoute[] => [
		{ method: 'get', path: projectsPathOf(id) },
		{ method: 'post', path: projectsPathOf(id), body: { projectIds: [projectId] } },
		{ method: 'delete', path: `${projectsPathOf(id)}?projectIds=${projectId}` },
	];

	const call = async (
		agent: ReturnType<typeof testServer.authAgentFor>,
		{ method, path, body }: PolicyRoute,
	) => {
		const request = agent[method](path);
		return body ? await request.send(body) : await request;
	};

	test.each([
		{ action: 'created', route: () => createRoute, savesNewPolicy: true },
		{ action: 'updated', route: (id: string) => policyIdRoutes(id)[1], savesNewPolicy: false },
		{ action: 'deleted', route: (id: string) => policyIdRoutes(id)[2], savesNewPolicy: false },
		{ action: 'duplicated', route: (id: string) => policyIdRoutes(id)[3], savesNewPolicy: true },
	])(
		'reports a $action policy with public_api false and the signed-in user',
		async ({ action, route, savesNewPolicy }) => {
			const { id } = await createPolicy({ name: 'Standard' });
			const track = vi.mocked(Container.get(Telemetry).track);
			track.mockClear();

			const response = await call(testServer.authAgentFor(owner), route(id));

			expect(response.statusCode).toBeLessThan(300);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAVED_EXECUTION_LIMIT_POLICY,
				expect.objectContaining({
					user_id: owner.id,
					action,
					policy_scope: 'shared',
					policy_id: savesNewPolicy ? response.body.data.id : id,
					public_api: false,
				}),
			);
		},
	);

	test('assigns, lists and removes the projects of a policy', async () => {
		const [alpha, bravo, charlie] = await Promise.all([
			createTeamProject('Alpha', owner),
			createTeamProject('Bravo', owner),
			createTeamProject('Charlie', owner),
		]);
		const { id } = await createPolicy({ name: 'Standard' });
		const agent = testServer.authAgentFor(owner);
		const projectsPath = projectsPathOf(id);

		const assigned = await agent
			.post(projectsPath)
			.send({ projectIds: [charlie.id, alpha.id, bravo.id, alpha.id] });
		expect(assigned.statusCode).toBe(204);
		expect(assigned.body).toEqual({});

		const first = await agent.get(projectsPath).query({ limit: 2 });
		expect(first.statusCode).toBe(200);
		expect(first.body.data.data).toEqual([
			{ id: alpha.id, name: 'Alpha' },
			{ id: bravo.id, name: 'Bravo' },
		]);
		expect(first.body.data.nextCursor).toEqual(expect.any(String));
		const second = await agent.get(projectsPath).query({ cursor: first.body.data.nextCursor });
		expect(second.body.data).toEqual({
			data: [{ id: charlie.id, name: 'Charlie' }],
			nextCursor: null,
		});

		const removed = await agent
			.delete(projectsPath)
			.query({ projectIds: `${alpha.id}, ${charlie.id}` });
		expect(removed.statusCode).toBe(204);
		expect(removed.body).toEqual({});
		expect((await agent.get(projectsPath)).body.data).toEqual({
			data: [{ id: bravo.id, name: 'Bravo' }],
			nextCursor: null,
		});
	});

	test('fails the full request for an unknown project with 404 and a personal project with 400', async () => {
		const [team, personal, { id }] = await Promise.all([
			createTeamProject('Team', owner),
			getPersonalProject(owner),
			createPolicy({ name: 'Standard' }),
		]);
		const agent = testServer.authAgentFor(owner);
		const projectsPath = projectsPathOf(id);
		const projectIdsOfPolicy = async () =>
			(await agent.get(projectsPath)).body.data.data.map(({ id }: { id: string }) => id);

		await agent
			.post(projectsPath)
			.send({ projectIds: [team.id, 'unknown-project'] })
			.expect(404);
		await agent
			.post(projectsPath)
			.send({ projectIds: [team.id, personal.id] })
			.expect(400);
		expect(await projectIdsOfPolicy()).toEqual([]);

		await agent
			.post(projectsPath)
			.send({ projectIds: [team.id] })
			.expect(204);
		await agent
			.delete(projectsPath)
			.query({ projectIds: `${team.id},unknown-project` })
			.expect(404);
		await agent
			.delete(projectsPath)
			.query({ projectIds: `${team.id},${personal.id}` })
			.expect(400);
		expect(await projectIdsOfPolicy()).toEqual([team.id]);
	});

	test('rejects more than 100 projects with 400', async () => {
		const { id } = await createPolicy({ name: 'Standard' });
		const agent = testServer.authAgentFor(owner);
		const projectsPath = projectsPathOf(id);
		const projectIds = Array.from({ length: 101 }, (_, i) => `project-${i}`);

		const assign = await agent.post(projectsPath).send({ projectIds });
		expect(assign.statusCode).toBe(400);
		expect(assign.body.message).toContain('at most 100 projects');

		const remove = await agent.delete(projectsPath).query({ projectIds: projectIds.join(',') });
		expect(remove.statusCode).toBe(400);
		expect(remove.body.message).toContain('at most 100 projects');
	});

	test.each([
		{
			action: 'assigned',
			route: (id: string, projectId: string) => policyProjectsRoutes(id, projectId)[1],
		},
		{
			action: 'unassigned',
			route: (id: string, projectId: string) => policyProjectsRoutes(id, projectId)[2],
		},
	])(
		'reports $action projects with target projects and public_api false',
		async ({ action, route }) => {
			const [project, { id }] = await Promise.all([
				createTeamProject('Team', owner),
				createPolicy({ name: 'Standard' }),
			]);
			if (action === 'unassigned') {
				await Container.get(ExecutionLimitAssignmentService).assignPolicyToProjects(
					id,
					[project.id],
					{ userId: owner.id, publicApi: false },
				);
			}
			const track = vi.mocked(Container.get(Telemetry).track);
			track.mockClear();

			const response = await call(testServer.authAgentFor(owner), route(id, project.id));

			expect(response.statusCode).toBe(204);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS,
				expect.objectContaining({
					user_id: owner.id,
					action,
					target: 'projects',
					policy_id: id,
					project_count: 1,
					public_api: false,
				}),
			);
		},
	);

	test('rejects a name that another policy has with 409', async () => {
		await createPolicy({ name: 'Taken' });
		const { id } = await createPolicy({ name: 'Free' });
		const agent = testServer.authAgentFor(owner);

		const created = await agent
			.post(POLICIES_PATH)
			.send({ name: 'Taken', periodUnit: 'month', maxExecutions: 10 });
		const updated = await agent.patch(`${POLICIES_PATH}/${id}`).send({ name: 'Taken' });
		const duplicated = await agent.post(`${POLICIES_PATH}/${id}/duplicate`).send({ name: 'Taken' });

		expect(created.statusCode).toBe(409);
		expect(updated.statusCode).toBe(409);
		expect(duplicated.statusCode).toBe(409);
	});

	test('rejects a maximum above the instance limit with 400', async () => {
		const agent = testServer.authAgentFor(owner);
		await agent.put(INSTANCE_PATH).send({ periodUnit: 'month', maxExecutions: 100 }).expect(200);
		const { id } = await createPolicy({ name: 'Standard', maxExecutions: 50 });

		const created = await agent
			.post(POLICIES_PATH)
			.send({ name: 'Too high', periodUnit: 'month', maxExecutions: 101 });
		const updated = await agent.patch(`${POLICIES_PATH}/${id}`).send({ maxExecutions: 101 });

		expect(created.statusCode).toBe(400);
		expect(updated.statusCode).toBe(400);
		const names = (await agent.get(POLICIES_PATH)).body.data.data.map(
			(policy: { name: string }) => policy.name,
		);
		expect(names).toEqual(['Standard']);
	});

	test('returns 404 for an unknown policy and for project-specific limits', async () => {
		const project = await createTeamProject('Own Limits', owner);
		const { policy } = await Container.get(
			ExecutionLimitAssignmentService,
		).setProjectSpecificLimits(
			project.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			{ userId: owner.id, publicApi: false },
		);
		const agent = testServer.authAgentFor(owner);

		for (const route of [
			...policyIdRoutes(randomUUID()),
			...policyIdRoutes(policy.id),
			...policyProjectsRoutes(randomUUID(), project.id),
			...policyProjectsRoutes(policy.id, project.id),
		]) {
			expect((await call(agent, route)).statusCode, `${route.method} ${route.path}`).toBe(404);
		}
	});

	test('finds a policy by its id in upper case', async () => {
		const { id } = await createPolicy({ name: 'Standard' });

		const response = await testServer
			.authAgentFor(owner)
			.get(`${POLICIES_PATH}/${id.toUpperCase()}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.id).toBe(id);
	});

	test('rejects a policy id that is not a uuid with 400', async () => {
		const agent = testServer.authAgentFor(owner);

		for (const route of [
			...policyIdRoutes('not-a-uuid'),
			...policyProjectsRoutes('not-a-uuid', randomUUID()),
		]) {
			expect((await call(agent, route)).statusCode, `${route.method} ${route.path}`).toBe(400);
		}
	});

	describe('access', () => {
		const routes = [
			listRoute,
			createRoute,
			...policyIdRoutes(randomUUID()),
			...policyProjectsRoutes(randomUUID(), randomUUID()),
		];
		const writeRoutes = routes.filter(({ method }) => method !== 'get');

		test('rejects each route without a session with 401', async () => {
			for (const route of routes) {
				expect(
					(await call(testServer.authlessAgent, route)).statusCode,
					`${route.method} ${route.path}`,
				).toBe(401);
			}
		});

		test('rejects each route without the scope with 403', async () => {
			const memberAgent = testServer.authAgentFor(member);
			const readOnlyAgent = testServer.authAgentFor(readOnlyUser);

			for (const route of routes) {
				expect((await call(memberAgent, route)).statusCode, `${route.method} ${route.path}`).toBe(
					403,
				);
			}
			for (const route of writeRoutes) {
				expect((await call(readOnlyAgent, route)).statusCode, `${route.method} ${route.path}`).toBe(
					403,
				);
			}
		});

		test('rejects each route with 403 without the licence', async () => {
			testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);
			const agent = testServer.authAgentFor(owner);

			for (const route of routes) {
				expect((await call(agent, route)).statusCode, `${route.method} ${route.path}`).toBe(403);
			}
		});

		test('lets callers with the global read scope read', async () => {
			const { id } = await createPolicy({ name: 'Standard' });

			for (const user of [admin, readOnlyUser]) {
				const agent = testServer.authAgentFor(user);
				expect((await agent.get(POLICIES_PATH)).statusCode).toBe(200);
				expect((await agent.get(`${POLICIES_PATH}/${id}`)).statusCode).toBe(200);
				expect((await agent.get(projectsPathOf(id))).statusCode).toBe(200);
			}
		});
	});
});
