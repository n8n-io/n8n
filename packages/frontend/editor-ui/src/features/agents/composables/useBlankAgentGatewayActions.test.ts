import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { AI_GATEWAY_MANAGED_TAG, type McpRegistryServerResponse } from '@n8n/api-types';

const fetchMcpRegistryCatalog = vi.fn();
const discoverRegistry = vi.fn();
const fetchWallet = vi.fn();
const aiGateway = { balance: 5 as number | undefined, fetchWallet };
const settings = { isAiGatewayEnabled: true };
const adoptionNudges = { isInExperiment: true, shouldShowNudges: true, trackExposure: vi.fn() };

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
}));
vi.mock('./useAgentMcpDiscovery', () => ({
	useAgentMcpDiscovery: () => ({ discoverRegistry }),
}));
vi.mock('@/app/stores/aiGateway.store', () => ({ useAiGatewayStore: () => aiGateway }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => ({ currentUserId: 'user-1' }) }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock(
	'@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store',
	() => ({ useGatewayCreditsAdoptionNudgesStore: () => adoptionNudges }),
);

import { useBlankAgentGatewayActions } from './useBlankAgentGatewayActions';

function action(name: string, title: string): McpRegistryServerResponse {
	return {
		slug: `n8n-connect-${name}`,
		nodeTypeName: `@n8n/mcp-registry.${name}`,
		title,
		description: `${title} with Gateway credits`,
		icons: [],
		status: 'active',
		aiGatewayKind: 'action',
		tags: [],
	} as unknown as McpRegistryServerResponse;
}

const searchTheWeb = action('search-the-web', 'Search the web');
const readWebPage = action('read-web-page', 'Read web page');
const findImages = action('find-images', 'Find images');

let scope: EffectScope | undefined;

function setup() {
	const isBlank = ref(true);
	const agentId = ref('agent-1');
	scope = effectScope();
	const result = scope.run(() =>
		useBlankAgentGatewayActions({ agentId, projectId: 'project-1', isBlank }),
	);
	if (!result) throw new Error('The composable did not run');
	return { ...result, isBlank, agentId };
}

describe('useBlankAgentGatewayActions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		aiGateway.balance = 5;
		settings.isAiGatewayEnabled = true;
		adoptionNudges.isInExperiment = true;
		adoptionNudges.shouldShowNudges = true;
		// Catalog order differs from the offer order on purpose.
		fetchMcpRegistryCatalog.mockResolvedValue([findImages, readWebPage, searchTheWeb]);
		discoverRegistry.mockImplementation(async ({ slug }: { slug: string }) => ({
			status: 'connected',
			connection: {
				url: `https://gateway.example/mcp/${slug}`,
				transport: 'streamableHttp',
				authentication: 'none',
				metadata: { nodeTypeName: `@n8n/mcp-registry.${slug}` },
			},
		}));
	});

	afterEach(() => {
		scope?.stop();
	});

	it('skips catalog requests outside the experiment', async () => {
		adoptionNudges.isInExperiment = false;
		setup();
		await flushPromises();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
	});

	it('offers the popular actions in their order, and leaves out the others', async () => {
		const { chips } = setup();
		await flushPromises();

		expect(chips.value.map(({ title }) => title)).toEqual(['Search the web', 'Read web page']);
		expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('blank_agent');
	});

	it('takes the card away once the Agent has a tool', async () => {
		const { chips, isBlank } = setup();
		await flushPromises();

		isBlank.value = false;

		expect(chips.value).toEqual([]);
	});

	it('offers nothing while Gateway credits are off', async () => {
		settings.isAiGatewayEnabled = false;
		const { chips } = setup();
		await flushPromises();

		expect(chips.value).toEqual([]);
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
	});

	it.each([0, undefined])('offers and counts nothing with a balance of %s', async (balance) => {
		aiGateway.balance = balance;
		const { chips } = setup();
		await flushPromises();

		expect(chips.value).toEqual([]);
		expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
	});

	// The control group counts as exposed, but sees no card.
	it('shows no card outside the variant group', async () => {
		adoptionNudges.shouldShowNudges = false;
		const { chips } = setup();
		await flushPromises();

		expect(chips.value).toEqual([]);
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('blank_agent');
	});

	it('builds the Gateway credits entry of each action, and hides the card', async () => {
		const { chips, addAll } = setup();
		await flushPromises();

		const { servers, failed } = await addAll();

		expect(discoverRegistry).toHaveBeenCalledWith({
			slug: 'n8n-connect-search-the-web',
			aiGateway: true,
		});
		expect(servers).toHaveLength(2);
		expect(failed).toEqual([]);
		expect(servers[0]).toMatchObject({
			name: 'Search the web',
			url: 'https://gateway.example/mcp/n8n-connect-search-the-web',
			transport: 'streamableHttp',
			credential: AI_GATEWAY_MANAGED_TAG,
			toolPermissions: { categories: { read: 'always_allow', write: 'require_approval' } },
		});
		expect(chips.value).toEqual([]);
	});

	it('leaves out an action that does not connect, and names it', async () => {
		discoverRegistry.mockImplementationOnce(async () => ({
			status: 'disconnected',
			failureReason: 'unknown',
			tools: [],
		}));
		const { addAll } = setup();
		await flushPromises();

		const { servers, failed } = await addAll();

		expect(servers.map(({ name }) => name)).toEqual(['Read web page']);
		expect(failed).toEqual(['Search the web']);
	});

	it('allows a retry after the editor locks during discovery', async () => {
		const { chips, addAll, isBlank } = setup();
		await flushPromises();
		const adding = addAll();
		isBlank.value = false;
		await adding;
		isBlank.value = true;
		expect(chips.value).toHaveLength(2);
	});

	it('shows the card again when no action connects', async () => {
		discoverRegistry.mockRejectedValue(new Error('gateway down'));
		const { chips, addAll } = setup();
		await flushPromises();

		expect(await addAll()).toEqual({ servers: [], failed: ['Search the web', 'Read web page'] });
		expect(chips.value).toHaveLength(2);
	});

	it('hides the card on dismiss', async () => {
		const { chips, dismiss } = setup();
		await flushPromises();

		dismiss();

		expect(chips.value).toEqual([]);
	});

	it('keeps the card dismissed after a reload', async () => {
		const { dismiss } = setup();
		await flushPromises();
		dismiss();
		await nextTick();
		scope?.stop();

		const { chips } = setup();
		await flushPromises();

		expect(chips.value).toEqual([]);
	});

	it('shows a dismissed card again on another Agent', async () => {
		const { chips, dismiss, agentId } = setup();
		await flushPromises();
		dismiss();

		agentId.value = 'agent-2';
		await nextTick();

		expect(chips.value.map(({ title }) => title)).toEqual(['Search the web', 'Read web page']);
	});
});
