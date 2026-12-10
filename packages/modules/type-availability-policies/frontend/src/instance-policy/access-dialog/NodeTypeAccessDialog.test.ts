import type { PolicyAction } from '@n8n/api-types';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import type { INodeTypeDescription } from 'n8n-workflow';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NodeTypeAccessDialog from './NodeTypeAccessDialog.vue';
import TypeAccessDialog from './TypeAccessDialog.vue';
import { typeAccessSelectStub } from '../../__tests__/mocks';
import { useInstancePolicyStore } from '../instance-policy.store';
import { useRestrictReviewStore } from '../../policy-access/restrict-review/restrict-review.store';
import { useInstanceTypeAccessScope } from '../useInstanceTypeAccessScope';

const mocks = vi.hoisted(() => ({
	fetchInstancePolicy: vi.fn(),
	fetchInstanceAccess: vi.fn(),
	setInstanceTypeAccess: vi.fn(),
	fetchNodeTypeUsage: vi.fn(),
	fetchCredentialTypeUsage: vi.fn(),
}));

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));

vi.mock('../../type-availability-policies.api', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...mocks,
}));

vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost', pushRef: 'test' } }),
}));

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nDialog: {
			name: 'N8nDialog',
			props: ['open', 'header'],
			template: '<div v-if="open"><h2>{{ header }}</h2><slot /></div>',
		},
	};
});

function nodeType(name: string, displayName: string, credentials: string[] = []) {
	return {
		name,
		displayName,
		version: 1,
		credentials: credentials.map((credential) => ({ name: credential })),
	} as INodeTypeDescription;
}

const NODE_WITH_ACTIONS = {
	...nodeType('n8n-nodes-base.withActions', 'With Actions'),
	properties: [
		{
			name: 'resource',
			options: [{ name: 'Page', value: 'page' }],
		},
		{
			name: 'operation',
			displayOptions: { show: { resource: ['page'] } },
			options: [
				{ name: 'Create', value: 'create', action: 'Create a page' },
				{ name: 'Get', value: 'get', action: 'Get a page' },
			],
		},
	],
} as unknown as INodeTypeDescription;

const NODE_TYPES = [
	nodeType('n8n-nodes-base.notion', 'Notion', ['notionApi', 'notionOAuth2Api', 'httpHeaderAuth']),
	nodeType('n8n-nodes-base.notionTrigger', 'Notion Trigger', ['notionApi']),
	nodeType('n8n-nodes-base.gmail', 'Gmail', ['googleApi', 'gmailOAuth2']),
	nodeType('n8n-nodes-base.googleDrive', 'Google Drive', ['googleApi']),
	nodeType('n8n-nodes-base.hackerNews', 'Hacker News'),
	nodeType('n8n-nodes-base.httpRequest', 'HTTP Request', ['httpHeaderAuth']),
	nodeType('n8n-nodes-base.many', 'Many', ['manyApi']),
	NODE_WITH_ACTIONS,
	...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((letter) =>
		nodeType(`n8n-nodes-base.other${letter}`, `Other ${letter}`, ['manyApi']),
	),
];

const CREDENTIAL_NAMES: Record<string, string> = {
	notionApi: 'Notion API',
	notionOAuth2Api: 'Notion OAuth2 API',
	googleApi: 'Google Service Account API',
	gmailOAuth2: 'Gmail OAuth2 API',
};

const access = (kind: string, byName: Record<string, PolicyAction>, version = 1) => ({
	scopeId: null,
	version,
	defaultAction: 'allow',
	types: Object.entries(byName).map(([name, action]) => ({
		name,
		access: action,
		matchedRuleId: null,
	})),
	kind,
});

const NODE_ACCESS = {
	'n8n-nodes-base.notion': 'allow',
	'n8n-nodes-base.notionTrigger': 'allow',
} as const;

const CREDENTIAL_ACCESS = { notionApi: 'deny', notionOAuth2Api: 'allow' } as const;

