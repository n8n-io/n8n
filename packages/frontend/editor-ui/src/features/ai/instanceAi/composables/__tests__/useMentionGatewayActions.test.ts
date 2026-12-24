import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref, type EffectScope } from 'vue';
import type { McpRegistryServerResponse } from '@n8n/api-types';

const fetchMcpRegistryCatalog = vi.fn();
const fetchWallet = vi.fn();
const aiGateway = { balance: 5 as number | undefined, fetchWallet };
const settings = { isAiGatewayEnabled: true };
const adoptionNudges = { isInExperiment: true, shouldShowNudges: true, trackExposure: vi.fn() };

vi.mock('@/features/shared/toolsConnection/mcpRegistry.api', () => ({
	fetchMcpRegistryCatalog: (...args: unknown[]) => fetchMcpRegistryCatalog(...args),
}));
vi.mock('@/app/stores/aiGateway.store', () => ({ useAiGatewayStore: () => aiGateway }));
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock(
	'@/experiments/gatewayCreditsAdoptionNudges/stores/gatewayCreditsAdoptionNudges.store',
	() => ({ useGatewayCreditsAdoptionNudgesStore: () => adoptionNudges }),
);

import { useMentionGatewayActions } from '@/features/ai/instanceAi/composables/useMentionGatewayActions';

function action(slug: string): McpRegistryServerResponse {
	return {
		slug,
		nodeTypeName: `@n8n/mcp-registry.${slug}`,
		title: slug,
		icons: [],
		status: 'active',
		aiGatewayKind: 'action',
		tags: [],
	} as unknown as McpRegistryServerResponse;
}

// Each test stops its scope, so a watcher of an earlier test cannot call the mocks.
let scope: EffectScope | undefined;

function setup() {
	const menuOpen = ref(false);
	const attachedSlugs = ref<string[]>([]);
	scope = effectScope();
	const actions = scope.run(() => useMentionGatewayActions({ menuOpen, attachedSlugs }));
	if (!actions) throw new Error('The composable did not run');
	return { actions, menuOpen, attachedSlugs };
}

describe('useMentionGatewayActions', () => {
	afterEach(() => {
		scope?.stop();
		scope = undefined;
	});

	beforeEach(() => {
		vi.clearAllMocks();
		aiGateway.balance = 5;
		settings.isAiGatewayEnabled = true;
		adoptionNudges.isInExperiment = true;
		adoptionNudges.shouldShowNudges = true;
		fetchMcpRegistryCatalog.mockResolvedValue([action('search'), action('read')]);
	});

	// A closed menu shows nothing, so nothing loads for it.
	it('loads the actions and the wallet when the menu opens, not before', async () => {
		const { actions, menuOpen } = setup();
		await flushPromises();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();

		menuOpen.value = true;
		await flushPromises();

		expect(fetchWallet).toHaveBeenCalled();
		expect(actions.value.map(({ slug }) => slug)).toEqual(['search', 'read']);
	});

	it('loads the actions once for many opens', async () => {
		const { menuOpen } = setup();
		for (const open of [true, false, true]) {
			menuOpen.value = open;
			await flushPromises();
		}

		expect(fetchMcpRegistryCatalog).toHaveBeenCalledTimes(1);
	});

	it('leaves out the actions that are in the input', async () => {
		const { actions, menuOpen, attachedSlugs } = setup();
		menuOpen.value = true;
		await flushPromises();

		attachedSlugs.value = ['search'];

		expect(actions.value.map(({ slug }) => slug)).toEqual(['read']);
	});

	it.each<[string, () => void]>([
		['when Gateway credits are off', () => (settings.isAiGatewayEnabled = false)],
		['when the balance is empty', () => (aiGateway.balance = 0)],
		['before the balance is known', () => (aiGateway.balance = undefined)],
	])('offers no actions %s', async (_case, arrange) => {
		arrange();
		const { actions, menuOpen } = setup();
		menuOpen.value = true;
		await flushPromises();

		expect(actions.value).toEqual([]);
	});

	describe('adoption experiment', () => {
		it('tracks the exposure once the menu opens with actions to show', async () => {
			const { menuOpen } = setup();
			await flushPromises();
			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();

			menuOpen.value = true;
			await flushPromises();

			expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('assistant_mention_picker');
		});

		it('shows no actions to the control group, but still tracks the exposure', async () => {
			adoptionNudges.shouldShowNudges = false;
			const { actions, menuOpen } = setup();
			menuOpen.value = true;
			await flushPromises();

			expect(actions.value).toEqual([]);
			expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
			expect(adoptionNudges.trackExposure).toHaveBeenCalledWith('assistant_mention_picker');
		});

		it('tracks no exposure when no action applies', async () => {
			aiGateway.balance = 0;
			const { menuOpen } = setup();
			menuOpen.value = true;
			await flushPromises();

			expect(adoptionNudges.trackExposure).not.toHaveBeenCalled();
		});
	});

	it('skips the catalog and wallet outside the experiment', async () => {
		adoptionNudges.isInExperiment = false;
		const { menuOpen } = setup();
		menuOpen.value = true;
		await flushPromises();
		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	it('loads nothing when Gateway credits are off', async () => {
		settings.isAiGatewayEnabled = false;
		const { menuOpen } = setup();
		menuOpen.value = true;
		await flushPromises();

		expect(fetchMcpRegistryCatalog).not.toHaveBeenCalled();
		expect(fetchWallet).not.toHaveBeenCalled();
	});
});
