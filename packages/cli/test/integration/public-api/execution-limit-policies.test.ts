import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { ExecutionLimitAssignmentService } from '@n8n/backend-module-execution-limits';
import { createTeamProject, getPersonalProject, testDb } from '@n8n/backend-test-utils';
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
const scopePath = (scope: string) => `/execution-limits/scopes/${scope}`;

type PolicyRow = {
	id: string;
	name: string | null;
	description?: string | null;
	periodUnit: string;
	maxExecutions: number | null;
};

const policyTable = () =>
	Container.get(DataSource).getRepository<PolicyRow>('ExecutionLimitPolicy');
const auditTable = () =>
	Container.get(DataSource).getRepository<{
		action: string;
		policyId: string;
		before: { description?: string | null } | null;
		after: { description?: string | null } | null;
	}>('ExecutionLimitAudit');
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

const assignProjects = async (policyId: string, projectIds: string[]) =>
	await agent().post(`${POLICIES}/${policyId}/projects`).send({ projectIds });

const unassignProjects = async (policyId: string, projectIds: string) =>
	await agent().delete(`${POLICIES}/${policyId}/projects`).query({ projectIds });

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
			description: null,
			periodUnit: 'week',
			maxExecutions: 500,
			projectCount: 0,
			scopes: [],
		};
		expect(created.body).toEqual(expected);

		const read = await agent().get(`${POLICIES}/${created.body.id}`);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual(created.body);

		const list = await agent().get(POLICIES);
		expect(list.statusCode).toBe(200);
		expect(list.body).toEqual({ data: [created.body], nextCursor: null });
	});

	test('stores, trims and reads a description', async () => {
		const created = await agent()
			.post(POLICIES)
			.send({ name: 'Plan A', description: '  Plan A  ', periodUnit: 'week', maxExecutions: 500 });

		expect(created.statusCode).toBe(201);
		expect(created.body.description).toBe('Plan A');

		const read = await agent().get(`${POLICIES}/${created.body.id}`);
		expect(read.body.description).toBe('Plan A');
		const list = await agent().get(POLICIES);
		expect(list.body.data[0].description).toBe('Plan A');
	});

	test('removes a description with null', async () => {
		const id = await createPolicy({ description: 'Old text' });

		const response = await agent().patch(`${POLICIES}/${id}`).send({ description: null });

		expect(response.statusCode).toBe(200);
		expect(response.body.description).toBeNull();
		expect((await policyTable().findOneByOrFail({ id })).description).toBeNull();
	});

	test('stores a blank description as null', async () => {
		const created = await agent()
			.post(POLICIES)
			.send({ name: 'Blank', description: '   ', periodUnit: 'week', maxExecutions: 500 });

		expect(created.statusCode).toBe(201);
		expect(created.body.description).toBeNull();
		expect((await policyTable().findOneByOrFail({ id: created.body.id })).description).toBeNull();
	});

	test('rejects a description with more than 255 characters with 400', async () => {
		const tooLong = 'a'.repeat(256);

		const created = await agent()
			.post(POLICIES)
			.send({ name: 'Long', description: tooLong, periodUnit: 'week', maxExecutions: 500 });
		expect(created.statusCode).toBe(400);
		expect(await policyTable().count()).toBe(0);

		const id = await createPolicy({ description: 'Short' });
		const updated = await agent().patch(`${POLICIES}/${id}`).send({ description: tooLong });
		expect(updated.statusCode).toBe(400);
		expect((await policyTable().findOneByOrFail({ id })).description).toBe('Short');
	});

	test('writes an updated audit row for a change of the description only', async () => {
		const id = await createPolicy({ description: 'Old text' });
		await auditTable().delete({});

		const response = await agent().patch(`${POLICIES}/${id}`).send({ description: 'New text' });

		expect(response.statusCode).toBe(200);
		const rows = await auditTable().findBy({ action: 'updated' });
		expect(rows).toHaveLength(1);
		expect(rows[0].before?.description).toBe('Old text');
		expect(rows[0].after?.description).toBe('New text');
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
			.send({ periodUnit: 'month', maxExecutions: 100 });
		expect(instance.statusCode).toBe(200);

		const created = await agent()
			.post(POLICIES)
			.send({ name: 'Too big', periodUnit: 'month', maxExecutions: 101 });
		expect(created.statusCode).toBe(400);
		// The only policy is the instance policy that the instance limit write made.
		expect(await policyTable().count()).toBe(1);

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
		const id = await createPolicy({
			name: 'Before',
			description: 'Kept',
			periodUnit: 'month',
			maxExecutions: 1000,
		});

		const response = await agent().patch(`${POLICIES}/${id}`).send({ maxExecutions: null });

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			id,
			name: 'Before',
			description: 'Kept',
			periodUnit: 'month',
			maxExecutions: null,
			projectCount: 0,
			scopes: [],
		});
	});

	test('returns the current scopes after PATCH', async () => {
		const id = await createPolicy();
		expect(
			(await agent().put(scopePath('personalProjects')).send({ policyId: id })).statusCode,
		).toBe(200);

		const response = await agent().patch(`${POLICIES}/${id}`).send({ name: 'Renamed' });

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			id,
			name: 'Renamed',
			description: null,
			periodUnit: 'month',
			maxExecutions: 1000,
			projectCount: 0,
			scopes: ['personalProjects'],
		});
	});

	test.each(['newProjects', 'personalProjects'])(
		'shows the scope of a policy after PUT and DELETE on %s',
		async (scope) => {
			const id = await createPolicy();
			const scopesOnGet = async () => (await agent().get(`${POLICIES}/${id}`)).body.scopes;
			const scopesInList = async () => (await agent().get(POLICIES)).body.data[0].scopes;
			expect(await scopesOnGet()).toEqual([]);
			expect(await scopesInList()).toEqual([]);

			expect((await agent().put(scopePath(scope)).send({ policyId: id })).statusCode).toBe(200);

			expect(await scopesOnGet()).toEqual([scope]);
			expect(await scopesInList()).toEqual([scope]);

			expect((await agent().delete(scopePath(scope))).statusCode).toBe(204);

			expect(await scopesOnGet()).toEqual([]);
			expect(await scopesInList()).toEqual([]);
		},
	);

	test('shows both scopes, in the same order on GET and in the list', async () => {
		const id = await createPolicy();
		await agent().put(scopePath('personalProjects')).send({ policyId: id });
		await agent().put(scopePath('newProjects')).send({ policyId: id });

		const read = await agent().get(`${POLICIES}/${id}`);
		const list = await agent().get(POLICIES);

		expect(read.body.scopes).toEqual(['newProjects', 'personalProjects']);
		expect(list.body.data[0].scopes).toEqual(read.body.scopes);
	});

	test('moves a scope to another policy', async () => {
		const [first, second] = [await createPolicy({ name: 'A' }), await createPolicy({ name: 'B' })];
		expect((await agent().put(scopePath('newProjects')).send({ policyId: first })).statusCode).toBe(
			200,
		);
		expect((await agent().get(`${POLICIES}/${first}`)).body.scopes).toEqual(['newProjects']);

		await agent().put(scopePath('newProjects')).send({ policyId: second });

		const list = await agent().get(POLICIES);
		expect(
			list.body.data.map(({ name, scopes }: PolicyRow & { scopes: string[] }) => [name, scopes]),
		).toEqual([
			['A', []],
			['B', ['newProjects']],
		]);
	});

	test('duplicates a policy without its projects', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({
			description: 'Source text',
			periodUnit: 'day',
			maxExecutions: 7,
		});
		await assignmentTable().insert({ policyId: id, projectId: project.id });
		expect((await agent().put(scopePath('newProjects')).send({ policyId: id })).statusCode).toBe(
			200,
		);
		const source = (await agent().get(`${POLICIES}/${id}`)).body;
		expect(source.projectCount).toBe(1);
		expect(source.scopes).toEqual(['newProjects']);

		const response = await agent().post(`${POLICIES}/${id}/duplicate`).send({ name: 'Copy' });

		expect(response.statusCode).toBe(201);
		expect(response.body).toEqual({
			id: expect.not.stringMatching(id),
			name: 'Copy',
			description: 'Source text',
			periodUnit: 'day',
			maxExecutions: 7,
			projectCount: 0,
			scopes: [],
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
			expect((await agent().get(`${POLICIES}/${id}/projects`)).statusCode).toBe(404);
			expect((await assignProjects(id, [project.id])).statusCode).toBe(404);
			expect((await unassignProjects(id, project.id)).statusCode).toBe(404);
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

describe('Public API /api/v1/execution-limits/policies/:policyId/projects', () => {
	test('assigns, lists and removes projects', async () => {
		const [alpha, bravo, charlie] = await Promise.all([
			createTeamProject('Alpha'),
			createTeamProject('Bravo'),
			createTeamProject('Charlie'),
		]);
		const id = await createPolicy();

		const assigned = await assignProjects(id, [charlie.id, alpha.id, bravo.id, alpha.id]);
		expect(assigned.statusCode).toBe(204);
		expect((await agent().get(`${POLICIES}/${id}`)).body.projectCount).toBe(3);

		const first = await agent().get(`${POLICIES}/${id}/projects`).query({ limit: 2 });
		expect(first.statusCode).toBe(200);
		expect(first.body.data).toEqual([
			{ id: alpha.id, name: 'Alpha' },
			{ id: bravo.id, name: 'Bravo' },
		]);
		const second = await agent()
			.get(`${POLICIES}/${id}/projects`)
			.query({ cursor: first.body.nextCursor });
		expect(second.body).toEqual({ data: [{ id: charlie.id, name: 'Charlie' }], nextCursor: null });

		const removed = await unassignProjects(id, `${alpha.id}, ${charlie.id}`);
		expect(removed.statusCode).toBe(204);
		expect(await policyIdsOf(alpha.id)).toEqual([]);
		expect(await policyIdsOf(bravo.id)).toEqual([id]);
		expect(await policyIdsOf(charlie.id)).toEqual([]);
	});

	test('replaces the policy and the project-specific limits of a project', async () => {
		const [withPolicy, withOwnLimits] = await Promise.all([
			createTeamProject(),
			createTeamProject(),
		]);
		const oldId = await createPolicy();
		const newId = await createPolicy();
		await assignProjects(oldId, [withPolicy.id]);
		await Container.get(ExecutionLimitAssignmentService).setProjectSpecificLimits(
			withOwnLimits.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			{ userId: owner.id, publicApi: 'other' },
		);

		const response = await assignProjects(newId, [withPolicy.id, withOwnLimits.id]);

		expect(response.statusCode).toBe(204);
		expect(await policyIdsOf(withPolicy.id)).toEqual([newId]);
		expect(await policyIdsOf(withOwnLimits.id)).toEqual([newId]);
		expect(await policyTable().countBy({ maxExecutions: 5 })).toBe(0);
	});

	test('keeps a different policy when it removes this one', async () => {
		const project = await createTeamProject();
		const thisId = await createPolicy();
		const otherId = await createPolicy();
		await assignProjects(otherId, [project.id]);

		const response = await unassignProjects(thisId, project.id);

		expect(response.statusCode).toBe(204);
		expect(await policyIdsOf(project.id)).toEqual([otherId]);
	});

	test('fails the full request for an unknown project with 404 and a personal project with 400', async () => {
		const team = await createTeamProject();
		const personal = await getPersonalProject(owner);
		const id = await createPolicy();

		const unknownAssign = await assignProjects(id, [team.id, 'unknown-project']);
		expect(unknownAssign.statusCode).toBe(404);
		const personalAssign = await assignProjects(id, [team.id, personal.id]);
		expect(personalAssign.statusCode).toBe(400);
		expect(await policyIdsOf(team.id)).toEqual([]);

		await assignProjects(id, [team.id]);
		const unknownRemove = await unassignProjects(id, `${team.id},unknown-project`);
		expect(unknownRemove.statusCode).toBe(404);
		const personalRemove = await unassignProjects(id, `${team.id},${personal.id}`);
		expect(personalRemove.statusCode).toBe(400);
		expect(await policyIdsOf(team.id)).toEqual([id]);
	});

	test('rejects more than 100 projects with 400', async () => {
		const id = await createPolicy();
		const projectIds = Array.from({ length: 101 }, (_, i) => `project-${i}`);

		const assign = await assignProjects(id, projectIds);
		expect(assign.statusCode).toBe(400);
		expect(assign.body.message).toContain('at most 100 projects');

		const remove = await unassignProjects(id, projectIds.join(','));
		expect(remove.statusCode).toBe(400);
		expect(remove.body.message).toContain('at most 100 projects');
	});

	test('rejects a request with no project ids with 400', async () => {
		const id = await createPolicy();

		expect((await assignProjects(id, [])).statusCode).toBe(400);
		expect((await agent().delete(`${POLICIES}/${id}/projects`)).statusCode).toBe(400);
	});
});

describe('Public API /api/v1/execution-limits/policies access', () => {
	const policyId = randomUUID();
	const projectId = randomUUID();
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
		{ method: 'get', path: `${POLICIES}/${policyId}/projects`, write: false },
		{
			method: 'post',
			path: `${POLICIES}/${policyId}/projects`,
			write: true,
			body: { projectIds: [projectId] },
		},
		{
			method: 'delete',
			path: `${POLICIES}/${policyId}/projects?projectIds=${projectId}`,
			write: true,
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
		expect((await agent(readOnlyOwner).get(`${POLICIES}/${id}/projects`)).statusCode).toBe(200);
	});
});
