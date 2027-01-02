import { ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { ExecutionLimitAssignmentService } from '@n8n/backend-module-execution-limits';
import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, IsNull } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ProjectService } from '@/services/project.service.ee';
import { createMemberWithApiKey, createOwnerWithApiKey } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['publicApi'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS, LICENSE_FEATURES.PROJECT_ROLE_ADMIN],
	quotas: { 'quota:maxTeamProjects': -1 },
});

const NEW_PROJECTS = '/execution-limits/scopes/newProjects';
const PERSONAL_PROJECTS = '/execution-limits/scopes/personalProjects';

const policyTable = () =>
	Container.get(DataSource).getRepository<{ id: string; name: string | null }>(
		'ExecutionLimitPolicy',
	);
const auditTable = () =>
	Container.get(DataSource).getRepository<{
		action: string;
		policyId: string;
		projectId: string | null;
		scope: string | null;
		after: unknown;
		updatedBy: string | null;
	}>('ExecutionLimitAudit');
const assignmentTable = () =>
	Container.get(DataSource).getRepository<{ policyId: string; projectId: string }>(
		'ExecutionLimitPolicyAssignment',
	);

const policyIdsOf = async (projectId: string) =>
	(await assignmentTable().findBy({ projectId })).map(({ policyId }) => policyId);

let owner: User;
let member: User;
let unscopedOwner: User;
let readOnlyOwner: User;

const agent = (user: User = owner) => testServer.publicApiAgentFor(user);

