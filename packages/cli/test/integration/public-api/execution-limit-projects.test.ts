import { ModuleRegistry } from '@n8n/backend-common';
import { createTeamProject, getPersonalProject, testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createMemberWithApiKey, createOwnerWithApiKey } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const testServer = utils.setupTestServer({
	endpointGroups: [publicApiEndpoints],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS, LICENSE_FEATURES.PROJECT_ROLE_ADMIN],
	quotas: { 'quota:maxTeamProjects': -1 },
});

const POLICIES = '/execution-limits/policies';
const projectPath = (projectId: string) => `/execution-limits/projects/${projectId}`;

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

const policyIdsOf = async (projectId: string) =>
	(await assignmentTable().findBy({ projectId })).map(({ policyId }) => policyId);

let owner: User;
let member: User;
let unscopedOwner: User;
let readOnlyOwner: User;

const agent = (user: User = owner) => testServer.publicApiAgentFor(user);

const putLimit = async (projectId: string, body: Record<string, unknown>) =>
	await agent().put(projectPath(projectId)).send(body);

const createPolicy = async (body: Record<string, unknown> = {}): Promise<string> => {
	const response = await agent()
		.post(POLICIES)
		.send({ name: `Policy ${randomUUID()}`, periodUnit: 'month', maxExecutions: 1000, ...body });
	expect(response.statusCode).toBe(201);
	return response.body.id as string;
};

const assignPolicy = async (policyId: string, projectId: string) => {
	const response = await agent()
		.post(`${POLICIES}/${policyId}/projects`)
		.send({
			projectIds: [projectId],
		});
	expect(response.statusCode).toBe(204);
};

