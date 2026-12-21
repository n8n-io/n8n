import {
	ExecutionLimitAssignmentService,
	ExecutionLimitPolicyService,
} from '@n8n/backend-module-execution-limits';
import { createTeamProject, testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { cleanupRolesAndScopes, createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createAdmin, createMember, createOwner, createUser } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['execution-limits'],
	modules: ['execution-limits'],
	enabledFeatures: [LICENSE_FEATURES.EXECUTION_LIMITS],
	quotas: { 'quota:maxTeamProjects': -1 },
});

const POLICIES_PATH = '/execution-limits/policies';

const policyTable = () =>
	Container.get(DataSource).getRepository<{
		id: string;
		name: string | null;
		description?: string | null;
		periodUnit: string;
		maxExecutions: number | null;
	}>('ExecutionLimitPolicy');

let owner: User;
let admin: User;
let member: User;
let readOnlyUser: User;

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
		{ userId: owner.id, loginId: null, publicApi: false },
	);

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
	await policyTable().delete({});
});

afterAll(async () => {
	await testDb.truncate(['User']);
	await cleanupRolesAndScopes();
});

describe('Internal API /rest/execution-limits/policies', () => {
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
		await policyTable().insert({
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
				loginId: null,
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

	test('rejects unauthenticated requests with 401', async () => {
		expect((await testServer.authlessAgent.get(POLICIES_PATH)).statusCode).toBe(401);
	});

	test('allows callers with the global read scope and rejects a member with 403', async () => {
		expect((await testServer.authAgentFor(admin).get(POLICIES_PATH)).statusCode).toBe(200);
		expect((await testServer.authAgentFor(readOnlyUser).get(POLICIES_PATH)).statusCode).toBe(200);
		expect((await testServer.authAgentFor(member).get(POLICIES_PATH)).statusCode).toBe(403);
	});

	test('rejects requests with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.EXECUTION_LIMITS);

		expect((await testServer.authAgentFor(owner).get(POLICIES_PATH)).statusCode).toBe(403);
	});
});
