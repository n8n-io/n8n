import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { HiddenNodeTypes } from '@/modules/type-availability-policies/hidden-node-types';
import { createMember, createOwner } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';
import { typeAvailabilityPoliciesEndpoints } from '@test-integration/endpoint-groups/type-availability-policies';

// An access write lists the node types, and the test instance has no static node file.
mockInstance(HiddenNodeTypes).get.mockResolvedValue(new Set());

const testServer = utils.setupTestServer({
	endpointGroups: [typeAvailabilityPoliciesEndpoints],
	modules: ['type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

let owner: User;
let projectAdmin: User;
let projectEditor: User;
let projectViewer: User;
let otherProjectAdmin: User;
let project: Project;
let otherProject: Project;

const projectRoute = (projectId: string) => `/projects/${projectId}/node-type-policies/project`;

const ALLOW_ALL = { rules: [], defaultAction: 'allow', version: 0 };
const DENY_RULE = { id: 'r1', action: 'deny', selector: { kind: 'name', value: 'a.b' } };
const DELEGATE_RULE = { id: 'r2', action: 'delegate', selector: { kind: 'name', value: 'a.b' } };

beforeAll(async () => {
	owner = await createOwner();
	projectAdmin = await createMember();
	projectEditor = await createMember();
	projectViewer = await createMember();
	otherProjectAdmin = await createMember();

	project = await createTeamProject('Policy project', projectAdmin);
	otherProject = await createTeamProject('Other project', otherProjectAdmin);
	await linkUserToProject(projectEditor, project, 'project:editor');
	await linkUserToProject(projectViewer, project, 'project:viewer');
});

afterEach(async () => {
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
});

/**
 * IAM-1142: a project admin self-governs their own project's row. Every other project role,
 * and an admin of a different project, is rejected with 403.
 */
describe('node type availability policy project controller RBAC', () => {
	test('PUT rejects a project editor with 403', async () => {
		const response = await testServer
			.authAgentFor(projectEditor)
			.put(projectRoute(project.id))
			.send(ALLOW_ALL);

		expect(response.statusCode).toBe(403);
	});

	test('GET rejects a project editor with 403', async () => {
		const response = await testServer.authAgentFor(projectEditor).get(projectRoute(project.id));

		expect(response.statusCode).toBe(403);
	});

	test('GET rejects a project viewer with 403', async () => {
		const response = await testServer.authAgentFor(projectViewer).get(projectRoute(project.id));

		expect(response.statusCode).toBe(403);
	});

	test('GET rejects the admin of a different project with 403', async () => {
		const response = await testServer.authAgentFor(otherProjectAdmin).get(projectRoute(project.id));

		expect(response.statusCode).toBe(403);
	});

	test('PUT rejects the admin of a different project with 403 and writes nothing', async () => {
		const response = await testServer
			.authAgentFor(otherProjectAdmin)
			.put(projectRoute(project.id))
			.send({ ...ALLOW_ALL, defaultAction: 'deny' });

		expect(response.statusCode).toBe(403);

		const unchanged = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(unchanged.body.data.version).toBe(0);
	});

	test('an unauthenticated caller is rejected before the scope check even runs', async () => {
		const response = await testServer.authlessAgent.get(projectRoute(project.id));

		expect(response.statusCode).toBe(401);
	});

	test('the admin of the project is not rejected by the scope check', async () => {
		const response = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));

		expect(response.statusCode).toBe(200);
	});

	test('an instance owner without a project role is not rejected by the scope check', async () => {
		const response = await testServer.authAgentFor(owner).get(projectRoute(project.id));

		expect(response.statusCode).toBe(200);
	});
});

describe('node type availability policy project controller license gating', () => {
	afterEach(() => {
		testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
	});

	test('rejects a project admin with 403 when the license feature is disabled', async () => {
		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		const response = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));

		expect(response.statusCode).toBe(403);
	});
});