const none = {
	source: 'none',
	policyId: null,
	policyName: null,
	periodUnit: null,
	maxExecutions: null,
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

describe('Public API /api/v1/execution-limits/projects/:projectId', () => {
	test('reads source none for a new team project', async () => {
		const project = await createTeamProject();

		const response = await agent().get(projectPath(project.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual(none);
	});

	test('sets the limits of a project and reads them back', async () => {
		const project = await createTeamProject();

		const put = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'week',
			maxExecutions: 500,
		});

		const expected = {
			source: 'project',
			policyId: null,
			policyName: null,
			periodUnit: 'week',
			maxExecutions: 500,
		};
		expect(put.statusCode).toBe(200);
		expect(put.body).toEqual(expected);
		const read = await agent().get(projectPath(project.id));
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual(expected);
	});

	test('keeps the last write when a project is set twice', async () => {
		const project = await createTeamProject();
		await putLimit(project.id, { source: 'project', periodUnit: 'week', maxExecutions: 500 });

		const second = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'day',
			maxExecutions: 7,
		});

		expect(second.statusCode).toBe(200);
		const read = await agent().get(projectPath(project.id));
		expect(read.body).toMatchObject({ source: 'project', periodUnit: 'day', maxExecutions: 7 });
		expect(await policyIdsOf(project.id)).toHaveLength(1);
	});

	test('accepts a null maximum', async () => {
		const project = await createTeamProject();

		const put = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'month',
			maxExecutions: null,
		});

		expect(put.statusCode).toBe(200);
		expect(put.body).toMatchObject({ source: 'project', periodUnit: 'month', maxExecutions: null });
		const read = await agent().get(projectPath(project.id));
		expect(read.body).toMatchObject({ source: 'project', maxExecutions: null });
	});

	test('reads source policy with the id and name of a named policy', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard', periodUnit: 'day', maxExecutions: 9 });
		await assignPolicy(id, project.id);

		const response = await agent().get(projectPath(project.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			source: 'policy',
			policyId: id,
			policyName: 'Standard',
			periodUnit: 'day',
			maxExecutions: 9,
		});
	});

	test('replaces a named policy on put and keeps the policy itself', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard' });
		await assignPolicy(id, project.id);

		const put = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'week',
			maxExecutions: 5,
		});

		expect(put.statusCode).toBe(200);
		expect(put.body.source).toBe('project');
		expect((await agent().get(projectPath(project.id))).body).toMatchObject({
			source: 'project',
			periodUnit: 'week',
			maxExecutions: 5,
		});
		const policy = await agent().get(`${POLICIES}/${id}`);
		expect(policy.statusCode).toBe(200);
		expect(policy.body.name).toBe('Standard');
		expect(policy.body.projectCount).toBe(0);
	});

	test('removes the limits of a project with 204 and reads none after', async () => {
		const project = await createTeamProject();
		await putLimit(project.id, { source: 'project', periodUnit: 'week', maxExecutions: 5 });

		const response = await agent().delete(projectPath(project.id));

		expect(response.statusCode).toBe(204);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
		expect(await policyTable().count()).toBe(0);
	});

	test('answers 204 when it removes the limits of a project twice', async () => {
		const project = await createTeamProject();
		await putLimit(project.id, { source: 'project', periodUnit: 'week', maxExecutions: 5 });

		expect((await agent().delete(projectPath(project.id))).statusCode).toBe(204);
		expect((await agent().delete(projectPath(project.id))).statusCode).toBe(204);
	});

	test('removes the named policy of a project and keeps the policy itself', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard' });
		await assignPolicy(id, project.id);

		const response = await agent().delete(projectPath(project.id));

		expect(response.statusCode).toBe(204);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
		const policy = await agent().get(`${POLICIES}/${id}`);
		expect(policy.statusCode).toBe(200);
		expect(policy.body).toMatchObject({ name: 'Standard', projectCount: 0 });
	});

	test('removes the project limits and the named policy together', async () => {
		const project = await createTeamProject();
		const id = await createPolicy();
		const ownId = randomUUID();
		await policyTable().insert({ id: ownId, name: null, periodUnit: 'week', maxExecutions: 1 });
		await assignmentTable().insert([
			{ policyId: id, projectId: project.id },
			{ policyId: ownId, projectId: project.id },
		]);

		expect((await agent().delete(projectPath(project.id))).statusCode).toBe(204);

		expect(await policyIdsOf(project.id)).toEqual([]);
		expect(await policyTable().existsBy({ id: ownId })).toBe(false);
		expect(await policyTable().existsBy({ id })).toBe(true);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
	});

	test('leaves other projects of the same policy as they are when it deletes one', async () => {
		const [target, other] = [await createTeamProject(), await createTeamProject()];
		const id = await createPolicy();
		await assignPolicy(id, target.id);
		await assignPolicy(id, other.id);

		await agent().delete(projectPath(target.id));

		expect(await policyIdsOf(other.id)).toEqual([id]);
		expect((await agent().get(`${POLICIES}/${id}`)).body.projectCount).toBe(1);
	});

	test('returns 404 for an unknown project on every route', async () => {
		const unknown = 'unknown-project';

		expect((await agent().get(projectPath(unknown))).statusCode).toBe(404);
		expect(
			(await putLimit(unknown, { source: 'project', periodUnit: 'month', maxExecutions: 1 }))
				.statusCode,
		).toBe(404);
		expect((await agent().delete(projectPath(unknown))).statusCode).toBe(404);
		expect(await policyTable().count()).toBe(0);
	});

	test('reads source none for a personal project when the personalProjects scope has no policy', async () => {
		const personal = await getPersonalProject(owner);

		const response = await agent().get(projectPath(personal.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual(none);
	});

	test('reads the personalProjects policy for a personal project', async () => {
		const personal = await getPersonalProject(owner);
		const policyId = await createPolicy({ name: 'Personal cap', maxExecutions: 25 });
		const scope = await agent().put('/execution-limits/scopes/personalProjects').send({ policyId });
		expect(scope.statusCode).toBe(200);

		const response = await agent().get(projectPath(personal.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			source: 'policy',
			policyId,
			policyName: 'Personal cap',
			periodUnit: 'month',
			maxExecutions: 25,
		});
	});

	test('returns 400 for a personal project on PUT and DELETE', async () => {
		const personal = await getPersonalProject(owner);

		expect(
			(await putLimit(personal.id, { source: 'project', periodUnit: 'month', maxExecutions: 1 }))
				.statusCode,
		).toBe(400);
		expect((await agent().delete(projectPath(personal.id))).statusCode).toBe(400);
		expect(await policyTable().count()).toBe(0);
	});

	test('rejects a maximum above the instance limit with 400 and changes nothing', async () => {
		const project = await createTeamProject();
		const instance = await agent()
			.put('/execution-limits/instance')
			.send({ periodUnit: 'month', maxExecutions: 100 });
		expect(instance.statusCode).toBe(200);
		await putLimit(project.id, { source: 'project', periodUnit: 'month', maxExecutions: 50 });

		const response = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'month',
			maxExecutions: 101,
		});

		expect(response.statusCode).toBe(400);
		expect((await agent().get(projectPath(project.id))).body).toMatchObject({
			source: 'project',
			periodUnit: 'month',
			maxExecutions: 50,
		});
	});

	test('does not change a project with no limits when the maximum is above the instance limit', async () => {
		const project = await createTeamProject();
		await agent()
			.put('/execution-limits/instance')
			.send({ periodUnit: 'month', maxExecutions: 100 });

		const response = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'month',
			maxExecutions: 101,
		});

		expect(response.statusCode).toBe(400);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
		// The only policy is the instance policy that the instance limit write made.
		expect(await policyTable().count()).toBe(1);
	});

	test.each([
		['an unknown field', { source: 'project', periodUnit: 'month', maxExecutions: 1, extra: true }],
		['a missing period', { source: 'project', maxExecutions: 1 }],
		['a maximum of 0', { source: 'project', periodUnit: 'month', maxExecutions: 0 }],
		['an unknown period', { source: 'project', periodUnit: 'year', maxExecutions: 1 }],
	])('rejects a put with %s with 400', async (_, body) => {
		const project = await createTeamProject();

		expect((await putLimit(project.id, body)).statusCode).toBe(400);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
	});
});

