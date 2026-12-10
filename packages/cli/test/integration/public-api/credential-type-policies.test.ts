import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { TypeAvailabilityPolicyRepository } from '@/modules/type-availability-policies/database/repositories/type-availability-policy.repository';
import { createMemberWithApiKey, createOwnerWithApiKey } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

const testServer = utils.setupTestServer({
	endpointGroups: [publicApiEndpoints],
	modules: ['type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let unscopedOwner: User;
let projectAdmin: User;
let projectEditor: User;
let otherProjectAdmin: User;
let project: Project;
let otherProject: Project;

const projectRoute = (projectId: string) => `/credential-type-policies/projects/${projectId}`;

const ALLOW_ALL = { rules: [], defaultAction: 'allow', version: 0 };
const DENY_RULE = { id: 'r1', action: 'deny', selector: { kind: 'name', value: 'slackApi' } };
const DELEGATE_RULE = {
	id: 'r2',
	action: 'delegate',
	selector: { kind: 'name', value: 'slackApi' },
};
const OTHER_KIND_RULE = {
	id: 'other-r1',
	action: 'deny' as const,
	selector: { kind: 'name' as const, value: 'other.thing' },
};

const EFFECTIVE_KEYS = ['scopeId', 'rules', 'defaultAction', 'version', 'warnings'];
const DOCUMENT_KEYS = ['id', 'kind', 'rules', 'version', 'updatedBy', 'createdAt', 'updatedAt'];

beforeAll(async () => {
	owner = await createOwnerWithApiKey();
	unscopedOwner = await createOwnerWithApiKey({ scopes: ['tag:list'] });
	projectAdmin = await createMemberWithApiKey({ scopes: ['credentialTypePolicy:manage'] });
	projectEditor = await createMemberWithApiKey({ scopes: ['credentialTypePolicy:manage'] });
	otherProjectAdmin = await createMemberWithApiKey({ scopes: ['credentialTypePolicy:manage'] });

	project = await createTeamProject('Policy project', projectAdmin);
	otherProject = await createTeamProject('Other project', otherProjectAdmin);
	await linkUserToProject(projectEditor, project, 'project:editor');
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
});

// Fixture rules name `slackApi`; without it loaded, every write would also warn `notLoaded`.
beforeEach(() => {
	vi.spyOn(Container.get(LoadNodesAndCredentials), 'knownCredentials', 'get').mockReturnValue({
		slackApi: { className: '', sourcePath: '' },
	});
});

/**
 * Least privilege first: the API-key scope check and the RBAC check are independent, so a key
 * that lacks the scope and a key whose user lacks the RBAC grant are both rejected with 403.
 */
describe('credential type policies public API authorization', () => {
	test('an unauthenticated caller is rejected with 401', async () => {
		const response = await testServer
			.publicApiAgentWithoutApiKey()
			.get('/credential-type-policies/instance');

		expect(response.statusCode).toBe(401);
	});

	test.each([
		['GET', '/credential-type-policies/instance'],
		['PUT', '/credential-type-policies/instance'],
		['GET', '/credential-type-policies/policies'],
		['POST', '/credential-type-policies/policies'],
		['GET', '/credential-type-policies/policies/does-not-exist'],
		['PUT', '/credential-type-policies/policies/does-not-exist'],
		['DELETE', '/credential-type-policies/policies/does-not-exist'],
		['GET', '/credential-type-policies/scopes/does-not-exist/attachments'],
		['PUT', '/credential-type-policies/scopes/does-not-exist/attachments'],
	])('%s %s rejects an owner key without the scope with 403', async (method, path) => {
		const agent = testServer.publicApiAgentFor(unscopedOwner);
		const response = await (method === 'GET'
			? agent.get(path)
			: method === 'POST'
				? agent.post(path).send({})
				: method === 'PUT'
					? agent
							.put(path)
							.send(path.endsWith('/attachments') ? { attachments: [], version: 0 } : {})
					: agent.delete(path));

		expect(response.statusCode).toBe(403);
	});

	test('GET/PUT on a project rejects an owner key without the scope with 403', async () => {
		const agent = testServer.publicApiAgentFor(unscopedOwner);

		expect((await agent.get(projectRoute(project.id))).statusCode).toBe(403);
		expect((await agent.put(projectRoute(project.id)).send(ALLOW_ALL)).statusCode).toBe(403);
	});

	test.each([
		['GET', '/credential-type-policies/instance'],
		['PUT', '/credential-type-policies/instance'],
		['GET', '/credential-type-policies/policies'],
		['POST', '/credential-type-policies/policies'],
		['GET', '/credential-type-policies/policies/does-not-exist'],
		['PUT', '/credential-type-policies/policies/does-not-exist'],
		['DELETE', '/credential-type-policies/policies/does-not-exist'],
		['GET', '/credential-type-policies/scopes/does-not-exist/attachments'],
		['PUT', '/credential-type-policies/scopes/does-not-exist/attachments'],
	])(
		'%s %s rejects a project admin with 403 (instance routes are global-only)',
		async (method, path) => {
			const agent = testServer.publicApiAgentFor(projectAdmin);
			const response = await (method === 'GET'
				? agent.get(path)
				: method === 'POST'
					? agent.post(path).send({})
					: method === 'PUT'
						? agent
								.put(path)
								.send(path.endsWith('/attachments') ? { attachments: [], version: 0 } : {})
						: agent.delete(path));

			expect(response.statusCode).toBe(403);
		},
	);

	test('GET/PUT on a project rejects a project editor with 403', async () => {
		const agent = testServer.publicApiAgentFor(projectEditor);

		expect((await agent.get(projectRoute(project.id))).statusCode).toBe(403);
		expect((await agent.put(projectRoute(project.id)).send(ALLOW_ALL)).statusCode).toBe(403);
	});

	test('PUT on a project rejects the admin of another project with 403 and writes nothing', async () => {
		const response = await testServer
			.publicApiAgentFor(otherProjectAdmin)
			.put(projectRoute(project.id))
			.send({ ...ALLOW_ALL, defaultAction: 'deny' });

		expect(response.statusCode).toBe(403);

		const unchanged = await testServer
			.publicApiAgentFor(projectAdmin)
			.get(projectRoute(project.id));
		expect(unchanged.body.version).toBe(0);
	});

	test('the admin of the project and an instance owner are not rejected by the scope check', async () => {
		expect(
			(await testServer.publicApiAgentFor(projectAdmin).get(projectRoute(project.id))).statusCode,
		).toBe(200);
		expect(
			(await testServer.publicApiAgentFor(owner).get(projectRoute(project.id))).statusCode,
		).toBe(200);
	});
});

describe('credential type policies public API license gating', () => {
	afterEach(() => {
		testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
	});

	test.each([
		'/credential-type-policies/instance',
		'/credential-type-policies/scopes/does-not-exist/attachments',
	])('GET %s rejects an owner with 403 when the license feature is disabled', async (path) => {
		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		const instance = await testServer.publicApiAgentFor(owner).get(path);
		expect(instance.statusCode).toBe(403);

		const projectPolicy = await testServer
			.publicApiAgentFor(projectAdmin)
			.get(projectRoute(project.id));
		expect(projectPolicy.statusCode).toBe(403);
	});
});

describe('credential type policies public API instance scope', () => {
	test('GET on an unconfigured instance reports allow-all at version 0', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.get('/credential-type-policies/instance');

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			scopeId: null,
			rules: [],
			defaultAction: 'allow',
			version: 0,
			warnings: [],
		});
	});

	test('PUT persists, bumps version, and fires the same audit events as the internal controller', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const first = await testServer
			.publicApiAgentFor(owner)
			.put('/credential-type-policies/instance')
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });

		expect(first.statusCode).toBe(200);
		expect(Object.keys(first.body).sort()).toEqual([...EFFECTIVE_KEYS].sort());
		expect(first.body.version).toBeGreaterThan(0);
		expect(first.body.rules).toEqual([DENY_RULE]);
		expect(first.body.warnings).toEqual([]);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({
				updatedBy: owner.id,
				projectId: null,
				before: null,
				kind: 'credential-types',
			}),
		);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-created',
			expect.objectContaining({ updatedBy: owner.id, kind: 'credential-types' }),
		);

		const persisted = await testServer
			.publicApiAgentFor(owner)
			.get('/credential-type-policies/instance');
		expect(Object.keys(persisted.body).sort()).toEqual([...EFFECTIVE_KEYS].sort());
		expect(persisted.body.rules).toEqual(first.body.rules);
		expect(persisted.body.version).toBe(first.body.version);

		emitSpy.mockClear();
		const second = await testServer
			.publicApiAgentFor(owner)
			.put('/credential-type-policies/instance')
			.send({ rules: [], defaultAction: 'deny', version: first.body.version });

		expect(second.statusCode).toBe(200);
		expect(second.body.version).toBeGreaterThan(first.body.version);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-updated',
			expect.objectContaining({ updatedBy: owner.id, kind: 'credential-types' }),
		);
	});

	test('a GET body round-trips as a PUT body', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		await agent
			.put('/credential-type-policies/instance')
			.send({ rules: [DENY_RULE], defaultAction: 'deny', version: 0 });

		const current = await agent.get('/credential-type-policies/instance');
		const response = await agent.put('/credential-type-policies/instance').send(current.body);

		expect(response.statusCode).toBe(200);
		expect(response.body.rules).toEqual([DENY_RULE]);
	});

	test('PUT with a stale version returns 409', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		expect((await agent.put('/credential-type-policies/instance').send(ALLOW_ALL)).statusCode).toBe(
			200,
		);

		const stale = await agent
			.put('/credential-type-policies/instance')
			.send({ ...ALLOW_ALL, defaultAction: 'deny' });

		expect(stale.statusCode).toBe(409);
	});

	test('PUT applies the same validation as the internal controller', async () => {
		const agent = testServer.publicApiAgentFor(owner);

		const duplicateIds = await agent.put('/credential-type-policies/instance').send({
			rules: [DENY_RULE, { ...DENY_RULE, action: 'allow' }],
			defaultAction: 'allow',
			version: 0,
		});
		expect(duplicateIds.statusCode).toBe(400);

		const unknownAction = await agent
			.put('/credential-type-policies/instance')
			.send({ rules: [{ ...DENY_RULE, action: 'block' }], defaultAction: 'allow', version: 0 });
		expect(unknownAction.statusCode).toBe(400);

		const missingVersion = await agent
			.put('/credential-type-policies/instance')
			.send({ rules: [], defaultAction: 'allow' });
		expect(missingVersion.statusCode).toBe(400);

		// A delegate rule is valid at instance scope.
		const delegating = await agent
			.put('/credential-type-policies/instance')
			.send({ rules: [DELEGATE_RULE], defaultAction: 'allow', version: 0 });
		expect(delegating.statusCode).toBe(200);
	});
});

