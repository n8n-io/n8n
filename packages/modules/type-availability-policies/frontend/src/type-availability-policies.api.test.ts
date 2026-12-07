import type { IRestApiContext } from '@n8n/rest-api-client';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import {
	createProjectPolicy,
	deleteProjectPolicy,
	fetchCredentialTypeSummaries,
	fetchCredentialTypeUsage,
	fetchInstanceAccess,
	fetchInstancePolicy,
	fetchNodeTypeSummaries,
	fetchNodeTypeUsage,
	fetchProjectAccess,
	fetchProjectPolicies,
	fetchProjectPolicyByKind,
	fetchProjectTypeUsage,
	fetchProjectPolicy,
	fetchTypeProjectAccess,
	fetchTypeProjectPolicies,
	setInstanceTypeAccess,
	setProjectTypeAccess,
} from './type-availability-policies.api';

const { makeRestApiRequest, get } = vi.hoisted(() => ({
	makeRestApiRequest: vi.fn(),
	get: vi.fn(),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	makeRestApiRequest,
	get,
}));

const context: IRestApiContext = { baseUrl: 'http://localhost', pushRef: 'test' };

// The summaries are kept for each base URL, so each test reads from its own.
let instanceCount = 0;
const newBaseUrl = () => `/instance-${++instanceCount}/`;

describe('instance policy requests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		['node', '/node-type-policies/instance'],
		['credential', '/credential-type-policies/instance'],
	] as const)('reads the %s policy from %s', async (kind, endpoint) => {
		await fetchInstancePolicy(context, kind);

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', endpoint);
	});

	it.each([
		['node', '/node-type-policies/instance/access'],
		['credential', '/credential-type-policies/instance/access'],
	] as const)(
		'sends the access changes of the %s types to %s with the version',
		async (kind, endpoint) => {
			const body = { changes: [{ type: 'a', access: 'deny' as const }], version: 3 };

			await setInstanceTypeAccess(context, kind, body);

			expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'PATCH', endpoint, body);
		},
	);

	it('asks a save for the uninstalled community nodes in the query', async () => {
		const body = { changes: [{ type: 'a', access: 'deny' as const }], version: 3 };

		await setInstanceTypeAccess(context, 'node', body, { includeUninstalledCommunityTypes: true });

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'PATCH',
			'/node-type-policies/instance/access?includeUninstalledCommunityTypes=true',
			body,
		);
	});
});

describe('project policy requests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reads the team projects with their policy state', async () => {
		await fetchProjectPolicies(context);

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', '/project-policies');
	});

	it('adds a policy to one project', async () => {
		await createProjectPolicy(context, 'project-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'POST', '/project-policies', {
			projectId: 'project-1',
		});
	});

	it('reads both kinds of a project policy', async () => {
		const node = { scopeId: 'n', rules: [], defaultAction: 'allow', version: 4 };
		const credential = { scopeId: 'c', rules: [], defaultAction: 'allow', version: 0 };
		makeRestApiRequest.mockResolvedValueOnce(node).mockResolvedValueOnce(credential);

		await expect(fetchProjectPolicyByKind(context, 'project-1')).resolves.toEqual({
			node,
			credential,
		});
		expect(makeRestApiRequest).toHaveBeenNthCalledWith(
			1,
			context,
			'GET',
			'/projects/project-1/node-type-policies/project',
		);
		expect(makeRestApiRequest).toHaveBeenNthCalledWith(
			2,
			context,
			'GET',
			'/projects/project-1/credential-type-policies/project',
		);
	});

	it('deletes a project policy with the versions it read', async () => {
		await deleteProjectPolicy(context, 'project-1', {
			nodeTypesVersion: 4,
			credentialTypesVersion: 0,
		});

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'DELETE',
			'/project-policies/project-1',
			{ nodeTypesVersion: 4, credentialTypesVersion: 0 },
		);
	});
});

