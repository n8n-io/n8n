import {
	createTeamProject,
	getPersonalProject,
	mockInstance,
	testDb,
} from '@n8n/backend-test-utils';
import type { PolicyRule, TypeProjectAccessResponse } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	AGENT_TOOL_LANGCHAIN_NODE_TYPE,
	CODE_NODE_TYPE,
	CODE_TOOL_LANGCHAIN_NODE_TYPE,
} from 'n8n-workflow';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { UninstalledCommunityNodes } from '@/modules/type-availability-policies/community-node-types';
import { NODE_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import { HiddenNodeTypes } from '@/modules/type-availability-policies/hidden-node-types';
import { TypeAvailabilityPolicyService } from '@/modules/type-availability-policies/type-availability-policy.service';
import { NodeTypes } from '@/node-types';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner, createUser } from '@test-integration/db/users';
import * as utils from '@test-integration/utils';

import { fakeResolveBaseName } from './shared/workflow-index';

const nodeTypes = mockInstance(NodeTypes);
const hiddenNodeTypes = mockInstance(HiddenNodeTypes);
const uninstalledCommunityNodes = mockInstance(UninstalledCommunityNodes);

const testServer = utils.setupTestServer({
	endpointGroups: ['type-availability-policies'],
	modules: ['type-availability-policies'],
	enabledFeatures: [LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES],
});

const NODE_ROUTE = '/node-type-policies';
const CREDENTIAL_ROUTE = '/credential-type-policies';

const SLACK = 'n8n-nodes-base.slack';
const NOTION = 'n8n-nodes-base.notion';
const GMAIL = 'n8n-nodes-base.gmail';

const KNOWN_CREDENTIALS = {
	oAuth2Api: { className: 'oAuth2Api', sourcePath: '' },
	googleOAuth2Api: { className: 'googleOAuth2Api', sourcePath: '', extends: ['oAuth2Api'] },
	googleSheetsOAuth2Api: {
		className: 'googleSheetsOAuth2Api',
		sourcePath: '',
		extends: ['googleOAuth2Api'],
	},
	slackApi: { className: 'slackApi', sourcePath: '' },
};

let owner: User;
let member: User;

const knownTypes = (names: string[]) =>
	Object.fromEntries(names.map((name) => [name, { className: name, sourcePath: '' }]));

async function putInstancePolicy(route: string, rules: PolicyRule[], defaultAction = 'allow') {
	const response = await testServer
		.authAgentFor(owner)
		.put(`${route}/instance`)
		.send({ rules, defaultAction, version: 0 });
	expect(response.statusCode).toBe(200);
}

beforeAll(async () => {
	owner = await createOwner();
	member = await createMember();

	// Both the credential type list and the `extends` chain read this registry.
	Object.defineProperty(Container.get(LoadNodesAndCredentials), 'knownCredentials', {
		configurable: true,
		value: KNOWN_CREDENTIALS,
	});
});

afterAll(() => {
	delete (Container.get(LoadNodesAndCredentials) as { knownCredentials?: unknown })
		.knownCredentials;
});

beforeEach(() => {
	hiddenNodeTypes.get.mockResolvedValue(new Set());
	uninstalledCommunityNodes.list.mockClear().mockResolvedValue([]);
	nodeTypes.getKnownTypes.mockReturnValue(knownTypes([SLACK, NOTION, GMAIL]));
	nodeTypes.resolveBaseName.mockImplementation((name) => ({
		baseName: name,
		isSyntheticTool: false,
	}));
});

afterEach(async () => {
	testServer.license.enable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
	await testDb.truncate([
		'TypeAvailabilityPolicyAttachment',
		'TypeAvailabilityPolicyScope',
		'TypeAvailabilityPolicy',
	]);
});