describe('credential type policies public API project scope', () => {
	test('GET returns the blockedByInstance warning that the PUT returned', async () => {
		await testServer
			.publicApiAgentFor(owner)
			.put('/credential-type-policies/instance')
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });
		const allow = { id: 'r-allow', action: 'allow', selector: { kind: 'name', value: 'slackApi' } };

		const saved = await testServer
			.publicApiAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [allow], defaultAction: 'allow', version: 0 });
		const read = await testServer.publicApiAgentFor(projectAdmin).get(projectRoute(project.id));

		const expected = [{ kind: 'blockedByInstance', ruleId: 'r-allow' }];
		expect(saved.body.warnings).toEqual(expected);
		expect(read.body.warnings).toEqual(expected);
	});

	test('GET on an unconfigured project reports allow-all at version 0', async () => {
		const response = await testServer.publicApiAgentFor(projectAdmin).get(projectRoute(project.id));

		expect(response.statusCode).toBe(200);
		expect(response.body).toEqual({
			scopeId: null,
			rules: [],
			defaultAction: 'allow',
			version: 0,
			warnings: [],
		});
	});

	test('PUT by a project admin persists and fires an audit event scoped to the project', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const response = await testServer
			.publicApiAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(200);
		expect(response.body.version).toBeGreaterThan(0);
		expect(response.body.defaultAction).toBe('deny');
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({
				updatedBy: projectAdmin.id,
				projectId: project.id,
				before: null,
				kind: 'credential-types',
			}),
		);

		const instance = await testServer
			.publicApiAgentFor(owner)
			.get('/credential-type-policies/instance');
		expect(instance.body.version).toBe(0);

		const other = await testServer
			.publicApiAgentFor(otherProjectAdmin)
			.get(projectRoute(otherProject.id));
		expect(other.body.version).toBe(0);
	});

	test('PUT with a stale version returns 409', async () => {
		const agent = testServer.publicApiAgentFor(projectAdmin);
		expect((await agent.put(projectRoute(project.id)).send(ALLOW_ALL)).statusCode).toBe(200);

		const stale = await agent
			.put(projectRoute(project.id))
			.send({ ...ALLOW_ALL, defaultAction: 'deny' });

		expect(stale.statusCode).toBe(409);
	});

	test('PUT rejects delegate in defaultAction and in a rule with 400 and writes nothing', async () => {
		const agent = testServer.publicApiAgentFor(projectAdmin);

		const delegateDefault = await agent
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'delegate', version: 0 });
		expect(delegateDefault.statusCode).toBe(400);

		const delegateRule = await agent
			.put(projectRoute(project.id))
			.send({ rules: [DELEGATE_RULE], defaultAction: 'allow', version: 0 });
		expect(delegateRule.statusCode).toBe(400);

		const unchanged = await agent.get(projectRoute(project.id));
		expect(unchanged.body.version).toBe(0);
	});

	test('PUT is rejected with 409 when the project document is also attached to the instance scope', async () => {
		const adminAgent = testServer.publicApiAgentFor(projectAdmin);
		const ownerAgent = testServer.publicApiAgentFor(owner);

		const configured = await adminAgent
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });
		expect(configured.statusCode).toBe(200);

		const documents = await ownerAgent.get('/credential-type-policies/policies');
		expect(documents.body.data).toHaveLength(1);
		const documentId = documents.body.data[0].id as string;

		const instancePut = await ownerAgent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		const shared = await ownerAgent
			.put(`/credential-type-policies/scopes/${instancePut.body.scopeId}/attachments`)
			.send({
				attachments: [{ policyId: documentId, priority: 0, isFloor: false }],
				version: instancePut.body.version,
			});
		expect(shared.statusCode).toBe(200);

		const current = await adminAgent.get(projectRoute(project.id));
		const response = await adminAgent
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'allow', version: current.body.version });

		expect(response.statusCode).toBe(409);
	});
});

