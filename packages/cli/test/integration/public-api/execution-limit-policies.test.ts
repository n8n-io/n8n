import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { ExecutionLimitAssignmentService } from '@n8n/backend-module-execution-limits';
import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createMemberWithApiKey, createOwnerWithApiKey } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['publicApi'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS, LICENSE_FEATURES.PROJECT_ROLE_ADMIN],
	quotas: { 'quota:maxTeamProjects': -1 },
});

const POLICIES = '/execution-limits/policies';

type PolicyRow = {
	id: string;
	name: string | null;
	periodUnit: string;
	maxExecutions: number | null;
};

const policyTable = () =>
	Container.get(DataSource).getRepository<PolicyRow>('ExecutionLimitPolicy');
const assignmentTable = () =>
	Container.get(DataSource).getRepository<{ policyId: string; projectId: string }>(
		'ExecutionLimitPolicyAssignment',
	);
const scopeTable = () =>
	Container.get(DataSource).getRepository<{ policyId: string; scope: string }>(
		'ExecutionLimitPolicyScopeAssignment',
	);

const policyIdsOf = async (projectId: string) =>
	(await assignmentTable().findBy({ projectId })).map(({ policyId }) => policyId);

let owner: User;
let member: User;
let unscopedOwner: User;
let readOnlyOwner: User;

const agent = (user: User = owner) => testServer.publicApiAgentFor(user);

const createPolicy = async (body: Record<string, unknown> = {}): Promise<string> => {
	const response = await agent()
		.post(POLICIES)
		.send({ name: `Policy ${randomUUID()}`, periodUnit: 'month', maxExecutions: 1000, ...body });
	expect(response.statusCode).toBe(201);
	return response.body.id as string;
};

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	member = await createMemberWithApiKey({
		scopes: ['executionLimit:read', 'executionLimit:update'],
	});
	unscopedOwner = await createOwnerWithApiKey({ scopes: ['tag:list'] });
	readOnlyOwner = await createOwnerWithApiKey({ scopes: ['executionLimit:read'] });
});

afterEach(async () => {
	vi.restoreAllMocks();
	await policyTable().delete({});
	await testDb.truncate(['Settings', 'ExecutionLimitAudit']);
});