describe('GET /instance/access gating', () => {
	test.each([NODE_ROUTE, CREDENTIAL_ROUTE])(
		'%s/instance/access rejects a user without the policy scope with 403',
		async (route) => {
			const response = await testServer.authAgentFor(member).get(`${route}/instance/access`);

			expect(response.statusCode).toBe(403);
		},
	);

	test.each([NODE_ROUTE, CREDENTIAL_ROUTE])(
		'%s/instance/access rejects an owner with 403 when the license feature is disabled',
		async (route) => {
			testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

			const response = await testServer.authAgentFor(owner).get(`${route}/instance/access`);

			expect(response.statusCode).toBe(403);
		},
	);
});

describe('GET /node-type-policies/instance/access', () => {
	const mockNodeTypes = (loaded: string[], generated: string[]) => {
		nodeTypes.getKnownTypes.mockReturnValue(knownTypes([...loaded, ...generated]));
		nodeTypes.resolveBaseName.mockImplementation(fakeResolveBaseName(loaded));
	};

	test('leaves out the tool variants that n8n generates, and keeps a trigger and a real tool node', async () => {
		const trigger = `${SLACK}Trigger`;
		mockNodeTypes(
			[SLACK, trigger, AGENT_TOOL_LANGCHAIN_NODE_TYPE],
			[`${SLACK}Tool`, `${SLACK}HitlTool`],
		);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.types.map((type: { name: string }) => type.name)).toEqual([
			SLACK,
			trigger,
			AGENT_TOOL_LANGCHAIN_NODE_TYPE,
		]);
	});

	test('keeps a tool variant that a rule of its own decides', async () => {
		const slackTool = `${SLACK}Tool`;
		mockNodeTypes([SLACK], [slackTool, `${SLACK}HitlTool`]);
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-slack-tool', action: 'deny', selector: { kind: 'name', value: slackTool } },
			{ id: 'allow-slack', action: 'allow', selector: { kind: 'name', value: SLACK } },
		]);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.types).toEqual([
			{ name: SLACK, access: 'allow', matchedRuleId: 'allow-slack' },
			{ name: slackTool, access: 'deny', matchedRuleId: 'deny-slack-tool' },
		]);
	});

	test('leaves out a real tool node that follows its base node', async () => {
		mockNodeTypes([CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE], []);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.types.map((type: { name: string }) => type.name)).toEqual([
			CODE_NODE_TYPE,
		]);
	});

	test('keeps a real tool node that a rule of its own decides', async () => {
		mockNodeTypes([CODE_NODE_TYPE, CODE_TOOL_LANGCHAIN_NODE_TYPE], []);
		await putInstancePolicy(NODE_ROUTE, [
			{
				id: 'deny-code-tool',
				action: 'deny',
				selector: { kind: 'name', value: CODE_TOOL_LANGCHAIN_NODE_TYPE },
			},
			{ id: 'allow-code', action: 'allow', selector: { kind: 'name', value: CODE_NODE_TYPE } },
		]);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.types).toEqual([
			{ name: CODE_NODE_TYPE, access: 'allow', matchedRuleId: 'allow-code' },
			{ name: CODE_TOOL_LANGCHAIN_NODE_TYPE, access: 'deny', matchedRuleId: 'deny-code-tool' },
		]);
	});

	test('leaves out a hidden node type, unless an instance name rule decides it', async () => {
		const hidden = 'n8n-nodes-base.hiddenHelper';
		const hiddenByName = 'n8n-nodes-base.hiddenNamed';
		nodeTypes.getKnownTypes.mockReturnValue(knownTypes([SLACK, hidden, hiddenByName]));
		hiddenNodeTypes.get.mockResolvedValue(new Set([hidden, hiddenByName]));
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-hidden', action: 'deny', selector: { kind: 'name', value: hiddenByName } },
			{ id: 'deny-base', action: 'deny', selector: { kind: 'package', value: 'n8n-nodes-base' } },
		]);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.types).toEqual([
			{ name: SLACK, access: 'deny', matchedRuleId: 'deny-base' },
			{ name: hiddenByName, access: 'deny', matchedRuleId: 'deny-hidden' },
		]);
	});

	test('fails when the hidden node types cannot be read', async () => {
		hiddenNodeTypes.get.mockRejectedValue(new Error('ENOENT'));

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(500);
	});

	test('reports allow from the default action at version 0 when no policy is written', async () => {
		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			scopeId: null,
			version: 0,
			defaultAction: 'allow',
			types: [SLACK, NOTION, GMAIL].map((name) => ({
				name,
				access: 'allow',
				matchedRuleId: null,
			})),
			uninstalledCommunityTypes: [],
		});
	});

	test('reports each type with the rule that decides it, and a version that a write accepts', async () => {
		const agent = testServer.authAgentFor(owner);
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } },
			{ id: 'delegate-notion', action: 'delegate', selector: { kind: 'name', value: NOTION } },
		]);
		const policy = await agent.get(`${NODE_ROUTE}/instance`);

		const response = await agent.get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toEqual({
			scopeId: policy.body.data.scopeId,
			version: policy.body.data.version,
			defaultAction: 'allow',
			types: [
				{ name: SLACK, access: 'deny', matchedRuleId: 'deny-slack' },
				{ name: NOTION, access: 'delegate', matchedRuleId: 'delegate-notion' },
				{ name: GMAIL, access: 'allow', matchedRuleId: null },
			],
			uninstalledCommunityTypes: [],
		});

		const write = await agent
			.put(`${NODE_ROUTE}/instance`)
			.send({ rules: [], defaultAction: 'allow', version: response.body.data.version });
		expect(write.statusCode).toBe(200);
	});
});