describe('credential type policies public API policy documents', () => {
	test('POST creates a document and returns 201 with ISO timestamps', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.post('/credential-type-policies/policies')
			.send({ rules: [DENY_RULE] });

		expect(response.statusCode).toBe(201);
		expect(Object.keys(response.body).sort()).toEqual(['policy', 'warnings']);
		expect(Object.keys(response.body.policy).sort()).toEqual([...DOCUMENT_KEYS].sort());
		expect(response.body.policy).toMatchObject({
			kind: 'credential-types',
			rules: [DENY_RULE],
			version: 1,
			updatedBy: owner.id,
		});
		expect(new Date(response.body.policy.createdAt).toISOString()).toBe(
			response.body.policy.createdAt,
		);
		expect(response.body.warnings).toEqual([]);
	});

	test('POST reports rules shadowed by an earlier rule', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.post('/credential-type-policies/policies')
			.send({ rules: [DENY_RULE, { ...DENY_RULE, id: 'r2', action: 'allow' }] });

		expect(response.statusCode).toBe(201);
		expect(response.body.warnings).toEqual([
			{ kind: 'shadowed', ruleId: 'r2', shadowedByRuleId: 'r1' },
		]);
	});

	test('POST rejects duplicate rule ids with 400', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.post('/credential-type-policies/policies')
			.send({ rules: [DENY_RULE, { ...DENY_RULE, action: 'allow' }] });

		expect(response.statusCode).toBe(400);
	});

	test('GET list paginates with an opaque cursor', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		for (let i = 0; i < 3; i++) {
			expect(
				(await agent.post('/credential-type-policies/policies').send({ rules: [] })).statusCode,
			).toBe(201);
		}

		const firstPage = await agent.get('/credential-type-policies/policies?limit=2');
		expect(firstPage.statusCode).toBe(200);
		expect(Object.keys(firstPage.body).sort()).toEqual(['data', 'nextCursor']);
		expect(firstPage.body.data).toHaveLength(2);
		expect(firstPage.body.nextCursor).toEqual(expect.any(String));

		const secondPage = await agent.get(
			`/credential-type-policies/policies?cursor=${firstPage.body.nextCursor}`,
		);
		expect(secondPage.statusCode).toBe(200);
		expect(secondPage.body.data).toHaveLength(1);
		expect(secondPage.body.nextCursor).toBeNull();

		const ids = [...firstPage.body.data, ...secondPage.body.data].map((d: { id: string }) => d.id);
		expect(new Set(ids).size).toBe(3);
	});

	test('GET list rejects an invalid cursor with 400', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.get('/credential-type-policies/policies?cursor=not-a-cursor');

		expect(response.statusCode).toBe(400);
	});

	test('GET, PUT, and DELETE of one document', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		const created = await agent.post('/credential-type-policies/policies').send({ rules: [] });
		const policyId = created.body.policy.id as string;

		const fetched = await agent.get(`/credential-type-policies/policies/${policyId}`);
		expect(fetched.statusCode).toBe(200);
		expect(Object.keys(fetched.body).sort()).toEqual([...DOCUMENT_KEYS].sort());
		expect(fetched.body.id).toBe(policyId);

		const updated = await agent
			.put(`/credential-type-policies/policies/${policyId}`)
			.send({ rules: [DENY_RULE], version: 1 });
		expect(updated.statusCode).toBe(200);
		expect(updated.body.policy.version).toBe(2);
		expect(updated.body.policy.rules).toEqual([DENY_RULE]);

		const stale = await agent
			.put(`/credential-type-policies/policies/${policyId}`)
			.send({ rules: [], version: 1 });
		expect(stale.statusCode).toBe(409);

		const missingVersion = await agent
			.put(`/credential-type-policies/policies/${policyId}`)
			.send({ rules: [] });
		expect(missingVersion.statusCode).toBe(400);

		const deleted = await agent.delete(`/credential-type-policies/policies/${policyId}`);
		expect(deleted.statusCode).toBe(204);
		expect(deleted.body).toEqual({});

		const missing = await agent.get(`/credential-type-policies/policies/${policyId}`);
		expect(missing.statusCode).toBe(404);

		const deleteMissing = await agent.delete(`/credential-type-policies/policies/${policyId}`);
		expect(deleteMissing.statusCode).toBe(404);
	});

	test('a document of another kind is not reachable by id, and survives untouched', async () => {
		const policyRepo = Container.get(TypeAvailabilityPolicyRepository);
		const other = await policyRepo.createPolicy(
			{ kind: 'other-kind', rules: [OTHER_KIND_RULE], updatedBy: owner.id },
			{},
		);
		const agent = testServer.publicApiAgentFor(owner);

		const fetched = await agent.get(`/credential-type-policies/policies/${other.id}`);
		expect(fetched.statusCode).toBe(404);

		const updated = await agent
			.put(`/credential-type-policies/policies/${other.id}`)
			.send({ rules: [DENY_RULE], version: other.version });
		expect(updated.statusCode).toBe(404);

		const deleted = await agent.delete(`/credential-type-policies/policies/${other.id}`);
		expect(deleted.statusCode).toBe(404);

		const list = await agent.get('/credential-type-policies/policies');
		expect(list.body.data).toEqual([]);

		expect(await policyRepo.findByIdAndKind(other.id, 'other-kind', {})).toMatchObject({
			kind: 'other-kind',
			rules: [OTHER_KIND_RULE],
			version: other.version,
		});
	});

	test('a document of the node type policy kind is not reachable by id, and survives untouched', async () => {
		const policyRepo = Container.get(TypeAvailabilityPolicyRepository);
		const nodeTypePolicy = await policyRepo.createPolicy(
			{ kind: 'node-types', rules: [OTHER_KIND_RULE], updatedBy: owner.id },
			{},
		);
		const agent = testServer.publicApiAgentFor(owner);

		const fetched = await agent.get(`/credential-type-policies/policies/${nodeTypePolicy.id}`);
		expect(fetched.statusCode).toBe(404);

		const list = await agent.get('/credential-type-policies/policies');
		expect(list.body.data).toEqual([]);

		expect(await policyRepo.findByIdAndKind(nodeTypePolicy.id, 'node-types', {})).toMatchObject({
			kind: 'node-types',
			rules: [OTHER_KIND_RULE],
			version: nodeTypePolicy.version,
		});
	});

	test('PUT on an attached document bumps the instance scope version', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		const instancePut = await agent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		const versionBefore = instancePut.body.version as number;

		const documents = await agent.get('/credential-type-policies/policies');
		const document = documents.body.data[0];

		const updated = await agent
			.put(`/credential-type-policies/policies/${document.id}`)
			.send({ rules: [DENY_RULE], version: document.version });
		expect(updated.statusCode).toBe(200);

		const instance = await agent.get('/credential-type-policies/instance');
		expect(instance.body.version).toBeGreaterThan(versionBefore);
		expect(instance.body.rules).toEqual([DENY_RULE]);
	});

	test('DELETE of an attached document returns 409', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		const created = await agent.post('/credential-type-policies/policies').send({ rules: [] });
		const policyId = created.body.policy.id as string;

		const instancePut = await agent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		await agent
			.put(`/credential-type-policies/scopes/${instancePut.body.scopeId}/attachments`)
			.send({
				attachments: [{ policyId, priority: 5, isFloor: false }],
				version: instancePut.body.version,
			});

		const response = await agent.delete(`/credential-type-policies/policies/${policyId}`);

		expect(response.statusCode).toBe(409);
	});
});