describe('Public API PUT /api/v1/execution-limits/projects/:projectId with source policy', () => {
	test('gives the project the named policy', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard', periodUnit: 'day', maxExecutions: 9 });

		const put = await putLimit(project.id, { source: 'policy', policyId: id });

		const expected = {
			source: 'policy',
			policyId: id,
			policyName: 'Standard',
			periodUnit: 'day',
			maxExecutions: 9,
		};
		expect(put.statusCode).toBe(200);
		expect(put.body).toEqual(expected);
		expect((await agent().get(projectPath(project.id))).body).toEqual(expected);
		expect((await agent().get(`${POLICIES}/${id}`)).body.projectCount).toBe(1);
	});

	test('replaces the project limits and deletes their policy row', async () => {
		const project = await createTeamProject();
		await putLimit(project.id, { source: 'project', periodUnit: 'week', maxExecutions: 5 });
		const id = await createPolicy({ name: 'Standard' });

		const put = await putLimit(project.id, { source: 'policy', policyId: id });

		expect(put.statusCode).toBe(200);
		expect(put.body).toMatchObject({ source: 'policy', policyId: id });
		expect(await policyIdsOf(project.id)).toEqual([id]);
		expect(await policyTable().countBy({ maxExecutions: 5 })).toBe(0);
	});

	test('replaces another named policy and keeps that policy', async () => {
		const project = await createTeamProject();
		const oldId = await createPolicy({ name: 'Old' });
		const newId = await createPolicy({ name: 'New' });
		await assignPolicy(oldId, project.id);

		const put = await putLimit(project.id, { source: 'policy', policyId: newId });

		expect(put.statusCode).toBe(200);
		expect(put.body).toMatchObject({ policyId: newId, policyName: 'New' });
		expect(await policyIdsOf(project.id)).toEqual([newId]);
		expect((await agent().get(`${POLICIES}/${oldId}`)).body.projectCount).toBe(0);
	});

	test('replaces a named policy with project limits and back', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard' });

		await putLimit(project.id, { source: 'policy', policyId: id });
		const own = await putLimit(project.id, {
			source: 'project',
			periodUnit: 'week',
			maxExecutions: 3,
		});
		const back = await putLimit(project.id, { source: 'policy', policyId: id });

		expect(own.body.source).toBe('project');
		expect(back.body).toMatchObject({ source: 'policy', policyId: id });
		expect(await policyIdsOf(project.id)).toEqual([id]);
	});

	test('finds the policy by its id in upper case', async () => {
		const project = await createTeamProject();
		const id = await createPolicy({ name: 'Standard' });

		const put = await putLimit(project.id, { source: 'policy', policyId: id.toUpperCase() });

		expect(put.statusCode).toBe(200);
		expect(put.body).toMatchObject({ source: 'policy', policyId: id, policyName: 'Standard' });
	});

	test('returns 400 for a policy id that is not a uuid', async () => {
		const project = await createTeamProject();

		const put = await putLimit(project.id, { source: 'policy', policyId: 'not-a-uuid' });

		expect(put.statusCode).toBe(400);
	});

	test('returns 404 for an unknown policy and changes nothing', async () => {
		const project = await createTeamProject();
		await putLimit(project.id, { source: 'project', periodUnit: 'week', maxExecutions: 5 });

		const put = await putLimit(project.id, { source: 'policy', policyId: randomUUID() });

		expect(put.statusCode).toBe(404);
		expect((await agent().get(projectPath(project.id))).body).toMatchObject({
			source: 'project',
			maxExecutions: 5,
		});
	});

	test('returns 404 for the id of a project-specific policy', async () => {
		const [source, target] = [await createTeamProject(), await createTeamProject()];
		await putLimit(source.id, { source: 'project', periodUnit: 'week', maxExecutions: 5 });
		const [ownId] = await policyIdsOf(source.id);

		const put = await putLimit(target.id, { source: 'policy', policyId: ownId });

		expect(put.statusCode).toBe(404);
		expect((await agent().get(projectPath(target.id))).body).toEqual(none);
		expect(await policyIdsOf(source.id)).toEqual([ownId]);
	});

	test('returns 400 for a personal project', async () => {
		const personal = await getPersonalProject(owner);
		const id = await createPolicy();

		const put = await putLimit(personal.id, { source: 'policy', policyId: id });

		expect(put.statusCode).toBe(400);
		expect(await policyIdsOf(personal.id)).toEqual([]);
	});

	test('returns 404 for an unknown project', async () => {
		const id = await createPolicy();

		expect((await putLimit('unknown-project', { source: 'policy', policyId: id })).statusCode).toBe(
			404,
		);
	});
});