const createPolicy = async (
	name = `Policy ${randomUUID()}`,
	description?: string,
): Promise<string> => {
	const response = await agent()
		.post('/execution-limits/policies')
		.send({ name, description, periodUnit: 'month', maxExecutions: 1000 });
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

describe('Public API /api/v1/execution-limits/scopes/:scope', () => {
	test.each([NEW_PROJECTS, PERSONAL_PROJECTS])(
		'returns no policy for %s when it has none',
		async (scopePath) => {
			const response = await agent().get(scopePath);

			expect(response.statusCode).toBe(200);
			expect(response.body).toEqual({ policy: null });
		},
	);

	test.each([NEW_PROJECTS, PERSONAL_PROJECTS])(
		'assigns a named policy to %s, then removes it with DELETE',
		async (scopePath) => {
			const policyId = await createPolicy('Standard');
			const expected = {
				policy: {
					id: policyId,
					name: 'Standard',
					description: null,
					periodUnit: 'month',
					maxExecutions: 1000,
				},
			};

			const assigned = await agent().put(scopePath).send({ policyId });
			expect(assigned.statusCode).toBe(200);
			expect(assigned.body).toEqual(expected);
			expect((await agent().get(scopePath)).body).toEqual(expected);

			const removed = await agent().delete(scopePath);
			expect(removed.statusCode).toBe(204);
			expect(removed.body).toEqual({});
			expect((await agent().get(scopePath)).body).toEqual({ policy: null });
		},
	);

	test.each([NEW_PROJECTS, PERSONAL_PROJECTS])(
		'returns the description of the scope policy for %s',
		async (scopePath) => {
			const policyId = await createPolicy('Described', 'Limit for trials');

			const assigned = await agent().put(scopePath).send({ policyId });

			expect(assigned.statusCode).toBe(200);
			expect(assigned.body.policy.description).toBe('Limit for trials');
			expect((await agent().get(scopePath)).body.policy.description).toBe('Limit for trials');
		},
	);

	test.each([NEW_PROJECTS, PERSONAL_PROJECTS])(
		'returns 204 for %s when it has no policy and records nothing',
		async (scopePath) => {
			const reported: unknown[] = [];
			const listener = (event: unknown) => reported.push(event);
			const eventService = Container.get(EventService);
			eventService.on('execution-limit-policy-assignments-updated', listener);

			try {
				const response = await agent().delete(scopePath);

				expect(response.statusCode).toBe(204);
				expect(reported).toEqual([]);
				expect(await auditTable().count()).toBe(0);
			} finally {
				eventService.off('execution-limit-policy-assignments-updated', listener);
			}
		},
	);

	test('reports a removed scope policy with an unassigned audit row and event', async () => {
		const policyId = await createPolicy();
		expect((await agent().put(NEW_PROJECTS).send({ policyId })).statusCode).toBe(200);
		const reported: unknown[] = [];
		const listener = (event: unknown) => reported.push(event);
		const eventService = Container.get(EventService);
		eventService.on('execution-limit-policy-assignments-updated', listener);

		try {
			expect((await agent().delete(NEW_PROJECTS)).statusCode).toBe(204);

			expect(reported).toEqual([
				{
					userId: owner.id,
					publicApi: 'other',
					action: 'unassigned',
					target: 'newProjects',
					policyId,
					projectCount: null,
				},
			]);
			expect(await auditTable().findBy({ action: 'unassigned' })).toEqual([
				expect.objectContaining({
					policyId,
					projectId: null,
					scope: 'newProjects',
					after: null,
					updatedBy: owner.id,
				}),
			]);
		} finally {
			eventService.off('execution-limit-policy-assignments-updated', listener);
		}
	});

	test('gives the scope policy to a new team project and keeps the policy of an existing project', async () => {
		const existing = await createTeamProject();
		const oldId = await createPolicy();
		const scopeId = await createPolicy();
		await agent()
			.post(`/execution-limits/policies/${oldId}/projects`)
			.send({ projectIds: [existing.id] });

		expect((await agent().put(NEW_PROJECTS).send({ policyId: scopeId })).statusCode).toBe(200);
		const created = await Container.get(ProjectService).createTeamProject(owner, { name: 'New' });

		expect(await policyIdsOf(created.id)).toEqual([scopeId]);
		expect(await policyIdsOf(existing.id)).toEqual([oldId]);
	});

	test.each(['instance', 'unknown'])(
		'rejects the %s scope with 400 on read and write',
		async (scope) => {
			const policyId = await createPolicy();

			expect((await agent().get(`/execution-limits/scopes/${scope}`)).statusCode).toBe(400);
			expect(
				(await agent().put(`/execution-limits/scopes/${scope}`).send({ policyId })).statusCode,
			).toBe(400);
			expect((await agent().delete(`/execution-limits/scopes/${scope}`)).statusCode).toBe(400);
		},
	);

	test('rejects an unknown policy with 404 and keeps the scope policy', async () => {
		const policyId = await createPolicy();
		await agent().put(NEW_PROJECTS).send({ policyId });

		const response = await agent().put(NEW_PROJECTS).send({ policyId: randomUUID() });

		expect(response.statusCode).toBe(404);
		expect((await agent().get(NEW_PROJECTS)).body.policy.id).toBe(policyId);
	});

	test('rejects the project-specific limits of a project with 400', async () => {
		const project = await createTeamProject();
		await Container.get(ExecutionLimitAssignmentService).setProjectSpecificLimits(
			project.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			{ userId: owner.id, publicApi: false },
		);
		const own = await policyTable().findOneByOrFail({ name: IsNull() });

		const response = await agent().put(NEW_PROJECTS).send({ policyId: own.id });

		expect(response.statusCode).toBe(400);
		expect((await agent().get(NEW_PROJECTS)).body.policy).toBeNull();
	});

	test('rejects a null or missing policyId, or unknown fields, with 400', async () => {
		const policyId = await createPolicy();

		expect((await agent().put(NEW_PROJECTS).send({})).statusCode).toBe(400);
		expect((await agent().put(NEW_PROJECTS).send({ policyId: null })).statusCode).toBe(400);
		expect((await agent().put(NEW_PROJECTS).send({ policyId, other: true })).statusCode).toBe(400);
		expect((await agent().get(NEW_PROJECTS)).body).toEqual({ policy: null });
	});
});

describe('Public API /api/v1/execution-limits/scopes/:scope access', () => {
	const routes = [
		{ method: 'get', write: false },
		{ method: 'put', write: true, body: { policyId: randomUUID() } },
		{ method: 'delete', write: true },
	] as const;

	// Valid input, so validation cannot answer before the check under test.
	const call = async (user: User, route: (typeof routes)[number]) => {
		const request = testServer.publicApiAgentFor(user)[route.method](NEW_PROJECTS);
		return 'body' in route ? await request.send(route.body) : await request;
	};

	test.each(routes)('rejects $method without the scope with 403', async (route) => {
		expect((await call(unscopedOwner, route)).statusCode).toBe(403);
		expect((await call(member, route)).statusCode).toBe(403);
		if (route.write) expect((await call(readOnlyOwner, route)).statusCode).toBe(403);
	});

	test.each(routes)('rejects $method with 403 without the licence', async (route) => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await call(owner, route)).statusCode).toBe(403);
	});

	test.each(routes)('returns 503 for $method when the module is not enabled', async (route) => {
		vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockReturnValue(false);

		expect((await call(owner, route)).statusCode).toBe(503);
	});

	test('lets a key with the read scope read', async () => {
		expect((await agent(readOnlyOwner).get(NEW_PROJECTS)).statusCode).toBe(200);
	});
});