describe('credential type policies public API attachments', () => {
	test.each(['instance', 'project'])(
		'GET and PUT return every attachment in evaluation order for %s scope',
		async (scope) => {
			const agent = testServer.publicApiAgentFor(owner);
			const effectivePath =
				scope === 'instance' ? '/credential-type-policies/instance' : projectRoute(project.id);
			const configured = await agent.put(effectivePath).send(ALLOW_ALL);
			expect(configured.statusCode).toBe(200);
			const path = `/credential-type-policies/scopes/${configured.body.scopeId}/attachments`;
			const slots = [
				{ priority: 10, isFloor: false },
				{ priority: 20, isFloor: true },
				{ priority: -5, isFloor: false },
				{ priority: 0, isFloor: true },
			];
			const attachments = [];
			for (const [index, slot] of slots.entries()) {
				const rules = [{ ...DENY_RULE, id: `r${index}` }];
				const created = await agent.post('/credential-type-policies/policies').send({ rules });
				expect(created.statusCode).toBe(201);
				attachments.push({ policyId: created.body.policy.id as string, rules, ...slot });
			}
			const replaced = await agent.put(path).send({
				attachments: attachments.map(({ rules: _rules, ...attachment }) => attachment),
				version: configured.body.version,
			});
			expect(replaced.statusCode).toBe(200);
			expect(replaced.body).toEqual({
				attachments: [attachments[3], attachments[1], attachments[2], attachments[0]],
				version: configured.body.version + 1,
			});
			const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

			const read = await agent.get(path);

			expect(read.statusCode).toBe(200);
			expect(read.body).toEqual(replaced.body);
			expect(emitSpy.mock.calls.filter(([event]) => event.startsWith('node-type-policy-'))).toEqual(
				[],
			);
			const effective = await agent.get(effectivePath);
			expect(Object.keys(effective.body).sort()).toEqual([...EFFECTIVE_KEYS].sort());
			// Evaluation order is r3, r1, r2, r0, so the first rule shadows the other three.
			expect(effective.body.warnings).toEqual([
				{ kind: 'shadowed', ruleId: 'r1', shadowedByRuleId: 'r3' },
				{ kind: 'shadowed', ruleId: 'r2', shadowedByRuleId: 'r3' },
				{ kind: 'shadowed', ruleId: 'r0', shadowedByRuleId: 'r3' },
			]);
			const updated = await agent.put(path).send({ attachments: [], version: read.body.version });
			expect(updated.statusCode).toBe(200);
			expect(updated.body).toEqual({ attachments: [], version: read.body.version + 1 });
			const empty = await agent.get(path);
			expect(empty.statusCode).toBe(200);
			expect(empty.body).toEqual(updated.body);
		},
	);

	test('GET returns 404 for an unknown scope and a node type scope', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		expect(
			(await agent.get('/credential-type-policies/scopes/does-not-exist/attachments')).statusCode,
		).toBe(404);
		const other = await agent.put('/node-type-policies/instance').send(ALLOW_ALL);
		expect(other.statusCode).toBe(200);
		expect(
			(await agent.get(`/credential-type-policies/scopes/${other.body.scopeId}/attachments`))
				.statusCode,
		).toBe(404);
	});

	test('PUT with a stale version returns 409 and preserves the attachments and version', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		const instance = await agent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		expect(instance.statusCode).toBe(200);
		const created = await agent
			.post('/credential-type-policies/policies')
			.send({ rules: [DENY_RULE] });
		expect(created.statusCode).toBe(201);
		const policyId = created.body.policy.id as string;

		const path = `/credential-type-policies/scopes/${instance.body.scopeId}/attachments`;
		const attached = await agent.put(path).send({
			attachments: [{ policyId, priority: 0, isFloor: false }],
			version: instance.body.version,
		});
		expect(attached.statusCode).toBe(200);
		const read = await agent.get(path);
		expect(read.statusCode).toBe(200);
		expect(read.body).toEqual({
			attachments: [{ policyId, rules: [DENY_RULE], priority: 0, isFloor: false }],
			version: instance.body.version + 1,
		});
		const replaced = await agent.put(path).send({
			attachments: read.body.attachments.map(({ policyId }: { policyId: string }) => ({
				policyId,
				priority: 5,
				isFloor: false,
			})),
			version: read.body.version,
		});
		expect(replaced.statusCode).toBe(200);
		expect(replaced.body).toEqual({
			attachments: [{ policyId, rules: [DENY_RULE], priority: 5, isFloor: false }],
			version: read.body.version + 1,
		});

		const stale = await agent.put(path).send({ attachments: [], version: read.body.version });

		expect(stale.statusCode).toBe(409);
		const persisted = await agent.get(path);
		expect(persisted.statusCode).toBe(200);
		expect(persisted.body).toEqual(replaced.body);
		const updated = await agent
			.put(path)
			.send({ attachments: [], version: persisted.body.version });
		expect(updated.statusCode).toBe(200);
		expect(updated.body).toEqual({ attachments: [], version: persisted.body.version + 1 });
	});

	test.each([undefined, -1, 0.5])('PUT rejects invalid version %s with 400', async (version) => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.put('/credential-type-policies/scopes/does-not-exist/attachments')
			.send({ attachments: [], version });

		expect(response.statusCode).toBe(400);
	});

	test('PUT replaces the attachments, bumps the version, and fires an audit event', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');
		const agent = testServer.publicApiAgentFor(owner);

		const instancePut = await agent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		const scopeId = instancePut.body.scopeId as string;
		const created = await agent
			.post('/credential-type-policies/policies')
			.send({ rules: [DENY_RULE] });
		const policyId = created.body.policy.id as string;

		emitSpy.mockClear();
		const response = await agent
			.put(`/credential-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [{ policyId, priority: 1, isFloor: false }],
				version: instancePut.body.version,
			});

		expect(response.statusCode).toBe(200);
		expect(Object.keys(response.body).sort()).toEqual(['attachments', 'version']);
		expect(response.body.attachments).toEqual([
			{ policyId, rules: [DENY_RULE], priority: 1, isFloor: false },
		]);
		expect(response.body.version).toBeGreaterThan(instancePut.body.version);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-attachments-updated',
			expect.objectContaining({ updatedBy: owner.id, scopeId }),
		);
	});

	test('PUT applies the same validation as the internal controller', async () => {
		const agent = testServer.publicApiAgentFor(owner);
		const instancePut = await agent.put('/credential-type-policies/instance').send(ALLOW_ALL);
		const scopeId = instancePut.body.scopeId as string;

		const duplicatePolicy = await agent
			.put(`/credential-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [
					{ policyId: 'p1', priority: 0, isFloor: false },
					{ policyId: 'p1', priority: 1, isFloor: false },
				],
				version: instancePut.body.version,
			});
		expect(duplicatePolicy.statusCode).toBe(400);

		const duplicateSlot = await agent
			.put(`/credential-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [
					{ policyId: 'p1', priority: 0, isFloor: false },
					{ policyId: 'p2', priority: 0, isFloor: false },
				],
				version: instancePut.body.version,
			});
		expect(duplicateSlot.statusCode).toBe(400);
	});

	test('PUT on an unknown scope returns 404', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.put('/credential-type-policies/scopes/does-not-exist/attachments')
			.send({ attachments: [], version: 0 });

		expect(response.statusCode).toBe(404);
	});

	test('attaching a document with a delegate rule to a project scope is rejected with 400', async () => {
		const ownerAgent = testServer.publicApiAgentFor(owner);
		const configured = await testServer
			.publicApiAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send(ALLOW_ALL);
		const scopeId = configured.body.scopeId as string;

		const created = await ownerAgent
			.post('/credential-type-policies/policies')
			.send({ rules: [DELEGATE_RULE] });
		expect(created.statusCode).toBe(201);

		const response = await ownerAgent
			.put(`/credential-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [{ policyId: created.body.policy.id, priority: 0, isFloor: false }],
				version: configured.body.version,
			});

		expect(response.statusCode).toBe(400);
	});
});