describe('project access requests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		['node', 'node-type-policies'],
		['credential', 'credential-type-policies'],
	] as const)('reads the %s policy of one project', async (kind, route) => {
		await fetchProjectPolicy(context, 'project-1', kind);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			`/projects/project-1/${route}/project`,
		);
	});

	it.each([
		['node', 'node-type-policies'],
		['credential', 'credential-type-policies'],
	] as const)(
		'reads the %s access list of one project from the access route',
		async (kind, route) => {
			await fetchProjectAccess(context, kind, 'project-1');

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				context,
				'GET',
				`/projects/project-1/${route}/project/access`,
			);
		},
	);

	it.each([
		['node', 'node-type-policies'],
		['credential', 'credential-type-policies'],
	] as const)('reads the %s usage of one project from the usage route', async (kind, route) => {
		await fetchProjectTypeUsage(context, kind, 'project-1');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			`/projects/project-1/${route}/usage`,
		);
	});

	it.each([
		['node', 'node-type-policies'],
		['credential', 'credential-type-policies'],
	] as const)(
		'sends the changes of a %s type to the access route of the project',
		async (kind, route) => {
			const body = { changes: [{ type: 'slackApi', access: 'inherit' as const }], version: 3 };

			await setProjectTypeAccess(context, kind, 'project-1', body);

			expect(makeRestApiRequest).toHaveBeenCalledWith(
				context,
				'PATCH',
				`/projects/project-1/${route}/project/access`,
				body,
			);
		},
	);
});

describe('instance access requests', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reads the credential access list from the access route', async () => {
		await fetchInstanceAccess(context, 'credential');

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/credential-type-policies/instance/access',
			undefined,
		);
	});

	it('asks for the community nodes that are not installed in the query', async () => {
		await fetchInstanceAccess(context, 'node', { includeUninstalledCommunityTypes: true });

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/node-type-policies/instance/access',
			{ includeUninstalledCommunityTypes: true },
		);
	});

	it.each([
		['node', '/node-type-policies/project-access'],
		['credential', '/credential-type-policies/project-access'],
	] as const)('reads the project access of one %s type by name', async (kind, path) => {
		await fetchTypeProjectAccess(context, kind, 'n8n-nodes-base.notionTrigger');

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', path, {
			name: 'n8n-nodes-base.notionTrigger',
		});
	});

	it('reads the credential type usage from the usage route', async () => {
		await fetchCredentialTypeUsage(context);

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			context,
			'GET',
			'/credential-type-policies/usage',
		);
	});

	it('reads the node type usage from the usage route', async () => {
		await fetchNodeTypeUsage(context);

		expect(makeRestApiRequest).toHaveBeenCalledWith(context, 'GET', '/node-type-policies/usage');
	});

	it('reads the project lists of each kind from the projects route', async () => {
		await fetchTypeProjectPolicies(context, 'node');
		await fetchTypeProjectPolicies(context, 'credential');

		expect(makeRestApiRequest).toHaveBeenNthCalledWith(
			1,
			context,
			'GET',
			'/node-type-policies/projects',
		);
		expect(makeRestApiRequest).toHaveBeenNthCalledWith(
			2,
			context,
			'GET',
			'/credential-type-policies/projects',
		);
	});

	it('reads the name, icon and parents of each credential type and skips malformed entries', async () => {
		get.mockResolvedValue([
			{
				name: 'bitlyApi',
				displayName: 'Bitly API',
				iconUrl: { light: 'icons/light.svg', dark: 'icons/dark.svg' },
				iconColor: 'blue',
				extends: ['oAuth2Api'],
				properties: [],
			},
			{ name: 'broken' },
			'notARecord',
		]);

		const baseUrl = newBaseUrl();
		const types = await fetchCredentialTypeSummaries(baseUrl);

		expect(get).toHaveBeenCalledWith(baseUrl, 'types/credentials.json');
		expect([...types]).toEqual([
			[
				'bitlyApi',
				{
					displayName: 'Bitly API',
					icon: undefined,
					iconUrl: { light: 'icons/light.svg', dark: 'icons/dark.svg' },
					iconColor: 'blue',
					extends: ['oAuth2Api'],
				},
			],
		]);
	});

	it('reads the file again while the server has not written it yet', async () => {
		vi.useFakeTimers();
		get
			.mockResolvedValueOnce({})
			.mockResolvedValue([{ name: 'bitlyApi', displayName: 'Bitly API' }]);

		const request = fetchCredentialTypeSummaries(newBaseUrl());
		await vi.runAllTimersAsync();

		expect([...(await request).keys()]).toEqual(['bitlyApi']);
		expect(get).toHaveBeenCalledTimes(2);
		vi.useRealTimers();
	});

	it('returns no credential types when the file never becomes a list', async () => {
		vi.useFakeTimers();
		get.mockResolvedValue({});

		const request = fetchCredentialTypeSummaries(newBaseUrl());
		await vi.runAllTimersAsync();

		expect((await request).size).toBe(0);
		expect(get).toHaveBeenCalledTimes(5);
		vi.useRealTimers();
	});

	it('reads the file once for each base URL', async () => {
		get.mockResolvedValue([{ name: 'bitlyApi', displayName: 'Bitly API' }]);
		const baseUrl = newBaseUrl();

		await fetchCredentialTypeSummaries(baseUrl);
		const types = await fetchCredentialTypeSummaries(baseUrl);

		expect([...types.keys()]).toEqual(['bitlyApi']);
		expect(get).toHaveBeenCalledTimes(1);
	});

	it('reads the file again after a failed read', async () => {
		get
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValue([{ name: 'bitlyApi', displayName: 'Bitly API' }]);
		const baseUrl = newBaseUrl();

		await expect(fetchCredentialTypeSummaries(baseUrl)).rejects.toThrow('offline');
		const types = await fetchCredentialTypeSummaries(baseUrl);

		expect([...types.keys()]).toEqual(['bitlyApi']);
	});
});