describe('Public API /api/v1/execution-limits/policies', () => {
	test('creates, reads and lists a policy', async () => {
		const created = await agent()
			.post(POLICIES)
			.send({ name: '  Standard  ', periodUnit: 'week', maxExecutions: 500 });

		expect(created.statusCode).toBe(201);
		const expected = {
			id: expect.any(String),
			name: 'Standard',
			periodUnit: 'week',
			maxExecutions: 500,
			projectCount: 0,
		};
		expect(created.body).toEqual(expected);

		const read = await agent().get(`${POLICIES}/${created.body.id}`);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual(created.body);

		const list = await agent().get(POLICIES);
		expect(list.statusCode).toBe(200);
		expect(list.body).toEqual({ data: [created.body], nextCursor: null });
	});

	test('reports a created policy with the public api and the id of the owner', async () => {
		const reported: unknown[] = [];
		const listener = (event: unknown) => reported.push(event);
		const eventService = Container.get(EventService);
		eventService.on('execution-limit-policy-saved', listener);

		try {
			const created = await agent()
				.post(POLICIES)
				.send({ name: 'Reported', periodUnit: 'week', maxExecutions: 500 });

			expect(created.statusCode).toBe(201);
			expect(reported).toEqual([
				{
					userId: owner.id,
					publicApi: 'other',
					action: 'created',
					policyScope: 'shared',
					policyId: created.body.id,
					periodUnit: 'week',
					maxExecutions: 500,
					projectCount: 0,
				},
			]);
		} finally {
			eventService.off('execution-limit-policy-saved', listener);
		}
	});

	test('accepts a policy with no maximum', async () => {
		const response = await agent()
			.post(POLICIES)
			.send({ name: 'Unlimited', periodUnit: 'day', maxExecutions: null });

		expect(response.statusCode).toBe(201);
		expect(response.body.maxExecutions).toBeNull();
	});

	test('rejects a name that another policy has with 409', async () => {
		await createPolicy({ name: 'Taken' });
		const otherId = await createPolicy({ name: 'Other' });

		expect(
			(await agent().post(POLICIES).send({ name: 'Taken', periodUnit: 'day', maxExecutions: 1 }))
				.statusCode,
		).toBe(409);
		expect((await agent().patch(`${POLICIES}/${otherId}`).send({ name: 'Taken' })).statusCode).toBe(
			409,
		);
		expect(
			(await agent().post(`${POLICIES}/${otherId}/duplicate`).send({ name: 'Taken' })).statusCode,
		).toBe(409);
	});

	test('rejects a policy above the instance limit with 400', async () => {
		const instance = await agent()
			.put('/execution-limits/instance')
			.send({ periodUnit: 'month', maxExecutions: 100, defaultProjectMaxExecutions: null });
		expect(instance.statusCode).toBe(200);

		const created = await agent()
			.post(POLICIES)
			.send({ name: 'Too big', periodUnit: 'month', maxExecutions: 101 });
		expect(created.statusCode).toBe(400);
		expect(await policyTable().count()).toBe(0);

		const id = await createPolicy({ maxExecutions: 100 });
		expect((await agent().patch(`${POLICIES}/${id}`).send({ maxExecutions: 101 })).statusCode).toBe(
			400,
		);
	});

	test.each([
		['an empty name', { name: ' ', periodUnit: 'month', maxExecutions: 1 }],
		['an unknown period', { name: 'A', periodUnit: 'year', maxExecutions: 1 }],
		['a maximum of 0', { name: 'A', periodUnit: 'month', maxExecutions: 0 }],
		['a missing maximum', { name: 'A', periodUnit: 'month' }],
		['an unknown field', { name: 'A', periodUnit: 'month', maxExecutions: 1, version: 1 }],
	])('rejects a create with %s with 400', async (_, body) => {
		expect((await agent().post(POLICIES).send(body)).statusCode).toBe(400);
	});

	test('changes only the given fields', async () => {
		const id = await createPolicy({ name: 'Before', periodUnit: 'month', maxExecutions: 1000 });

		const response = await agent().patch(`${POLICIES}/${id}`).send({ maxExecutions: null });

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			id,
			name: 'Before',
			periodUnit: 'month',
			maxExecutions: null,
			projectCount: 0,
		});
	});

	test('duplicates a policy without its projects', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ periodUnit: 'day', maxExecutions: 7 });
		await assignmentTable().insert({ policyId: id, projectId: project.id });
		expect((await agent().get(`${POLICIES}/${id}`)).body.projectCount).toBe(1);

		const response = await agent().post(`${POLICIES}/${id}/duplicate`).send({ name: 'Copy' });

		expect(response.statusCode).toBe(201);
		expect(response.body).toEqual({
			id: expect.not.stringMatching(id),
			name: 'Copy',
			periodUnit: 'day',
			maxExecutions: 7,
			projectCount: 0,
		});
		expect(await policyIdsOf(project.id)).toEqual([id]);
	});

	test('finds a policy by its id in upper case', async () => {
		const id = await createPolicy();

		const response = await agent().get(`${POLICIES}/${id.toUpperCase()}`);

		expect(response.statusCode).toBe(200);
		expect(response.body.id).toBe(id);
	});

	test('deletes a policy that nothing uses', async () => {
		const id = await createPolicy();

		const response = await agent().delete(`${POLICIES}/${id}`);

		expect(response.statusCode).toBe(204);
		expect((await agent().get(`${POLICIES}/${id}`)).statusCode).toBe(404);
	});

	test('rejects with 409 a policy that a project uses and keeps it', async () => {
		const project = await createTeamProject();
		const id = await createPolicy();
		await assignmentTable().insert({ policyId: id, projectId: project.id });

		const response = await agent().delete(`${POLICIES}/${id}`);

		expect(response.statusCode).toBe(409);
		expect(await policyIdsOf(project.id)).toEqual([id]);
		expect((await agent().get(`${POLICIES}/${id}`)).body.projectCount).toBe(1);
	});

	test('rejects with 409 a policy that the new-projects scope uses', async () => {
		const id = await createPolicy();
		await scopeTable().insert({ policyId: id, scope: 'newProjects' });

		const response = await agent().delete(`${POLICIES}/${id}`);

		expect(response.statusCode).toBe(409);
		expect(await scopeTable().countBy({ policyId: id })).toBe(1);
	});

	test('returns 404 for an unknown policy and for project-specific limits', async () => {
		const project = await createTeamProject();
		await Container.get(ExecutionLimitAssignmentService).setProjectSpecificLimits(
			project.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			{ userId: owner.id, publicApi: 'other' },
		);
		const [projectSpecific] = await policyTable().findBy({});

		for (const id of [randomUUID(), projectSpecific.id]) {
			expect((await agent().get(`${POLICIES}/${id}`)).statusCode).toBe(404);
			expect((await agent().patch(`${POLICIES}/${id}`).send({ name: 'X' })).statusCode).toBe(404);
			expect((await agent().delete(`${POLICIES}/${id}`)).statusCode).toBe(404);
			expect(
				(await agent().post(`${POLICIES}/${id}/duplicate`).send({ name: 'X' })).statusCode,
			).toBe(404);
		}
		expect(await policyIdsOf(project.id)).toEqual([projectSpecific.id]);
	});

	test('rejects a policy id that is not a uuid with 400', async () => {
		expect((await agent().get(`${POLICIES}/not-a-uuid`)).statusCode).toBe(400);
	});

	test('pages through the policies sorted by name', async () => {
		await createPolicy({ name: 'Charlie' });
		await createPolicy({ name: 'Alpha' });
		await createPolicy({ name: 'Bravo' });
		await policyTable().insert({
			id: randomUUID(),
			name: null,
			periodUnit: 'month',
			maxExecutions: 1,
		});

		const first = await agent().get(POLICIES).query({ limit: 2 });
		expect(first.statusCode).toBe(200);
		expect(first.body.data.map(({ name }: { name: string }) => name)).toEqual(['Alpha', 'Bravo']);
		expect(first.body.nextCursor).toEqual(expect.any(String));

		const second = await agent().get(POLICIES).query({ cursor: first.body.nextCursor });
		expect(second.body.data.map(({ name }: { name: string }) => name)).toEqual(['Charlie']);
		expect(second.body.nextCursor).toBeNull();

		expect((await agent().get(POLICIES).query({ cursor: 'invalid' })).statusCode).toBe(400);
	});
});