describe('credential type policies public API extends rules', () => {
	const EXTENDS_RULE = {
		id: 'r1',
		action: 'deny',
		selector: { kind: 'extends', value: 'oAuth2Api' },
	};

	// Per test: the shared setup restores every mock after each one.
	beforeEach(() => {
		vi.spyOn(Container.get(LoadNodesAndCredentials), 'knownCredentials', 'get').mockReturnValue({
			oAuth2Api: { className: '', sourcePath: '' },
		});
	});

	test('an extends rule reads back through every response shape', async () => {
		const agent = testServer.publicApiAgentFor(owner);

		const instancePut = await agent
			.put('/credential-type-policies/instance')
			.send({ rules: [EXTENDS_RULE], defaultAction: 'allow', version: 0 });
		expect(instancePut.statusCode).toBe(200);
		expect(instancePut.body.rules).toEqual([EXTENDS_RULE]);

		const instanceGet = await agent.get('/credential-type-policies/instance');
		expect(instanceGet.body.rules).toEqual([EXTENDS_RULE]);

		const created = await agent
			.post('/credential-type-policies/policies')
			.send({ rules: [EXTENDS_RULE] });
		expect(created.statusCode).toBe(201);
		const policyId = created.body.policy.id as string;

		const document = await agent.get(`/credential-type-policies/policies/${policyId}`);
		expect(document.body.rules).toEqual([EXTENDS_RULE]);

		const list = await agent.get('/credential-type-policies/policies');
		expect(list.statusCode).toBe(200);
		expect(list.body.data.map((policy: { rules: unknown }) => policy.rules)).toContainEqual([
			EXTENDS_RULE,
		]);

		const attachments = await agent
			.put(`/credential-type-policies/scopes/${instancePut.body.scopeId}/attachments`)
			.send({
				attachments: [{ policyId, priority: 1, isFloor: false }],
				version: instancePut.body.version,
			});
		expect(attachments.statusCode).toBe(200);
		expect(attachments.body.attachments).toEqual([
			{ policyId, rules: [EXTENDS_RULE], priority: 1, isFloor: false },
		]);
		const readAttachments = await agent.get(
			`/credential-type-policies/scopes/${instancePut.body.scopeId}/attachments`,
		);
		expect(readAttachments.statusCode).toBe(200);
		expect(readAttachments.body).toEqual(attachments.body);
	});
});

describe('credential type policies public API: team projects only', () => {
	test('PUT for a personal project is rejected with 400 and writes nothing', async () => {
		const personalProject = await getPersonalProject(owner);
		const agent = testServer.publicApiAgentFor(owner);

		const response = await agent
			.put(projectRoute(personalProject.id))
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(400);

		const unchanged = await agent.get(projectRoute(personalProject.id));
		expect(unchanged.body.version).toBe(0);
	});

	test('PUT for an unknown project is rejected with 404', async () => {
		const response = await testServer
			.publicApiAgentFor(owner)
			.put(projectRoute('unknown-project-id'))
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(404);
	});
});