describe('GET /node-type-policies/instance/access with community nodes that are not installed', () => {
	const BROWSERLESS = 'n8n-nodes-browserless.browserless';

	test('lists a catalog node apart from the installed types, with the access that a rule gives it', async () => {
		uninstalledCommunityNodes.list.mockResolvedValue([
			{ name: BROWSERLESS, displayName: 'Browserless', iconUrl: 'https://cdn.example.com/b.svg' },
		]);
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-browserless', action: 'deny', selector: { kind: 'name', value: BROWSERLESS } },
		]);

		const response = await testServer
			.authAgentFor(owner)
			.get(`${NODE_ROUTE}/instance/access`)
			.query({ includeUninstalledCommunityTypes: 'true' });

		expect(response.statusCode).toBe(200);
		expect(uninstalledCommunityNodes.list).toHaveBeenCalledWith(new Set([SLACK, NOTION, GMAIL]));
		expect(response.body.data.types.map(({ name }: { name: string }) => name)).toEqual([
			SLACK,
			NOTION,
			GMAIL,
		]);
		expect(response.body.data.uninstalledCommunityTypes).toEqual([
			{
				name: BROWSERLESS,
				access: 'deny',
				matchedRuleId: 'deny-browserless',
				displayName: 'Browserless',
				iconUrl: 'https://cdn.example.com/b.svg',
			},
		]);
	});

	test('reads no catalog when the request does not ask for it', async () => {
		uninstalledCommunityNodes.list.mockResolvedValue([
			{ name: BROWSERLESS, displayName: 'Browserless' },
		]);

		const response = await testServer.authAgentFor(owner).get(`${NODE_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(uninstalledCommunityNodes.list).not.toHaveBeenCalled();
		expect(response.body.data.uninstalledCommunityTypes).toEqual([]);
	});
});

describe('GET /credential-type-policies/instance/access', () => {
	test('gives every type that extends the parent of an extends rule the access of that rule', async () => {
		await putInstancePolicy(CREDENTIAL_ROUTE, [
			{ id: 'deny-oauth2', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } },
		]);

		const response = await testServer
			.authAgentFor(owner)
			.get(`${CREDENTIAL_ROUTE}/instance/access`);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.version).toBe(1);
		expect(response.body.data.types).toEqual([
			{ name: 'oAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
			{ name: 'googleOAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
			{ name: 'googleSheetsOAuth2Api', access: 'deny', matchedRuleId: 'deny-oauth2' },
			{ name: 'slackApi', access: 'allow', matchedRuleId: null },
		]);
	});

	test('reads the credential type policy, not the node type policy', async () => {
		await putInstancePolicy(NODE_ROUTE, [], 'deny');

		const response = await testServer
			.authAgentFor(owner)
			.get(`${CREDENTIAL_ROUTE}/instance/access`);

		expect(response.body.data.defaultAction).toBe('allow');
		expect(response.body.data.version).toBe(0);
	});
});

describe('PATCH /instance/access', () => {
	type AccessRow = { name: string; access: string };

	const patchAccess = async (route: string, changes: unknown[], version: number) =>
		await testServer
			.authAgentFor(owner)
			.patch(`${route}/instance/access`)
			.send({ changes, version });

	const accessByName = async (route: string) => {
		const response = await testServer.authAgentFor(owner).get(`${route}/instance/access`);
		return Object.fromEntries(
			(response.body.data.types as AccessRow[]).map((type) => [type.name, type.access]),
		);
	};

	const instancePolicy = async (route: string) =>
		(await testServer.authAgentFor(owner).get(`${route}/instance`)).body.data;

	test.each([NODE_ROUTE, CREDENTIAL_ROUTE])(
		'%s/instance/access rejects a user without the policy scope with 403',
		async (route) => {
			const response = await testServer
				.authAgentFor(member)
				.patch(`${route}/instance/access`)
				.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

			expect(response.statusCode).toBe(403);
		},
	);

	test('denies two node types in one call and leaves the other node types alone', async () => {
		const response = await patchAccess(
			NODE_ROUTE,
			[
				{ type: SLACK, access: 'deny' },
				{ type: NOTION, access: 'deny' },
			],
			0,
		);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.version).toBe(1);
		expect(
			response.body.data.warnings.filter((w: { kind: string }) => w.kind === 'shadowed'),
		).toEqual([]);
		expect(await accessByName(NODE_ROUTE)).toEqual({
			[SLACK]: 'deny',
			[NOTION]: 'deny',
			[GMAIL]: 'allow',
		});
	});

	test('allows one node type of a denied package and keeps the other node types denied', async () => {
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-base', action: 'deny', selector: { kind: 'package', value: 'n8n-nodes-base' } },
		]);

		const response = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'allow' }], 1);

		expect(response.statusCode).toBe(200);
		expect(
			response.body.data.warnings.filter((w: { kind: string }) => w.kind === 'shadowed'),
		).toEqual([]);
		expect(await accessByName(NODE_ROUTE)).toEqual({
			[SLACK]: 'allow',
			[NOTION]: 'deny',
			[GMAIL]: 'deny',
		});
	});

	test('allows one credential type under an extends deny and keeps the other types denied', async () => {
		await putInstancePolicy(CREDENTIAL_ROUTE, [
			{ id: 'deny-oauth2', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } },
		]);

		const response = await patchAccess(
			CREDENTIAL_ROUTE,
			[{ type: 'googleSheetsOAuth2Api', access: 'allow' }],
			1,
		);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.warnings).toEqual([]);
		expect(await accessByName(CREDENTIAL_ROUTE)).toEqual({
			oAuth2Api: 'deny',
			googleOAuth2Api: 'deny',
			googleSheetsOAuth2Api: 'allow',
			slackApi: 'allow',
		});
	});

	test('inherit removes every rule that names the type, so a package rule decides it', async () => {
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'allow-slack', action: 'allow', selector: { kind: 'name', value: SLACK } },
			{ id: 'deny-base', action: 'deny', selector: { kind: 'package', value: 'n8n-nodes-base' } },
		]);

		const response = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'inherit' }], 1);

		expect(response.statusCode).toBe(200);
		expect(response.body.data.rules).toEqual([
			{ id: 'deny-base', action: 'deny', selector: { kind: 'package', value: 'n8n-nodes-base' } },
		]);
		expect((await accessByName(NODE_ROUTE))[SLACK]).toBe('deny');
	});

	test('saves a change for a type that is not loaded and returns a notLoaded warning for it', async () => {
		const response = await patchAccess(
			CREDENTIAL_ROUTE,
			[{ type: 'notInstalledApi', access: 'deny' }],
			0,
		);

		expect(response.statusCode).toBe(200);
		const [created] = response.body.data.rules as PolicyRule[];
		expect(created.selector).toEqual({ kind: 'name', value: 'notInstalledApi' });
		expect(response.body.data.warnings).toEqual([{ kind: 'notLoaded', ruleId: created.id }]);
	});

	test.each([
		['the invalid change last', [SLACK, 'n8n-creds-base.virusTotalApi']],
		['the invalid change first', ['n8n-creds-base.virusTotalApi', SLACK]],
	])(
		'rejects a call with one invalid change with 400 and changes nothing (%s)',
		async (_, types) => {
			const before = [
				{ id: 'allow-notion', action: 'allow', selector: { kind: 'name', value: NOTION } },
			] satisfies PolicyRule[];
			await putInstancePolicy(NODE_ROUTE, before);

			const response = await patchAccess(
				NODE_ROUTE,
				types.map((type) => ({ type, access: 'deny' })),
				1,
			);

			expect(response.statusCode).toBe(400);
			expect(response.body.message).toContain('virusTotalApi');
			expect(await instancePolicy(NODE_ROUTE)).toMatchObject({ version: 1, rules: before });
		},
	);

	test('rejects a tool variant of a tool variant with 400 and changes nothing', async () => {
		nodeTypes.resolveBaseName.mockImplementation(fakeResolveBaseName([SLACK]));
		const before = [
			{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } },
		] satisfies PolicyRule[];
		await putInstancePolicy(NODE_ROUTE, before);

		const response = await patchAccess(
			NODE_ROUTE,
			[
				{ type: `${SLACK}ToolTool`, access: 'allow' },
				{ type: `${SLACK}Tool`, access: 'deny' },
			],
			1,
		);

		expect(response.statusCode).toBe(400);
		expect(response.body.message).toContain('itself a tool variant');
		expect(await instancePolicy(NODE_ROUTE)).toMatchObject({ version: 1, rules: before });
	});

	test('accepts a tool variant of a real node', async () => {
		nodeTypes.resolveBaseName.mockImplementation(fakeResolveBaseName([SLACK]));

		const response = await patchAccess(NODE_ROUTE, [{ type: `${SLACK}Tool`, access: 'deny' }], 0);

		expect(response.statusCode).toBe(200);
	});

	test('rejects with 409 a write that lands between the read and the locked write', async () => {
		const service = Container.get(TypeAvailabilityPolicyService);
		const concurrentRules = [
			{ id: 'deny-notion', action: 'deny', selector: { kind: 'name', value: NOTION } },
		] satisfies PolicyRule[];
		const read = service.getEffectivePolicy.bind(service);
		const spy = vi.spyOn(service, 'getEffectivePolicy').mockImplementationOnce(async (...args) => {
			const policy = await read(...args);
			await service.setEffectivePolicy(
				NODE_TYPES_KIND,
				null,
				{ rules: concurrentRules, defaultAction: 'allow' },
				0,
				owner.id,
			);
			return policy;
		});

		try {
			const response = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'deny' }], 0);

			expect(response.statusCode).toBe(409);
			expect(await instancePolicy(NODE_ROUTE)).toMatchObject({
				version: 1,
				rules: concurrentRules,
			});
		} finally {
			spy.mockRestore();
		}
	});

	test('keeps the version when the rules do not change, so the next write still applies', async () => {
		const first = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'deny' }], 0);
		expect(first.body.data.version).toBe(1);

		const repeated = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'deny' }], 1);

		expect(repeated.statusCode).toBe(200);
		expect(repeated.body.data).toMatchObject({ version: 1, rules: first.body.data.rules });

		const next = await patchAccess(NODE_ROUTE, [{ type: NOTION, access: 'deny' }], 1);
		expect(next.statusCode).toBe(200);
		expect(next.body.data.version).toBe(2);
	});

	test('inherit on a type that no rule names creates no scope', async () => {
		const response = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'inherit' }], 0);

		expect(response.statusCode).toBe(200);
		expect(response.body.data).toMatchObject({ scopeId: null, version: 0, rules: [] });
		expect(await instancePolicy(NODE_ROUTE)).toMatchObject({ scopeId: null, version: 0 });
	});

	test('rejects a stale version with 409 and changes nothing', async () => {
		await putInstancePolicy(NODE_ROUTE, [
			{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } },
		]);

		const response = await patchAccess(NODE_ROUTE, [{ type: SLACK, access: 'allow' }], 0);

		expect(response.statusCode).toBe(409);
		expect(await instancePolicy(NODE_ROUTE)).toMatchObject({
			version: 1,
			rules: [{ id: 'deny-slack', action: 'deny', selector: { kind: 'name', value: SLACK } }],
		});
	});

	test('rejects a scope with several attached documents with 409 and changes nothing', async () => {
		await putInstancePolicy(NODE_ROUTE, []);
		const agent = testServer.authAgentFor(owner);
		const policy = await instancePolicy(NODE_ROUTE);
		const documents = await agent.get(`${NODE_ROUTE}/policies`);
		const second = await agent.post(`${NODE_ROUTE}/policies`).send({ rules: [] });
		const attached = await agent.put(`${NODE_ROUTE}/scopes/${policy.scopeId}/attachments`).send({
			attachments: [
				{ policyId: documents.body.data[0].id, priority: 0, isFloor: false },
				{ policyId: second.body.data.policy.id, priority: 1, isFloor: false },
			],
			version: policy.version,
		});
		expect(attached.statusCode).toBe(200);

		const response = await patchAccess(
			NODE_ROUTE,
			[{ type: SLACK, access: 'deny' }],
			attached.body.data.version,
		);

		expect(response.statusCode).toBe(409);
		expect(response.body.message).toContain('2 attached documents');
		expect(await instancePolicy(NODE_ROUTE)).toMatchObject({
			version: attached.body.data.version,
			rules: [],
		});
	});
});

describe('PATCH /instance/access returns the access of the version that it wrote', () => {
	const BROWSERLESS = 'n8n-nodes-browserless.browserless';

	const readAccess = async (route: string, query: Record<string, string> = {}): Promise<unknown> =>
		(await testServer.authAgentFor(owner).get(`${route}/instance/access`).query(query)).body.data;

	test.each([
		[NODE_ROUTE, SLACK],
		[CREDENTIAL_ROUTE, 'slackApi'],
	])('%s/instance/access returns what a read after the write returns', async (route, type) => {
		const response = await testServer
			.authAgentFor(owner)
			.patch(`${route}/instance/access`)
			.send({ changes: [{ type, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.access.version).toBe(response.body.data.version);
		expect(response.body.data.access).toEqual(await readAccess(route));
	});

	test.each([
		[NODE_ROUTE, SLACK],
		[CREDENTIAL_ROUTE, 'slackApi'],
	])(
		'%s/instance/access returns what a read returns after a save that updates the policy',
		async (route, type) => {
			const first = await testServer
				.authAgentFor(owner)
				.patch(`${route}/instance/access`)
				.send({ changes: [{ type, access: 'deny' }], version: 0 });
			expect(first.statusCode).toBe(200);

			const response = await testServer
				.authAgentFor(owner)
				.patch(`${route}/instance/access`)
				.send({ changes: [{ type, access: 'allow' }], version: first.body.data.version });

			expect(response.statusCode).toBe(200);
			expect(response.body.data.version).toBe(first.body.data.version + 1);
			expect(response.body.data.access.version).toBe(response.body.data.version);
			expect(response.body.data.access).toEqual(await readAccess(route));
		},
	);

	test.each([
		[NODE_ROUTE, SLACK],
		[CREDENTIAL_ROUTE, 'slackApi'],
	])(
		'%s/instance/access returns the access of the read version when nothing changes',
		async (route, type) => {
			const response = await testServer
				.authAgentFor(owner)
				.patch(`${route}/instance/access`)
				.send({ changes: [{ type, access: 'inherit' }], version: 0 });

			expect(response.statusCode).toBe(200);
			expect(response.body.data.version).toBe(0);
			expect(response.body.data.access).toEqual(await readAccess(route));
		},
	);

	test('lists the community nodes that are not installed when the request asks for them', async () => {
		uninstalledCommunityNodes.list.mockResolvedValue([
			{ name: BROWSERLESS, displayName: 'Browserless' },
		]);
		const query = { includeUninstalledCommunityTypes: 'true' };

		const response = await testServer
			.authAgentFor(owner)
			.patch(`${NODE_ROUTE}/instance/access`)
			.query(query)
			.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.access.uninstalledCommunityTypes).toEqual([
			{ name: BROWSERLESS, access: 'allow', matchedRuleId: null, displayName: 'Browserless' },
		]);
		expect(response.body.data.access).toEqual(await readAccess(NODE_ROUTE, query));
	});

	test('reads no catalog when the request does not ask for it', async () => {
		const response = await testServer
			.authAgentFor(owner)
			.patch(`${NODE_ROUTE}/instance/access`)
			.send({ changes: [{ type: SLACK, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(200);
		expect(uninstalledCommunityNodes.list).not.toHaveBeenCalled();
		expect(response.body.data.access.uninstalledCommunityTypes).toEqual([]);
	});

	test('keeps a row for a hidden node type that the write names', async () => {
		hiddenNodeTypes.get.mockResolvedValue(new Set([GMAIL]));

		const response = await testServer
			.authAgentFor(owner)
			.patch(`${NODE_ROUTE}/instance/access`)
			.send({ changes: [{ type: GMAIL, access: 'deny' }], version: 0 });

		expect(response.statusCode).toBe(200);
		expect(response.body.data.access.types.map(({ name }: { name: string }) => name)).toEqual([
			SLACK,
			NOTION,
			GMAIL,
		]);
	});
});

describe('GET /project-access', () => {
	const NOTION_TRIGGER = 'n8n-nodes-base.notionTrigger';
	const ANTHROPIC = '@n8n/n8n-nodes-langchain.lmChatAnthropic';
	const NODE_TYPES = [SLACK, NOTION, NOTION_TRIGGER, ANTHROPIC];

	const rule = (id: string, action: 'allow' | 'deny', value: string): PolicyRule => ({
		id,
		action,
		selector: { kind: 'name', value },
	});

	async function putProjectPolicy(
		kind: 'node' | 'credential',
		projectId: string,
		rules: PolicyRule[],
	) {
		const response = await testServer
			.authAgentFor(owner)
			.put(`/projects/${projectId}/${kind}-type-policies/project`)
			.send({ rules, defaultAction: 'allow', version: 0 });
		expect(response.statusCode).toBe(200);
	}

	const requestProjectAccess = (route: string, query: { name?: string }, user = owner) =>
		testServer.authAgentFor(user).get(`${route}/project-access`).query(query);

	async function projectAccess(route: string, name: string) {
		const response = await requestProjectAccess(route, { name });
		expect(response.statusCode).toBe(200);
		return response.body.data as TypeProjectAccessResponse;
	}

	const accessOf = (response: TypeProjectAccessResponse, projectId: string) =>
		response.projects.find((project) => project.projectId === projectId);

	beforeEach(() => {
		nodeTypes.getKnownTypes.mockReturnValue(knownTypes(NODE_TYPES));
		// The unknown-name check reads this registry; the mock above does not reach it.
		Object.defineProperty(Container.get(LoadNodesAndCredentials), 'knownNodes', {
			configurable: true,
			value: knownTypes(NODE_TYPES),
		});
	});

	afterEach(() => {
		delete (Container.get(LoadNodesAndCredentials) as { knownNodes?: unknown }).knownNodes;
	});

	test('an instance deny locks the type in every team project, even with a project allow', async () => {
		const projects = await Promise.all(
			Array.from({ length: 9 }, async (_, i) => await createTeamProject(`Team ${i}`)),
		);
		await putInstancePolicy(NODE_ROUTE, [rule('i1', 'deny', NOTION_TRIGGER)]);
		await putProjectPolicy('node', projects[0].id, [rule('p1', 'allow', NOTION_TRIGGER)]);

		const response = await projectAccess(NODE_ROUTE, NOTION_TRIGGER);

		expect(response.instance).toEqual({
			name: NOTION_TRIGGER,
			access: 'deny',
			matchedRuleId: 'i1',
		});
		for (const project of projects) {
			expect(accessOf(response, project.id)).toEqual({
				projectId: project.id,
				access: 'deny',
				source: 'instance-lock',
			});
		}
	});

	test('a project deny shows as set by the project; the others follow the instance', async () => {
		const restricting = await createTeamProject('Restricting');
		const other = await createTeamProject('Other');
		await putProjectPolicy('node', restricting.id, [rule('p1', 'deny', NOTION)]);

		const response = await projectAccess(NODE_ROUTE, NOTION);

		expect(accessOf(response, restricting.id)).toMatchObject({ access: 'deny', source: 'project' });
		expect(accessOf(response, other.id)).toMatchObject({ access: 'allow', source: 'instance' });
	});

	test('leaves out a personal project', async () => {
		const personal = await getPersonalProject(owner);

		const response = await projectAccess(NODE_ROUTE, NOTION);

		expect(accessOf(response, personal.id)).toBeUndefined();
	});

	test('a credential extends deny locks the credentials that extend it', async () => {
		const project = await createTeamProject('Credentials');
		await putInstancePolicy(CREDENTIAL_ROUTE, [
			{ id: 'i1', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } },
		]);

		const response = await projectAccess(CREDENTIAL_ROUTE, 'googleSheetsOAuth2Api');

		expect(accessOf(response, project.id)).toMatchObject({
			access: 'deny',
			source: 'instance-lock',
		});
	});

	test('accepts a node name with a slash', async () => {
		const project = await createTeamProject('Slash');
		await putProjectPolicy('node', project.id, [rule('p1', 'deny', ANTHROPIC)]);

		const response = await projectAccess(NODE_ROUTE, ANTHROPIC);

		expect(accessOf(response, project.id)).toMatchObject({ access: 'deny', source: 'project' });
	});

	test.each([
		{ route: NODE_ROUTE, name: 'n8n-nodes-base.doesNotExist' },
		{ route: NODE_ROUTE, name: 'slackApi' },
		{ route: CREDENTIAL_ROUTE, name: SLACK },
		{ route: NODE_ROUTE, name: 'toString' },
		{ route: CREDENTIAL_ROUTE, name: 'toString' },
	])('$route/project-access returns 404 for the unknown name $name', async ({ route, name }) => {
		expect((await requestProjectAccess(route, { name })).statusCode).toBe(404);
	});

	test.each([
		{ case: 'no name', query: {} },
		{ case: 'an empty name', query: { name: '' } },
		{ case: 'a name over 255 characters', query: { name: 'x'.repeat(256) } },
	])('returns 400 for $case', async ({ query }) => {
		expect((await requestProjectAccess(NODE_ROUTE, query)).statusCode).toBe(400);
	});

	test.each([
		{ route: NODE_ROUTE, name: SLACK, otherScope: 'credentialTypePolicy:manage' },
		{ route: CREDENTIAL_ROUTE, name: 'slackApi', otherScope: 'nodeTypePolicy:manage' },
	])(
		'$route/project-access rejects a user with only $otherScope with 403',
		async ({ route, name, otherScope }) => {
			const role = await createCustomRoleWithScopeSlugs([otherScope], { roleType: 'global' });
			const user = await createUser({ role });

			expect((await requestProjectAccess(route, { name }, user)).statusCode).toBe(403);
		},
	);

	test.each([
		{ route: NODE_ROUTE, name: SLACK },
		{ route: CREDENTIAL_ROUTE, name: 'slackApi' },
	])('$route/project-access rejects a member with 403', async ({ route, name }) => {
		expect((await requestProjectAccess(route, { name }, member)).statusCode).toBe(403);
	});

	test.each([
		{ route: NODE_ROUTE, name: SLACK },
		{ route: CREDENTIAL_ROUTE, name: 'slackApi' },
	])('$route/project-access rejects an owner with 403 when unlicensed', async ({ route, name }) => {
		testServer.license.disable(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);

		expect((await requestProjectAccess(route, { name })).statusCode).toBe(403);
	});
});
