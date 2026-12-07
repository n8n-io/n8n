import { createTeamProject, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { PolicyRule } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { Project, User } from '@n8n/db';
import { Container } from '@n8n/di';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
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

const INSTANCE_RULE_ID = 'instance-rule-id-that-must-stay-hidden';

const KINDS = [
	{
		label: 'node types',
		route: 'node-type-policies',
		registry: 'knownNodes',
		typeName: 'n8n-nodes-base.code',
	},
	{
		label: 'credential types',
		route: 'credential-type-policies',
		registry: 'knownCredentials',
		typeName: 'slackApi',
	},
] as const;

let owner: User;
let projectAdmin: User;
let project: Project;

const rule = (id: string, action: PolicyRule['action'], selector: PolicyRule['selector']) => ({
	id,
	action,
	selector,
});

beforeAll(async () => {
	owner = await createOwner();
	projectAdmin = await createMember();
	project = await createTeamProject('Warnings project', projectAdmin);
});

afterEach(async () => {
	const registries: { knownNodes?: unknown; knownCredentials?: unknown } =
		Container.get(LoadNodesAndCredentials);
	delete registries.knownNodes;
	delete registries.knownCredentials;
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
});

describe.each(KINDS)('policy warnings for $label', ({ route, registry, typeName }) => {
	const instanceRoute = `/${route}/instance`;
	const projectPath = () => `/projects/${project.id}/${route}/project`;

	const allow = rule('r-allow', 'allow', { kind: 'name', value: typeName });
	const allowAgain = rule('r-again', 'allow', { kind: 'name', value: typeName });
	const allowMissing = rule('r-missing', 'allow', { kind: 'package', value: 'n8n-nodes-missing' });
	const rules = [allow, allowAgain, allowMissing];

	beforeEach(() => {
		Object.defineProperty(Container.get(LoadNodesAndCredentials), registry, {
			configurable: true,
			value: { [typeName]: { className: typeName, sourcePath: '' } },
		});
	});

	const putInstance = async (instanceRules: PolicyRule[], version = 0) =>
		await testServer
			.authAgentFor(owner)
			.put(instanceRoute)
			.send({ rules: instanceRules, defaultAction: 'allow', version });

	const putProject = async (version = 0) =>
		await testServer
			.authAgentFor(projectAdmin)
			.put(projectPath())
			.send({ rules, defaultAction: 'allow', version });

	const getProject = async () => await testServer.authAgentFor(projectAdmin).get(projectPath());

	const denyType = rule(INSTANCE_RULE_ID, 'deny', { kind: 'name', value: typeName });

	test('an instance GET returns the warnings of the matching PUT', async () => {
		const instanceRules = [
			rule('i-allow', 'allow', { kind: 'name', value: typeName }),
			rule('i-again', 'allow', { kind: 'name', value: typeName }),
			rule('i-missing', 'allow', { kind: 'package', value: 'n8n-nodes-missing' }),
		];
		const saved = await putInstance(instanceRules);
		const read = await testServer.authAgentFor(owner).get(instanceRoute);

		const expected = [
			{ kind: 'shadowed', ruleId: 'i-again', shadowedByRuleId: 'i-allow' },
			{ kind: 'notLoaded', ruleId: 'i-missing' },
		];
		expect(saved.statusCode).toBe(200);
		expect(saved.body.data.warnings).toEqual(expected);
		expect(read.body.data.warnings).toEqual(expected);
	});

	test('a project GET returns the warnings of the matching PUT, with the blocked rule', async () => {
		await putInstance([denyType]);
		const saved = await putProject();
		const read = await getProject();

		const expected = [
			{ kind: 'blockedByInstance', ruleId: 'r-allow' },
			{ kind: 'shadowed', ruleId: 'r-again', shadowedByRuleId: 'r-allow' },
			{ kind: 'notLoaded', ruleId: 'r-missing' },
		];
		expect(saved.statusCode).toBe(200);
		expect(saved.body.data.warnings).toEqual(expected);
		expect(read.body.data.warnings).toEqual(expected);
	});

	test('a project response does not carry the instance rule id', async () => {
		await putInstance([denyType]);

		const saved = await putProject();
		const read = await getProject();

		expect(JSON.stringify(saved.body)).not.toContain(INSTANCE_RULE_ID);
		expect(JSON.stringify(read.body)).not.toContain(INSTANCE_RULE_ID);
	});

	test('a project GET follows a later change to the instance policy', async () => {
		const instance = await putInstance([denyType]);
		await putProject();

		await putInstance([], instance.body.data.version);
		const read = await getProject();

		expect(read.body.data.warnings).toEqual([
			{ kind: 'shadowed', ruleId: 'r-again', shadowedByRuleId: 'r-allow' },
			{ kind: 'notLoaded', ruleId: 'r-missing' },
		]);
	});

	test('a second PUT of the same rules returns the warnings of the GET', async () => {
		await putInstance([denyType]);
		const first = await putProject();

		const second = await putProject(first.body.data.version);
		const read = await getProject();

		expect(second.statusCode).toBe(200);
		expect(read.body.data.warnings).toHaveLength(3);
		expect(second.body.data.warnings).toEqual(read.body.data.warnings);
	});

	test('a PATCH access that leaves the rules as they are returns the warnings of the GET', async () => {
		await putInstance([denyType]);
		const saved = await putProject();
		const patchAccess = async (version: number) =>
			await testServer
				.authAgentFor(projectAdmin)
				.patch(`${projectPath()}/access`)
				.send({ changes: [{ type: typeName, access: 'allow' }], version });
		// The first PATCH removes the second rule for the type, so only the repeat is a no-op.
		const first = await patchAccess(saved.body.data.version);

		const repeat = await patchAccess(first.body.data.version);
		const read = await getProject();

		expect(repeat.statusCode).toBe(200);
		expect(repeat.body.data.version).toBe(first.body.data.version);
		expect(read.body.data.warnings).toEqual([
			{ kind: 'blockedByInstance', ruleId: 'r-allow' },
			{ kind: 'notLoaded', ruleId: 'r-missing' },
		]);
		expect(repeat.body.data.warnings).toEqual(read.body.data.warnings);
	});

	test('a PATCH access that edits the rules returns the warnings of the GET', async () => {
		await putInstance([denyType]);
		const saved = await putProject();

		const patched = await testServer
			.authAgentFor(projectAdmin)
			.patch(`${projectPath()}/access`)
			.send({
				changes: [{ type: 'other.type', access: 'allow' }],
				version: saved.body.data.version,
			});
		const read = await getProject();

		expect(patched.statusCode).toBe(200);
		expect(patched.body.data.version).not.toBe(saved.body.data.version);
		expect(read.body.data.warnings).toContainEqual({
			kind: 'blockedByInstance',
			ruleId: 'r-allow',
		});
		expect(patched.body.data.warnings).toEqual(read.body.data.warnings);
	});

	test('a project GET has no blocked warning when the instance allows the type', async () => {
		await putInstance([]);
		await putProject();

		const read = await getProject();

		expect(read.body.data.warnings).not.toContainEqual(
			expect.objectContaining({ kind: 'blockedByInstance' }),
		);
	});
});

describe('policy warnings for a tool variant', () => {
	const route = '/node-type-policies';

	beforeEach(() => {
		Object.defineProperty(Container.get(LoadNodesAndCredentials), 'knownNodes', {
			configurable: true,
			value: { 'n8n-nodes-base.gmail': { className: 'Gmail', sourcePath: '' } },
		});
	});

	test('a project GET warns about an allow of a tool variant that the instance denies by base node', async () => {
		await testServer
			.authAgentFor(owner)
			.put(`${route}/instance`)
			.send({
				rules: [rule('i-deny', 'deny', { kind: 'name', value: 'n8n-nodes-base.gmail' })],
				defaultAction: 'allow',
				version: 0,
			});
		const projectPath = `/projects/${project.id}/${route.slice(1)}/project`;
		await testServer
			.authAgentFor(projectAdmin)
			.put(projectPath)
			.send({
				rules: [rule('r-tool', 'allow', { kind: 'name', value: 'n8n-nodes-base.gmailTool' })],
				defaultAction: 'allow',
				version: 0,
			});

		const read = await testServer.authAgentFor(projectAdmin).get(projectPath);

		expect(read.body.data.warnings).toContainEqual({ kind: 'blockedByInstance', ruleId: 'r-tool' });
	});
});