describe('node type summaries', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reads the latest version of each node type and skips malformed entries', async () => {
		get.mockResolvedValue([
			{ name: 'n8n-nodes-base.set', displayName: 'Set', version: [1, 2] },
			{
				name: 'n8n-nodes-base.set',
				displayName: 'Edit Fields (Set)',
				version: [3, 3.4],
				iconUrl: 'icons/set.svg',
			},
			{ name: 'n8n-nodes-base.set', displayName: 'Set (very old)', version: 0.5 },
			{
				name: 'n8n-nodes-base.slack',
				displayName: 'Slack',
				version: 2,
				icon: 'fa:slack',
				iconColor: 'purple',
			},
			{ name: 'n8n-nodes-base.internal', displayName: 'Internal', version: 1, hidden: true },
			{ name: 'broken' },
			'notARecord',
		]);

		const baseUrl = newBaseUrl();
		const types = await fetchNodeTypeSummaries(baseUrl);

		expect(get).toHaveBeenCalledWith(baseUrl, 'types/nodes.json');
		expect(Object.fromEntries(types)).toEqual({
			'n8n-nodes-base.set': {
				displayName: 'Edit Fields (Set)',
				hidden: false,
				icon: undefined,
				iconUrl: 'icons/set.svg',
				iconColor: undefined,
			},
			'n8n-nodes-base.slack': {
				displayName: 'Slack',
				hidden: false,
				icon: 'fa:slack',
				iconUrl: undefined,
				iconColor: 'purple',
			},
			'n8n-nodes-base.internal': {
				displayName: 'Internal',
				hidden: true,
				icon: undefined,
				iconUrl: undefined,
				iconColor: undefined,
			},
		});
	});

	it('reads the file once for each base URL, apart from the credential types', async () => {
		get.mockResolvedValue([{ name: 'n8n-nodes-base.slack', displayName: 'Slack', version: 1 }]);
		const baseUrl = newBaseUrl();

		await fetchNodeTypeSummaries(baseUrl);
		await fetchNodeTypeSummaries(baseUrl);
		await fetchCredentialTypeSummaries(baseUrl);

		expect(get).toHaveBeenCalledTimes(2);
		expect(get).toHaveBeenNthCalledWith(1, baseUrl, 'types/nodes.json');
		expect(get).toHaveBeenNthCalledWith(2, baseUrl, 'types/credentials.json');
	});
});