describe('node type availability policy project controller project admin happy path', () => {
	test('GET on a project that was never configured reports allow-all at version 0', async () => {
		const response = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			scopeId: null,
			rules: [],
			defaultAction: 'allow',
			version: 0,
			warnings: [],
		});
	});

	test('PUT persists, bumps version, and fires an audit event scoped to the project', async () => {
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const first = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });

		expect(first.statusCode).toBe(200);
		expect(first.body.data.version).toBeGreaterThan(0);
		expect(first.body.data.rules).toEqual([DENY_RULE]);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({ updatedBy: projectAdmin.id, projectId: project.id, before: null }),
		);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-created',
			expect.objectContaining({ updatedBy: projectAdmin.id }),
		);

		const persisted = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(persisted.body.data.rules).toEqual(first.body.data.rules);
		expect(persisted.body.data.version).toBe(first.body.data.version);

		emitSpy.mockClear();
		const second = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'deny', version: first.body.data.version });

		expect(second.statusCode).toBe(200);
		expect(second.body.data.version).toBeGreaterThan(first.body.data.version);
		expect(second.body.data.defaultAction).toBe('deny');
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-scope-updated',
			expect.objectContaining({ updatedBy: projectAdmin.id, projectId: project.id }),
		);
		expect(emitSpy).toHaveBeenCalledWith(
			'node-type-policy-document-updated',
			expect.objectContaining({ updatedBy: projectAdmin.id }),
		);
	});

	test('a project write leaves the instance scope and other projects untouched', async () => {
		const written = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'deny', version: 0 });
		expect(written.statusCode).toBe(200);

		const instance = await testServer.authAgentFor(owner).get('/node-type-policies/instance');
		expect(instance.body.data.version).toBe(0);
		expect(instance.body.data.defaultAction).toBe('allow');

		const other = await testServer
			.authAgentFor(otherProjectAdmin)
			.get(projectRoute(otherProject.id));
		expect(other.body.data.version).toBe(0);
		expect(other.body.data.rules).toEqual([]);
	});

	test('PUT with a stale version returns 409', async () => {
		const first = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send(ALLOW_ALL);
		expect(first.statusCode).toBe(200);

		const stale = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ ...ALLOW_ALL, defaultAction: 'deny' });

		expect(stale.statusCode).toBe(409);
	});

	test('PUT with a delegate defaultAction is rejected with 400 and writes nothing', async () => {
		const response = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'delegate', version: 0 });

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(unchanged.body.data.version).toBe(0);
	});

	test('PUT with a delegate rule is rejected with 400 and writes nothing', async () => {
		const response = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DELEGATE_RULE], defaultAction: 'allow', version: 0 });

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(unchanged.body.data.version).toBe(0);
	});
});

/**
 * The project write edits the project's single document in place. When instance-only
 * attachment management has made that document reach further than the project — shared with
 * another scope, or one of several — the write is refused rather than silently changing
 * policy the project admin does not govern.
 */