/** A saved write at `version`, with the access of each type of `kind` after `changes`. */
const written = (
	kind: string,
	changes: ReadonlyArray<{ type: string; access: PolicyAction }>,
	version = 2,
) => ({
	scopeId: null,
	rules: [],
	defaultAction: 'allow',
	version,
	warnings: [],
	access: access(
		kind,
		{
			...(kind === 'node' ? NODE_ACCESS : CREDENTIAL_ACCESS),
			...Object.fromEntries(changes.map(({ type, access }) => [type, access])),
		},
		version,
	),
});

const renderDialog = createComponentRenderer(NodeTypeAccessDialog, {
	global: { stubs: { TypeAccessSelect: typeAccessSelectStub } },
});

// The access dialog of a policy page makes the scope when it opens, so a test of that opening renders it.
const renderPageDialog = createComponentRenderer(TypeAccessDialog, {
	global: { stubs: { TypeAccessSelect: typeAccessSelectStub } },
});

/** The dialog opens on the Actions tab. Most tests look at the related types, so they open that tab. */
async function setup(
	name: string,
	scopes: Scope[] = ['nodeTypePolicy:manage', 'credentialTypePolicy:manage'],
	tab: 'actions' | 'related' = 'related',
) {
	const pinia = createTestingPinia({ stubActions: false });
	useSettingsStore().isModuleActive = vi.fn(() => true);
	useRBACStore().setGlobalScopes(scopes);
	await useInstancePolicyStore().load(
		scopes.includes('credentialTypePolicy:manage') ? ['node', 'credential'] : ['node'],
	);
	const rendered = renderDialog({
		pinia,
		props: { nodeType: name, scope: useInstanceTypeAccessScope(), open: true },
	});
	// Lets the dialog finish loading the node and credential types.
	await new Promise((resolve) => setTimeout(resolve));
	if (tab === 'related') {
		await fireEvent.mouseDown(
			rendered.getByRole('tab', { name: /^Related nodes and credentials/ }),
		);
		await waitFor(() => expect(rendered.queryByTestId('node-type-access-actions')).toBeNull());
	}
	return rendered;
}

const usageIn = (section: HTMLElement) =>
	within(section)
		.queryAllByTestId('type-access-item-usage')
		.map((line) => line.textContent?.trim());