describe('Public API /api/v1/execution-limits/policies access', () => {
	const policyId = randomUUID();
	const policy = { name: 'Valid', periodUnit: 'month', maxExecutions: 10 };
	const routes = [
		{ method: 'get', path: POLICIES, write: false },
		{ method: 'post', path: POLICIES, write: true, body: policy },
		{ method: 'get', path: `${POLICIES}/${policyId}`, write: false },
		{ method: 'patch', path: `${POLICIES}/${policyId}`, write: true, body: { name: 'Valid' } },
		{ method: 'delete', path: `${POLICIES}/${policyId}`, write: true },
		{
			method: 'post',
			path: `${POLICIES}/${policyId}/duplicate`,
			write: true,
			body: { name: 'Copy' },
		},
	] as const;

	// Valid input, so validation cannot answer before the check under test.
	const call = async (user: User, route: (typeof routes)[number]) => {
		const request = testServer.publicApiAgentFor(user)[route.method](route.path);
		return 'body' in route ? await request.send(route.body) : await request;
	};

	test.each(routes)('rejects $method $path without the scope with 403', async (route) => {
		expect((await call(unscopedOwner, route)).statusCode).toBe(403);
		expect((await call(member, route)).statusCode).toBe(403);
		if (route.write) expect((await call(readOnlyOwner, route)).statusCode).toBe(403);
	});

	test.each(routes)('rejects $method $path with 403 without the licence', async (route) => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await call(owner, route)).statusCode).toBe(403);
	});

	test.each(routes)(
		'returns 503 for $method $path when the module is not enabled',
		async (route) => {
			vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);

			expect((await call(owner, route)).statusCode).toBe(503);
		},
	);

	test('lets a key with the read scope read', async () => {
		const id = await createPolicy();

		expect((await agent(readOnlyOwner).get(POLICIES)).statusCode).toBe(200);
		expect((await agent(readOnlyOwner).get(`${POLICIES}/${id}`)).statusCode).toBe(200);
	});
});
