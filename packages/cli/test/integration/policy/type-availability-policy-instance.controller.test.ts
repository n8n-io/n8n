import { EventService } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { NodeLoader } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { TypeAvailabilityPolicyAttachmentRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy-attachment.repository';
import { TypeAvailabilityPolicyScopeRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy-scope.repository';
import { TypeAvailabilityPolicyRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy.repository';
import { createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

const testServer = utils.setupTestServer({
	endpointGroups: ['type-availability-policies'],
	modules: ['type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let member: User;

const OTHER_KIND_RULE = {
	id: 'other-r1',
	action: 'deny' as const,
	selector: { kind: 'name' as const, value: 'other.thing' },
};

beforeAll(async () => {
	owner = await createOwner();
	member = await createMember();

	// `n8n-nodes-base` stands in for an installed package, so its rules save without a warning.
	Container.get(LoadNodesAndCredentials).loaders = {
		'n8n-nodes-base': mock<NodeLoader>({ known: { nodes: {}, credentials: {} } }),
	};
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
});

/**
 * IAM-1141 AC2: a project member attempting to write the instance policy is rejected with
 * 403. This suite is committed before the admin happy-path suite, so the RBAC-denial
 * coverage lands and passes on its own first.
 */
describe('node type availability policy instance controller RBAC', () => {
	test('PUT /node-type-policies/instance rejects a member with 403', async () => {
		const response = await testServer
			.authAgentFor(member)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });

		expect(response.statusCode).toBe(403);
	});

	test.each([
		'/node-type-policies/instance',
		'/node-type-policies/scopes/does-not-exist/attachments',
	])('GET %s rejects a member with 403', async (path) => {
		const response = await testServer.authAgentFor(member).get(path);

		expect(response.statusCode).toBe(403);
	});

	test('POST /node-type-policies/policies rejects a member with 403', async () => {
		const response = await testServer
			.authAgentFor(member)
			.post('/node-type-policies/policies')
			.send({ rules: [] });

		expect(response.statusCode).toBe(403);
	});

	test('GET /node-type-policies/policies rejects a member with 403', async () => {
		const response = await testServer.authAgentFor(member).get('/node-type-policies/policies');

		expect(response.statusCode).toBe(403);
	});

	test('PATCH /node-type-policies/policies/:policyId rejects a member with 403', async () => {
		const response = await testServer
			.authAgentFor(member)
			.patch('/node-type-policies/policies/does-not-exist')
			.send({ rules: [] });

		expect(response.statusCode).toBe(403);
	});

	test('DELETE /node-type-policies/policies/:policyId rejects a member with 403', async () => {
		const response = await testServer
			.authAgentFor(member)
			.delete('/node-type-policies/policies/does-not-exist');

		expect(response.statusCode).toBe(403);
	});

	test('PUT /node-type-policies/scopes/:scopeId/attachments rejects a member with 403', async () => {
		const response = await testServer
			.authAgentFor(member)
			.put('/node-type-policies/scopes/does-not-exist/attachments')
			.send({ attachments: [], version: 0 });

		expect(response.statusCode).toBe(403);
	});

	test('an unauthenticated caller is rejected before the scope check even runs', async () => {
		const response = await testServer.authlessAgent.get('/node-type-policies/instance');

		expect(response.statusCode).toBe(401);
	});

	// `owner` is asserted able to reach the routes (not rejected by scope) in the admin
	// happy-path suite below — kept here only as a smoke check that the fixture itself
	// is wired to a real, scoped user.
	test('an owner is not rejected by the scope check', async () => {
		const response = await testServer.authAgentFor(owner).get('/node-type-policies/instance');

		expect(response.statusCode).toBe(200);
	});
});

describe('node type availability policy instance controller license gating', () => {
	afterEach(() => {
		testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
	});

	test.each([
		'/node-type-policies/instance',
		'/node-type-policies/scopes/does-not-exist/attachments',
	])('GET %s rejects an owner with 403 when the license feature is disabled', async (path) => {
		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		const response = await testServer.authAgentFor(owner).get(path);

		expect(response.statusCode).toBe(403);
	});
});

describe('node type availability policy instance controller admin happy path', () => {
	test('GET attachments returns rules and a version that PUT accepts without a read audit event', async () => {
		const agent = testServer.authAgentFor(owner);
		const rule = { id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } };
		const instance = await agent.put('/node-type-policies/instance').send({
			rules: [rule],
			defaultAction: 'allow',
			version: 0,
		});
		expect(instance.statusCode).toBe(200);
		const path = `/node-type-policies/scopes/${instance.body.data.scopeId}/attachments`;
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

		const read = await agent.get(path);

		expect(read.statusCode).toBe(200);
		expect(read.body.data).toEqual({
			attachments: [{ policyId: expect.any(String), rules: [rule], priority: 0, isFloor: false }],
			version: instance.body.data.version,
		});
		// Route telemetry is emitted on this service too, so only audit events count here.
		expect(emitSpy.mock.calls.filter(([name]) => name !== 'internal-api-invoked')).toEqual([]);
		const updated = await agent
			.put(path)
			.send({ attachments: [], version: read.body.data.version });
		expect(updated.statusCode).toBe(200);
		expect(updated.body.data).toEqual({ attachments: [], version: read.body.data.version + 1 });
		const empty = await agent.get(path);
		expect(empty.body.data).toEqual(updated.body.data);
	});

	test('GET attachments returns 404 for an unknown scope and a credential type scope', async () => {
		const agent = testServer.authAgentFor(owner);
		expect(
			(await agent.get('/node-type-policies/scopes/does-not-exist/attachments')).statusCode,
		).toBe(404);
		const other = await agent.put('/credential-type-policies/instance').send({
			rules: [],
			defaultAction: 'allow',
			version: 0,
		});
		expect(other.statusCode).toBe(200);
		expect(
			(await agent.get(`/node-type-policies/scopes/${other.body.data.scopeId}/attachments`))
				.statusCode,
		).toBe(404);
	});

	test('PUT /instance persists, bumps version, and fires an audit event', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const first = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({
				rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }],
				defaultAction: 'allow',
				version: 0,
			});

		expect(first.statusCode).toBe(200);
		expect(first.body.data.version).toBeGreaterThan(0);
		expect(first.body.data.rules).toEqual([
			{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } },
		]);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({ updatedBy: owner.id, before: null }),
		);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-created',
			expect.objectContaining({ updatedBy: owner.id }),
		);

		const persisted = await testServer.authAgentFor(owner).get('/node-type-policies/instance');
		expect(persisted.body.data.rules).toEqual(first.body.data.rules);
		expect(persisted.body.data.version).toBe(first.body.data.version);

		emitSpy.mockClear();
		const second = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({
				rules: [
					{ id: 'r2', action: 'allow', selector: { kind: 'package', value: 'n8n-nodes-base' } },
				],
				defaultAction: 'deny',
				version: first.body.data.version,
			});

		expect(second.statusCode).toBe(200);
		expect(second.body.data.version).toBeGreaterThan(first.body.data.version);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({ updatedBy: owner.id }),
		);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-updated',
			expect.objectContaining({ updatedBy: owner.id }),
		);
	});

	test('each accepted PUT /instance moves the version by exactly one', async () => {
		const agent = testServer.authAgentFor(owner);
		const rule = (id: string, value: string) => ({
			id,
			action: 'deny' as const,
			selector: { kind: 'name' as const, value },
		});

		const unwritten = await agent.get('/node-type-policies/instance');
		expect(unwritten.body.data.version).toBe(0);

		// Each write sends the version the previous response reported. A client that tracks the
		// version this way must never see a gap, or its next write looks stale to it.
		const created = await agent
			.put('/node-type-policies/instance')
			.send({ rules: [rule('r1', 'a.b')], defaultAction: 'allow', version: 0 });
		expect(created.statusCode).toBe(200);
		expect(created.body.data.version).toBe(1);

		const rulesOnly = await agent.put('/node-type-policies/instance').send({
			rules: [rule('r2', 'c.d')],
			defaultAction: 'allow',
			version: created.body.data.version,
		});
		expect(rulesOnly.statusCode).toBe(200);
		expect(rulesOnly.body.data.version).toBe(2);

		const actionOnly = await agent.put('/node-type-policies/instance').send({
			rules: [rule('r2', 'c.d')],
			defaultAction: 'deny',
			version: rulesOnly.body.data.version,
		});
		expect(actionOnly.statusCode).toBe(200);
		expect(actionOnly.body.data.version).toBe(3);

		const persisted = await agent.get('/node-type-policies/instance');
		expect(persisted.body.data.version).toBe(3);
		expect(persisted.body.data.defaultAction).toBe('deny');
		expect(persisted.body.data.rules).toEqual([rule('r2', 'c.d')]);
	});

	test('a package rule for an uninstalled package saves with a warning, and does not block later writes', async () => {
		const agent = testServer.authAgentFor(owner);
		const missingPackage = {
			id: 'r-mcp',
			action: 'deny' as const,
			selector: { kind: 'package' as const, value: 'n8n-nodes-mcp' },
		};

		const first = await agent
			.put('/node-type-policies/instance')
			.send({ rules: [missingPackage], defaultAction: 'allow', version: 0 });
		expect(first.statusCode).toBe(200);
		expect(first.body.data.warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r-mcp' }]);

		const unrelatedChange = await agent.put('/node-type-policies/instance').send({
			rules: [missingPackage],
			defaultAction: 'deny',
			version: first.body.data.version,
		});
		expect(unrelatedChange.statusCode).toBe(200);
		expect(unrelatedChange.body.data.warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r-mcp' }]);
	});

	test('a name rule whose package is an inherited object key saves with a notLoaded warning', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({
				rules: [
					{
						id: 'r-inherited',
						action: 'allow',
						selector: { kind: 'name', value: 'constructor.fooTool' },
					},
				],
				defaultAction: 'allow',
				version: 0,
			});

		expect(response.statusCode).toBe(200);
		expect(response.body.data.warnings).toEqual([{ kind: 'notLoaded', ruleId: 'r-inherited' }]);
	});

	test('project access returns 404 for a name whose package is an inherited object key', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.get('/node-type-policies/project-access')
			.query({ name: 'constructor.fooTool' });

		expect(response.statusCode).toBe(404);
	});

	test('a PUT /instance that changes the rules and the default action together moves the version by one', async () => {
		const agent = testServer.authAgentFor(owner);

		const first = await agent
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		expect(first.statusCode).toBe(200);

		const both = await agent.put('/node-type-policies/instance').send({
			rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }],
			defaultAction: 'deny',
			version: first.body.data.version,
		});

		expect(both.statusCode).toBe(200);
		expect(both.body.data.version).toBe(first.body.data.version + 1);
	});

	test('a PUT /instance that changes nothing still moves the version by one', async () => {
		const agent = testServer.authAgentFor(owner);
		const body = {
			rules: [
				{ id: 'r1', action: 'deny' as const, selector: { kind: 'name' as const, value: 'a.b' } },
			],
			defaultAction: 'allow' as const,
		};

		const first = await agent.put('/node-type-policies/instance').send({ ...body, version: 0 });
		expect(first.statusCode).toBe(200);

		const repeat = await agent
			.put('/node-type-policies/instance')
			.send({ ...body, version: first.body.data.version });

		expect(repeat.statusCode).toBe(200);
		expect(repeat.body.data.version).toBe(first.body.data.version + 1);
	});

	test('PUT /instance with a stale version returns 409', async () => {
		const first = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		expect(first.statusCode).toBe(200);

		const stale = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(stale.statusCode).toBe(409);
	});

	test('policy document CRUD persists', async () => {
		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }] });

		expect(created.statusCode).toBe(200);
		const policyId = created.body.data.policy.id;

		const fetched = await testServer
			.authAgentFor(owner)
			.get(`/node-type-policies/policies/${policyId}`);
		expect(fetched.statusCode).toBe(200);
		expect(fetched.body.data.rules).toHaveLength(1);

		const updated = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${policyId}`)
			.send({ rules: [], version: 1 });
		expect(updated.statusCode).toBe(200);
		expect(updated.body.data.policy.version).toBe(2);

		const deleted = await testServer
			.authAgentFor(owner)
			.delete(`/node-type-policies/policies/${policyId}`);
		expect(deleted.statusCode).toBe(200);

		const missing = await testServer
			.authAgentFor(owner)
			.get(`/node-type-policies/policies/${policyId}`);
		expect(missing.statusCode).toBe(404);
	});

	test('a document of another kind is not reachable by id, and survives untouched', async () => {
		const policyRepo = Container.get(TypeAvailabilityPolicyRepository);
		const other = await policyRepo.createPolicy(
			{ kind: 'other-kind', rules: [OTHER_KIND_RULE], updatedBy: owner.id },
			{},
		);
		const agent = testServer.authAgentFor(owner);

		const fetched = await agent.get(`/node-type-policies/policies/${other.id}`);
		expect(fetched.statusCode).toBe(404);

		const updated = await agent
			.patch(`/node-type-policies/policies/${other.id}`)
			.send({ rules: [], version: other.version });
		expect(updated.statusCode).toBe(404);

		const deleted = await agent.delete(`/node-type-policies/policies/${other.id}`);
		expect(deleted.statusCode).toBe(404);

		const list = await agent.get('/node-type-policies/policies');
		expect(list.body.data).toEqual([]);

		expect(await policyRepo.findByIdAndKind(other.id, 'other-kind', {})).toMatchObject({
			kind: 'other-kind',
			rules: [OTHER_KIND_RULE],
			version: other.version,
		});
	});

	test('PUT /scopes/:scopeId/attachments refuses a document of another kind', async () => {
		const agent = testServer.authAgentFor(owner);
		const instance = await agent
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		const other = await Container.get(TypeAvailabilityPolicyRepository).createPolicy(
			{ kind: 'other-kind', rules: [OTHER_KIND_RULE], updatedBy: owner.id },
			{},
		);

		const response = await agent
			.put(`/node-type-policies/scopes/${instance.body.data.scopeId}/attachments`)
			.send({
				attachments: [{ policyId: other.id, priority: 0, isFloor: false }],
				version: instance.body.data.version,
			});

		expect(response.statusCode).toBe(400);
	});

	/**
	 * `assertAttachableToScope` only compares an attached document's kind to the scope's, so an
	 * empty attachment list would sail past it — this proves the scope lookup itself is
	 * kind-scoped, closing the gap a `credentialTypePolicy:manage`-only caller could otherwise
	 * use to clear or rewrite a node-types scope's attachments by guessing its scope id.
	 */
	test('PUT /scopes/:scopeId/attachments refuses a scope of another kind, even with no attachments', async () => {
		const { scope: otherScope } = await Container.get(
			TypeAvailabilityPolicyScopeRepository,
		).createScopeIfAbsent(
			{ kind: 'other-kind', projectId: null, defaultAction: 'allow', updatedBy: owner.id },
			{},
		);

		const response = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${otherScope.id}/attachments`)
			.send({ attachments: [], version: otherScope.version });

		expect(response.statusCode).toBe(404);
	});

	test('PATCH /policies/:policyId with a stale version returns 409 and writes nothing', async () => {
		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [] });
		const policyId = created.body.data.policy.id;

		const first = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${policyId}`)
			.send({
				rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }],
				version: 1,
			});
		expect(first.statusCode).toBe(200);
		expect(first.body.data.policy.version).toBe(2);

		const stale = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${policyId}`)
			.send({ rules: [], version: 1 });
		expect(stale.statusCode).toBe(409);

		const fetched = await testServer
			.authAgentFor(owner)
			.get(`/node-type-policies/policies/${policyId}`);
		expect(fetched.body.data.version).toBe(2);
		expect(fetched.body.data.rules).toHaveLength(1);
	});

	test('PATCH /policies/:policyId without a version is rejected with 400', async () => {
		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [] });
		const policyId = created.body.data.policy.id;

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${policyId}`)
			.send({ rules: [] });

		expect(response.statusCode).toBe(400);
	});

	test('PATCH on an attached document bumps the instance scope version', async () => {
		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		expect(instancePut.statusCode).toBe(200);
		const versionBefore = instancePut.body.data.version;

		const documents = await testServer.authAgentFor(owner).get('/node-type-policies/policies');
		expect(documents.body.data).toHaveLength(1);
		const document = documents.body.data[0];

		const patched = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${document.id}`)
			.send({
				rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }],
				version: document.version,
			});
		expect(patched.statusCode).toBe(200);

		const instance = await testServer.authAgentFor(owner).get('/node-type-policies/instance');
		expect(instance.body.data.version).toBeGreaterThan(versionBefore);
		expect(instance.body.data.rules).toEqual([
			{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } },
		]);

		// Repeating the same rules is a no-op for the document, so the scope stays put too.
		const repeated = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${document.id}`)
			.send({
				rules: [{ id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } }],
				version: patched.body.data.policy.version,
			});
		expect(repeated.statusCode).toBe(200);
		const instanceAfterNoop = await testServer
			.authAgentFor(owner)
			.get('/node-type-policies/instance');
		expect(instanceAfterNoop.body.data.version).toBe(instance.body.data.version);
	});

	test('DELETE /policies/:policyId on an attached policy returns 409, not a raw SQL error', async () => {
		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [] });
		const policyId = created.body.data.policy.id;

		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		const scopeId = instancePut.body.data.scopeId;

		await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [{ policyId, priority: 5, isFloor: false }],
				version: instancePut.body.data.version,
			});

		const response = await testServer
			.authAgentFor(owner)
			.delete(`/node-type-policies/policies/${policyId}`);

		expect(response.statusCode).toBe(409);
	});

	test('PUT /scopes/:scopeId/attachments with a stale version returns 409 and writes nothing', async () => {
		const agent = testServer.authAgentFor(owner);
		const instance = await agent
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		expect(instance.statusCode).toBe(200);

		const read = await agent.get('/node-type-policies/instance');
		expect(read.statusCode).toBe(200);
		const { scopeId, version } = read.body.data;
		const rule = {
			id: 'r1',
			action: 'deny',
			selector: { kind: 'name', value: 'n8n-nodes-base.slack' },
		};
		const policy = await agent.post('/node-type-policies/policies').send({ rules: [rule] });
		expect(policy.statusCode).toBe(200);
		const attachment = { policyId: policy.body.data.policy.id, priority: 0, isFloor: false };

		const first = await agent
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({ attachments: [attachment], version });
		expect(first.statusCode).toBe(200);
		expect(first.body.data.version).toBe(version + 1);
		expect(first.body.data.attachments).toEqual([{ ...attachment, rules: [rule] }]);

		const stale = await agent
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({ attachments: [], version });

		expect(stale.statusCode).toBe(409);
		const persisted = await agent.get('/node-type-policies/instance');
		expect(persisted.statusCode).toBe(200);
		expect(persisted.body.data.version).toBe(first.body.data.version);
		expect(persisted.body.data.rules).toEqual([rule]);
		const attachments = await Container.get(
			TypeAvailabilityPolicyAttachmentRepository,
		).listAttachmentsForScope(scopeId, {});
		expect(attachments).toEqual([{ ...attachment, rules: [rule] }]);
	});

	test('PUT /scopes/:scopeId/attachments persists and fires an audit event', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow', version: 0 });
		const scopeId = instancePut.body.data.scopeId;

		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [] });
		const policyId = created.body.data.policy.id;

		emitSpy.mockClear();
		const response = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [{ policyId, priority: 1, isFloor: false }],
				version: instancePut.body.data.version,
			});

		expect(response.statusCode).toBe(200);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-attachments-updated',
			expect.objectContaining({ updatedBy: owner.id, scopeId }),
		);
	});
});