describe('Public API PUT /api/v1/execution-limits/projects/:projectId body combinations', () => {
	const policyId = randomUUID();

	test.each([
		['policy with limits', { source: 'policy', policyId, periodUnit: 'month', maxExecutions: 1 }],
		['policy with only a period', { source: 'policy', policyId, periodUnit: 'month' }],
		['policy with a null maximum', { source: 'policy', policyId, maxExecutions: null }],
		['policy without a policy id', { source: 'policy' }],
		['policy with an id that is not a UUID', { source: 'policy', policyId: 'not-a-uuid' }],
		[
			'project with a policy id',
			{ source: 'project', policyId, periodUnit: 'month', maxExecutions: 1 },
		],
		['project without a maximum', { source: 'project', periodUnit: 'month' }],
		['project without a period', { source: 'project', maxExecutions: 1 }],
		['no source', { periodUnit: 'month', maxExecutions: 1 }],
		['an unknown source', { source: 'none' }],
		['an empty body', {}],
	])('rejects %s with 400 and changes nothing', async (_, body) => {
		const project = await createTeamProject();

		expect((await putLimit(project.id, body)).statusCode).toBe(400);
		expect((await agent().get(projectPath(project.id))).body).toEqual(none);
		expect(await policyTable().count()).toBe(0);
	});
});

describe('Public API /api/v1/execution-limits/projects/:projectId access', () => {
	const projectId = randomUUID();
	const routes = [
		{ method: 'get', write: false },
		{
			method: 'put',
			write: true,
			body: { source: 'project', periodUnit: 'month', maxExecutions: 10 },
		},
		{ method: 'delete', write: true },
	] as const;

	// Valid input, so validation cannot answer before the check under test.
	const call = async (user: User, route: (typeof routes)[number]) => {
		const request = testServer.publicApiAgentFor(user)[route.method](projectPath(projectId));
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
		const project = await createTeamProject();

		const response = await agent(readOnlyOwner).get(projectPath(project.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual(none);
	});
});