describe('NodeTypeAccessDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchInstancePolicy.mockImplementation(async () => ({
			scopeId: null,
			rules: [],
			defaultAction: 'allow',
			version: 1,
		}));
		mocks.fetchInstanceAccess.mockImplementation(async (_context, kind: string) =>
			access(kind, kind === 'node' ? NODE_ACCESS : CREDENTIAL_ACCESS),
		);
		mocks.setInstanceTypeAccess.mockImplementation(
			async (_context, kind: string, { changes }: { changes: Parameters<typeof written>[1] }) =>
				written(kind, changes),
		);
		mocks.fetchNodeTypeUsage.mockResolvedValue({
			'n8n-nodes-base.notion': { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 },
		});
		mocks.fetchCredentialTypeUsage.mockResolvedValue({
			notionApi: { uses: 1, workflows: 1, activeWorkflows: 0, projects: 1 },
		});
		componentRegistry.register('node-type-icon', {
			props: ['nodeType', 'size'],
			template: '<span data-test-id="node-icon" :data-type="nodeType?.name" />',
		});
		componentRegistry.register('credential-type-icon', {
			props: ['credentialTypeName', 'size'],
			template: '<span data-test-id="credential-icon" :data-type="credentialTypeName" />',
		});
		capabilityRegistry.provide(capabilities.typeDescriptions, {
			load: vi.fn(async () => {}),
			nodeTypes: () => NODE_TYPES,
			toolNodeTypes: async () => [],
			credentialTypeDisplayName: (name: string) => CREDENTIAL_NAMES[name],
		});
	});

	afterEach(() => {
		capabilityRegistry.clear();
		componentRegistry.clear();
	});

	it('lists the actions of the node with the access of the node, and does not let them change', async () => {
		mocks.fetchInstanceAccess.mockImplementation(async (_context, kind: string) =>
			kind === 'node' ? access(kind, { 'n8n-nodes-base.withActions': 'deny' }) : access(kind, {}),
		);
		const { getByTestId, getAllByTestId } = await setup(
			'n8n-nodes-base.withActions',
			undefined,
			'actions',
		);

		const section = getByTestId('node-type-access-actions');
		expect(within(section).getByText('Page')).toBeInTheDocument();
		const selects = getAllByTestId('node-action-access');
		expect(selects.map((el) => [el.textContent, el.dataset.value])).toEqual([
			['Create a page', 'deny'],
			['Get a page', 'deny'],
		]);
		selects.forEach((el) => expect(el).toBeDisabled());
	});

	it('shows an empty state on the actions tab of a node without actions', async () => {
		const { getByRole, getByTestId, queryByTestId } = await setup(
			'n8n-nodes-base.notion',
			undefined,
			'actions',
		);

		expect(getByRole('tab', { name: /^Actions\s*0$/ })).toBeInTheDocument();
		expect(getByTestId('node-type-access-actions')).toHaveTextContent(
			'Notion has no individual actions. The access above applies to the node as a whole.',
		);
		expect(queryByTestId('node-type-access-related-node')).not.toBeInTheDocument();
	});

	it('switches between the actions tab and the related tab', async () => {
		const { getByRole, getByTestId, queryByTestId } = await setup(
			'n8n-nodes-base.withActions',
			undefined,
			'actions',
		);
		expect(getByTestId('node-type-access-actions')).toBeInTheDocument();
		expect(getByRole('tab', { name: /^Actions/ })).toHaveAttribute(
			'aria-controls',
			getByRole('tabpanel').id,
		);

		await fireEvent.mouseDown(getByRole('tab', { name: /^Related nodes and credentials/ }));
		await waitFor(() => expect(queryByTestId('node-type-access-actions')).not.toBeInTheDocument());

		await fireEvent.mouseDown(getByRole('tab', { name: /^Actions/ }));
		await waitFor(() => expect(getByTestId('node-type-access-actions')).toBeInTheDocument());
	});

	it('does not show who sets the access on the instance policy', async () => {
		const { getAllByTestId, queryAllByTestId } = await setup('n8n-nodes-base.notion');

		await waitFor(() => expect(getAllByTestId('type-access-item').length).toBeGreaterThan(1));
		expect(queryAllByTestId('type-access-item-set-by')).toHaveLength(0);
	});

	it('shows the actions with the allowed access of the node, and locks them', async () => {
		mocks.fetchInstanceAccess.mockImplementation(async (_context, kind: string) =>
			kind === 'node' ? access(kind, { 'n8n-nodes-base.withActions': 'allow' }) : access(kind, {}),
		);
		const { getAllByTestId } = await setup('n8n-nodes-base.withActions', undefined, 'actions');

		const selects = getAllByTestId('node-action-access');
		expect(selects.map((el) => el.dataset.value)).toEqual(['allow', 'allow']);

		selects.forEach((el) => expect(el).toBeDisabled());
	});

	it('shows the icon of the node and of each related type', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');

		expect(within(getByTestId('node-type-access-node')).getByTestId('node-icon')).toHaveAttribute(
			'data-type',
			'n8n-nodes-base.notion',
		);
		expect(
			within(getByTestId('node-type-access-related-node')).getByTestId('node-icon'),
		).toHaveAttribute('data-type', 'n8n-nodes-base.notionTrigger');
		expect(
			within(getByTestId('node-type-access-related-credential'))
				.getAllByTestId('credential-icon')
				.map((icon) => icon.dataset.type),
		).toEqual(['notionApi', 'notionOAuth2Api']);
	});

	it('names a community node that is not installed and shows its catalog icon', async () => {
		const BROWSERLESS = 'n8n-nodes-browserless.browserless';
		mocks.fetchInstanceAccess.mockImplementation(async (_context, kind: string) =>
			kind === 'node'
				? {
						...access(kind, { 'n8n-nodes-base.notion': 'allow' }),
						uninstalledCommunityTypes: [
							{
								name: BROWSERLESS,
								access: 'deny',
								matchedRuleId: null,
								displayName: 'Browserless',
								iconUrl: 'https://cdn.example.com/browserless.svg',
							},
						],
					}
				: access(kind, { notionApi: 'deny' }),
		);

		const { getByText, getByTestId } = await setup(BROWSERLESS);

		expect(getByText('Browserless node access')).toBeInTheDocument();
		const node = getByTestId('node-type-access-node');
		expect(node.querySelector('img')).toHaveAttribute(
			'src',
			'https://cdn.example.com/browserless.svg',
		);
		expect(within(node).queryByTestId('node-icon')).not.toBeInTheDocument();
		expect(within(node).getByTestId('type-access-select')).toHaveAttribute('data-value', 'deny');
		expect(usageIn(node)).toEqual(['Not used in any workflow']);
		expect(getByTestId('node-type-access-empty')).toBeInTheDocument();
	});

	it('shows the node with its access, and its related nodes and credentials', async () => {
		const { getByText, getByTestId } = await setup('n8n-nodes-base.notion');

		expect(getByText('Notion node access')).toBeInTheDocument();
		expect(
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
		).toHaveAttribute('data-value', 'allow');

		const nodes = within(getByTestId('node-type-access-related-node')).getAllByTestId(
			'type-access-select',
		);
		expect(nodes.map((el) => [el.textContent, el.dataset.value])).toEqual([
			['Notion Trigger', 'allow'],
		]);

		const credentials = within(getByTestId('node-type-access-related-credential')).getAllByTestId(
			'type-access-select',
		);
		expect(credentials.map((el) => [el.textContent, el.dataset.value])).toEqual([
			['Notion API', 'deny'],
			['Notion OAuth2 API', 'allow'],
		]);
	});

	it('shows the usage of the node and of each related type', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');

		expect(usageIn(getByTestId('node-type-access-node'))).toEqual([
			'Used 3 times across 2 workflows · 1 active',
		]);
		expect(usageIn(getByTestId('node-type-access-related-node'))).toEqual([
			'Not used in any workflow',
		]);
		expect(usageIn(getByTestId('node-type-access-related-credential'))).toEqual([
			'Used 1 time across 1 workflow · 0 active',
			'Not used in any workflow',
		]);
	});

	it('shows no usage of credential types to a user who cannot manage them', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion', ['nodeTypePolicy:manage']);

		expect(usageIn(getByTestId('node-type-access-node'))).toEqual([
			'Used 3 times across 2 workflows · 1 active',
		]);
		expect(usageIn(getByTestId('node-type-access-related-credential'))).toEqual([]);
		expect(mocks.fetchCredentialTypeUsage).not.toHaveBeenCalled();
	});

	it('shows no usage of a kind whose counts do not load, and the usage of the other kind', async () => {
		mocks.fetchNodeTypeUsage.mockRejectedValue(new Error('offline'));
		const { getByTestId } = await setup('n8n-nodes-base.notion');

		expect(usageIn(getByTestId('node-type-access-node'))).toEqual([]);
		expect(usageIn(getByTestId('node-type-access-related-node'))).toEqual([]);
		expect(usageIn(getByTestId('node-type-access-related-credential'))).toEqual([
			'Used 1 time across 1 workflow · 0 active',
			'Not used in any workflow',
		]);
		expect(
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
		).toHaveAttribute('data-value', 'allow');
	});

	it('does not relate Gmail to other Google nodes through the shared Google credential', async () => {
		const { queryByTestId, getByTestId } = await setup('n8n-nodes-base.gmail');

		expect(queryByTestId('node-type-access-related-node')).not.toBeInTheDocument();
		expect(getByTestId('node-type-access-related-credential')).toHaveTextContent(
			'Google Service Account API',
		);
	});

	it('shows an empty state for a node type with no related types', async () => {
		const { getByTestId, queryByTestId } = await setup('n8n-nodes-base.hackerNews');

		expect(getByTestId('node-type-access-empty')).toHaveTextContent(
			'No other nodes or credentials are related to Hacker News.',
		);
		expect(queryByTestId('node-type-access-related-node')).not.toBeInTheDocument();
	});

	it('explains that HTTP Request can use almost any credential type', async () => {
		const { getByTestId, queryByTestId } = await setup('n8n-nodes-base.httpRequest');

		expect(getByTestId('node-type-access-any-credential')).toHaveTextContent('HTTP Request');
		expect(queryByTestId('node-type-access-empty')).not.toBeInTheDocument();
	});

	it('shows six items per section and the rest on request', async () => {
		const { getByTestId, getByText } = await setup('n8n-nodes-base.many');
		const nodes = () =>
			within(getByTestId('node-type-access-related-node')).getAllByTestId('type-access-item');

		expect(nodes()).toHaveLength(6);
		await fireEvent.click(getByText('And 2 more…'));

		expect(nodes()).toHaveLength(8);
	});

	it('saves only the changed related credential type, not the node type', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const notionOAuth = within(getByTestId('node-type-access-related-credential')).getAllByTestId(
			'type-access-select',
		)[1];

		await fireEvent.click(notionOAuth);

		await waitFor(() => expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1));
		expect(mocks.setInstanceTypeAccess).toHaveBeenCalledWith(
			expect.anything(),
			'credential',
			{ changes: [{ type: 'notionOAuth2Api', access: 'deny' }], version: 1 },
			undefined,
		);
	});

	it('shows credential types without access for a user who cannot manage them', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion', ['nodeTypePolicy:manage']);
		const credentials = getByTestId('node-type-access-related-credential');

		expect(credentials).toHaveTextContent('Notion API');
		expect(within(credentials).queryByTestId('type-access-select')).not.toBeInTheDocument();
		expect(
			within(getByTestId('node-type-access-related-node')).getByTestId('type-access-select'),
		).toBeInTheDocument();
	});

	it('reads the access again on open when an earlier read failed', async () => {
		const pinia = createTestingPinia({ stubActions: false });
		useSettingsStore().isModuleActive = vi.fn(() => true);
		useRBACStore().setGlobalScopes(['nodeTypePolicy:manage']);
		mocks.fetchInstanceAccess.mockRejectedValueOnce(new Error('offline'));
		await useInstancePolicyStore().load(['node']);

		const { getByTestId } = renderPageDialog({
			pinia,
			props: {
				kind: 'node',
				name: 'n8n-nodes-base.notion',
				useScope: useInstanceTypeAccessScope,
				open: true,
			},
		});

		await waitFor(() =>
			expect(
				within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
			).toHaveAttribute('data-value', 'allow'),
		);
	});

	it('closes on Done', async () => {
		const { getByTestId, emitted } = await setup('n8n-nodes-base.notion');

		await fireEvent.click(getByTestId('node-type-access-done'));

		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('shows the chosen access while the save runs, and the saved access again when it fails', async () => {
		const save = createDeferredPromise<never>();
		mocks.setInstanceTypeAccess.mockReturnValue(save.promise);
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const notionOAuth = () =>
			within(getByTestId('node-type-access-related-credential')).getAllByTestId(
				'type-access-select',
			)[1];

		await fireEvent.click(notionOAuth());
		await waitFor(() => expect(notionOAuth()).toHaveAttribute('data-value', 'deny'));
		save.reject(new Error('offline'));

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				new Error('offline'),
				'Could not save the policy',
			),
		);
		await waitFor(() => expect(notionOAuth()).toHaveAttribute('data-value', 'allow'));
	});

	it('shows the chosen access of the node on its actions while the save runs', async () => {
		mocks.fetchInstanceAccess.mockImplementation(async (_context, kind: string) =>
			kind === 'node' ? access(kind, { 'n8n-nodes-base.withActions': 'allow' }) : access(kind, {}),
		);
		const save = createDeferredPromise<never>();
		mocks.setInstanceTypeAccess.mockReturnValue(save.promise);
		const { getByTestId, getAllByTestId } = await setup(
			'n8n-nodes-base.withActions',
			undefined,
			'actions',
		);
		const actionValues = () => getAllByTestId('node-action-access').map((el) => el.dataset.value);
		expect(actionValues()).toEqual(['allow', 'allow']);

		await fireEvent.click(
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
		);

		await waitFor(() => expect(actionValues()).toEqual(['deny', 'deny']));
		expect(
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
		).toHaveAttribute('data-value', 'deny');
		// A save that ends ends the choice, so it must not outlive the test.
		save.reject(new Error('offline'));
		await waitFor(() => expect(toast.showError).toHaveBeenCalled());
	});

	it('claims no related types until the types load, and reports a failed load', async () => {
		capabilityRegistry.clear();
		capabilityRegistry.provide(capabilities.typeDescriptions, {
			load: vi.fn(async () => await Promise.reject(new Error('offline'))),
			nodeTypes: () => [],
			toolNodeTypes: async () => [],
			credentialTypeDisplayName: () => undefined,
		});
		const { queryByTestId } = await setup('n8n-nodes-base.notion');

		await waitFor(() => expect(toast.showError).toHaveBeenCalled());
		expect(queryByTestId('node-type-access-empty')).not.toBeInTheDocument();
	});

	it('keeps showing the latest choice when an earlier save on the same row ends', async () => {
		mocks.fetchNodeTypeUsage.mockResolvedValue({});
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		const firstSave = createDeferredPromise<unknown>();
		const secondSave = createDeferredPromise<unknown>();
		mocks.setInstanceTypeAccess
			.mockReturnValueOnce(firstSave.promise)
			.mockReturnValueOnce(secondSave.promise);
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const nodeSelect = () =>
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select');

		await fireEvent.click(nodeSelect());
		await waitFor(() => expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1));
		await fireEvent.click(nodeSelect());
		expect(nodeSelect()).toHaveAttribute('data-value', 'allow');

		// The server now holds the first choice, so only the pending second choice shows Allowed.
		firstSave.resolve(written('node', [{ type: 'n8n-nodes-base.notion', access: 'deny' }]));
		await waitFor(() => expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(2));

		expect(nodeSelect()).toHaveAttribute('data-value', 'allow');
		// The pending choice is shared by the whole file, so the save must end with the test.
		secondSave.reject(new Error('offline'));
		await waitFor(() => expect(toast.showError).toHaveBeenCalled());
	});

	it('asks before it restricts a node type in use, and keeps Allowed when the admin cancels', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const review = useRestrictReviewStore();
		const nodeSelect = () =>
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select');

		await fireEvent.click(nodeSelect());

		await waitFor(() =>
			expect(review.request).toEqual({
				kind: 'node',
				access: 'deny',
				name: 'n8n-nodes-base.notion',
				label: 'Notion',
				usage: { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 },
			}),
		);
		expect(nodeSelect()).toHaveAttribute('data-value', 'allow');

		review.resolve(false);
		await waitFor(() => expect(review.request).toBeNull());
		expect(nodeSelect()).toHaveAttribute('data-value', 'allow');
		expect(mocks.setInstanceTypeAccess).not.toHaveBeenCalled();
	});

	it('shows that a restriction waits for the usage counts', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const counts = createDeferredPromise<Record<string, unknown>>();
		mocks.fetchNodeTypeUsage.mockReturnValue(counts.promise);
		const nodeSelect = () =>
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select');

		await fireEvent.click(nodeSelect());

		await waitFor(() => expect(nodeSelect()).toHaveAttribute('data-loading', 'true'));

		counts.resolve({});
		await waitFor(() => expect(nodeSelect()).toHaveAttribute('data-loading', 'false'));
		await waitFor(() => expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1));
	});

	it('restricts a node type in use when the admin confirms', async () => {
		const { getByTestId } = await setup('n8n-nodes-base.notion');
		const review = useRestrictReviewStore();

		await fireEvent.click(
			within(getByTestId('node-type-access-node')).getByTestId('type-access-select'),
		);
		await waitFor(() => expect(review.request).not.toBeNull());
		review.resolve(true);

		await waitFor(() => expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1));
		expect(mocks.setInstanceTypeAccess).toHaveBeenCalledWith(
			expect.anything(),
			'node',
			{ changes: [{ type: 'n8n-nodes-base.notion', access: 'deny' }], version: 1 },
			{ includeUninstalledCommunityTypes: true },
		);
	});

	it('shows no Credentials tab advice to a user who cannot manage credential types', async () => {
		const { queryByTestId, getByTestId } = await setup('n8n-nodes-base.httpRequest', [
			'nodeTypePolicy:manage',
		]);

		expect(queryByTestId('node-type-access-any-credential')).not.toBeInTheDocument();
		expect(getByTestId('node-type-access-empty')).toBeInTheDocument();
	});
});