describe('node type availability policy project controller shared document protection', () => {
	async function configureProject() {
		const response = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });
		expect(response.statusCode).toBe(200);

		const documents = await testServer.authAgentFor(owner).get('/node-type-policies/policies');
		expect(documents.body.data).toHaveLength(1);

		return {
			scopeId: response.body.data.scopeId as string,
			documentId: documents.body.data[0].id as string,
			version: response.body.data.version as number,
		};
	}

	test('PUT is rejected with 409 when the project document is also attached to the instance scope', async () => {
		const { documentId } = await configureProject();

		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send(ALLOW_ALL);
		const instanceScopeId = instancePut.body.data.scopeId;

		const shared = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${instanceScopeId}/attachments`)
			.send({
				attachments: [{ policyId: documentId, priority: 0, isFloor: false }],
				version: instancePut.body.data.version,
			});
		expect(shared.statusCode).toBe(200);

		const current = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		const response = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'allow', version: current.body.data.version });

		expect(response.statusCode).toBe(409);

		const document = await testServer
			.authAgentFor(owner)
			.get(`/node-type-policies/policies/${documentId}`);
		expect(document.body.data.rules).toEqual([DENY_RULE]);
	});

	test('PUT is rejected with 409 when the project scope has several attached documents', async () => {
		const { scopeId, documentId, version } = await configureProject();

		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [] });
		const secondDocumentId = created.body.data.policy.id;

		const attached = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [
					{ policyId: documentId, priority: 0, isFloor: false },
					{ policyId: secondDocumentId, priority: 1, isFloor: false },
				],
				version,
			});
		expect(attached.statusCode).toBe(200);

		const current = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		const response = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'allow', version: current.body.data.version });

		expect(response.statusCode).toBe(409);
	});
});

/**
 * `delegate` is rejected on every path that puts rules on a project row, not only the
 * project's own composed write.
 */
describe('node type availability policy project controller delegate rejection via attachments', () => {
	test('attaching a document with a delegate rule to a project scope is rejected with 400', async () => {
		const configured = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send(ALLOW_ALL);
		const scopeId = configured.body.data.scopeId;

		const created = await testServer
			.authAgentFor(owner)
			.post('/node-type-policies/policies')
			.send({ rules: [DELEGATE_RULE] });
		expect(created.statusCode).toBe(200);

		const response = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${scopeId}/attachments`)
			.send({
				attachments: [{ policyId: created.body.data.policy.id, priority: 0, isFloor: false }],
				version: configured.body.data.version,
			});

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(unchanged.body.data.rules).toEqual([]);
	});

	test('adding a delegate rule to a document attached to a project scope is rejected with 400', async () => {
		const configured = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send(ALLOW_ALL);
		expect(configured.statusCode).toBe(200);

		const documents = await testServer.authAgentFor(owner).get('/node-type-policies/policies');
		const document = documents.body.data[0];

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${document.id}`)
			.send({ rules: [DELEGATE_RULE], version: document.version });

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(unchanged.body.data.rules).toEqual([]);
	});

	test('adding a delegate rule to a document attached to the instance scope only still works', async () => {
		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send(ALLOW_ALL);
		expect(instancePut.statusCode).toBe(200);

		const documents = await testServer.authAgentFor(owner).get('/node-type-policies/policies');
		const document = documents.body.data[0];

		const response = await testServer
			.authAgentFor(owner)
			.patch(`/node-type-policies/policies/${document.id}`)
			.send({ rules: [DELEGATE_RULE], version: document.version });

		expect(response.statusCode).toBe(200);
	});
});

describe('node type availability policy project controller: team projects only', () => {
	test('PUT for a personal project is rejected with 400 and writes nothing', async () => {
		const personalProject = await getPersonalProject(owner);

		const response = await testServer
			.authAgentFor(owner)
			.put(projectRoute(personalProject.id))
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(owner).get(projectRoute(personalProject.id));
		expect(unchanged.body.data.version).toBe(0);
	});

	test('PATCH access for a personal project is rejected with 400 and writes nothing', async () => {
		const personalProject = await getPersonalProject(owner);

		const response = await testServer
			.authAgentFor(owner)
			.patch(`${projectRoute(personalProject.id)}/access`)
			.send({ changes: [{ type: 'n8n-nodes-base.slack', access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(400);

		const unchanged = await testServer.authAgentFor(owner).get(projectRoute(personalProject.id));
		expect(unchanged.body.data.version).toBe(0);
	});

	test('PUT for an unknown project is rejected with 404', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.put(projectRoute('unknown-project-id'))
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(404);
	});

	test('PUT for a team project still succeeds for the instance owner', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.put(projectRoute(project.id))
			.send({ rules: [], defaultAction: 'deny', version: 0 });

		expect(response.statusCode).toBe(200);
	});
});

describe('PATCH /projects/:projectId/node-type-policies/project/access', () => {
	const accessRoute = (projectId: string) => `${projectRoute(projectId)}/access`;
	const SLACK = 'n8n-nodes-base.slack';

	test('rejects a project editor with 403', async () => {
		const response = await testServer
			.authAgentFor(projectEditor)
			.patch(accessRoute(project.id))
			.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(403);
	});

	test('lets the project admin set the access of a type on an unconfigured scope', async () => {
		const response = await testServer
			.authAgentFor(projectAdmin)
			.patch(accessRoute(project.id))
			.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({
			defaultAction: 'allow',
			version: 1,
			rules: [{ action: 'deny', selector: { kind: 'name', value: SLACK } }],
		});

		const instance = await testServer.authAgentFor(owner).get('/node-type-policies/instance');
		expect(instance.body.data.version).toBe(0);
	});

	test('rejects the admin of a different project with 403 and changes nothing', async () => {
		const response = await testServer
			.authAgentFor(otherProjectAdmin)
			.patch(accessRoute(project.id))
			.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(403);

		const current = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(current.body.data.version).toBe(0);
	});

	test('allows one node type of a package that the project denies, and leaves the instance alone', async () => {
		const denyPackage = {
			id: 'deny-base',
			action: 'deny',
			selector: { kind: 'package', value: 'n8n-nodes-base' },
		};
		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });
		await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [denyPackage], defaultAction: 'allow', version: 0 });

		const response = await testServer
			.authAgentFor(projectAdmin)
			.patch(accessRoute(project.id))
			.send({ changes: [{ type: SLACK, access: 'allow' }], version: 1 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.rules).toEqual([
			{ id: expect.any(String), action: 'allow', selector: { kind: 'name', value: SLACK } },
			denyPackage,
		]);
		expect(
			response.body.data.warnings.filter((w: { kind: string }) => w.kind === 'shadowed'),
		).toEqual([]);

		const instance = await testServer.authAgentFor(owner).get('/node-type-policies/instance');
		expect(instance.body.data).toMatchObject({
			version: instancePut.body.data.version,
			rules: [DENY_RULE],
		});
	});

	test('rejects delegate with 400 and changes nothing', async () => {
		const response = await testServer
			.authAgentFor(projectAdmin)
			.patch(accessRoute(project.id))
			.send({ changes: [{ type: SLACK, access: 'delegate' }], version: 0 });

		expect(response.statusCode).toBe(400);

		const current = await testServer.authAgentFor(projectAdmin).get(projectRoute(project.id));
		expect(current.body.data).toMatchObject({ version: 0, rules: [] });
	});

	test('rejects a project document that the instance scope shares with 409 and changes nothing', async () => {
		const configured = await testServer
			.authAgentFor(projectAdmin)
			.put(projectRoute(project.id))
			.send({ rules: [DENY_RULE], defaultAction: 'allow', version: 0 });
		const documents = await testServer.authAgentFor(owner).get('/node-type-policies/policies');
		const instancePut = await testServer
			.authAgentFor(owner)
			.put('/node-type-policies/instance')
			.send(ALLOW_ALL);
		const shared = await testServer
			.authAgentFor(owner)
			.put(`/node-type-policies/scopes/${instancePut.body.data.scopeId}/attachments`)
			.send({
				attachments: [{ policyId: documents.body.data[0].id, priority: 0, isFloor: false }],
				version: instancePut.body.data.version,
			});
		expect(shared.statusCode).toBe(200);

		const response = await testServer
			.authAgentFor(projectAdmin)
			.patch(accessRoute(project.id))
			.send({
				changes: [{ type: SLACK, access: 'deny' }],
				version: configured.body.data.version,
			});

		expect(response.statusCode).toBe(409);
		expect(response.body.message).toContain('attached to other scopes');

		const document = await testServer
			.authAgentFor(owner)
			.get(`/node-type-policies/policies/${documents.body.data[0].id}`);
		expect(document.body.data.rules).toEqual([DENY_RULE]);
	});
});
