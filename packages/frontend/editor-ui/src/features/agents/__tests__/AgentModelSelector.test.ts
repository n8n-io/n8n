import { createTestingPinia } from '@pinia/testing';
import { configure } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { AI_GATEWAY_MANAGED_TAG } from '@n8n/api-types';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentModelSelector from '@/features/agents/components/AgentModelSelector.vue';
import { buildMenuItemId } from '@/features/agents/components/model-selector/menuItemId';
import type { AgentModelOption } from '@/features/agents/model-providers';

configure({ testIdAttribute: 'data-testid' });

const mocks = vi.hoisted(() => ({
	isEnabled: { value: true },
	servableTypes: new Set<string>(),
	restrictedTypes: new Set<string>(),
}));

vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({
		isEnabled: mocks.isEnabled,
		balance: { value: undefined },
		creditsLabelKey: { value: 'generic.freeCredits' },
		canServeCredentialType: (type: string) => mocks.servableTypes.has(type),
		fetchConfig: vi.fn(),
		fetchWallet: vi.fn(),
	}),
}));

vi.mock('@/app/composables/useFreeAiCredits', () => ({
	useFreeAiCredits: () => ({
		aiCreditsQuota: { value: 0 },
		userCanClaimOpenAiCredits: { value: false },
		claimingCredits: { value: false },
		claimCreditsAndGetCredential: vi.fn(),
	}),
}));

vi.mock('@/features/agents/composables/useModelCatalog', () => ({
	useModelCatalog: () => ({
		ensureLoaded: vi.fn(),
		getDefaultModelForPicker: vi.fn(),
		getVerificationStatus: vi.fn(),
	}),
}));

vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useTypeAvailability: () => ({
		credentialTypeRestriction: (type: string) =>
			mocks.restrictedTypes.has(type) ? { scope: 'instance' } : null,
	}),
}));

// The real dropdown renders in a popover. The stub shows each item as a button,
// so a test can check which items exist and click one.
vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	const { defineComponent, h } = await import('vue');
	type Item = {
		id: string;
		label: string;
		disabled?: boolean;
		children?: Item[];
		data?: { subtitle?: string };
	};
	const flatten = (items: Item[]): Item[] =>
		items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
	return {
		...actual,
		N8nAiModelSelectorDropdown: defineComponent({
			name: 'N8nAiModelSelectorDropdown',
			props: {
				items: { type: Array as () => Item[], default: () => [] },
				selectedLabel: { type: String, default: '' },
			},
			emits: ['select', 'search'],
			setup(props, { emit }) {
				return () =>
					h('div', [
						h('span', { 'data-testid': 'selected-label' }, props.selectedLabel),
						...flatten(props.items).map((item) =>
							h(
								'button',
								{
									'data-testid': item.id,
									disabled: item.disabled,
									onClick: () => emit('select', item.id),
								},
								[item.label, item.data?.subtitle].filter(Boolean).join(' | '),
							),
						),
					]);
			},
		}),
	};
});

const ROUTER_CREDENTIAL_TYPE = 'n8nRouterApi';
const balancedId = buildMenuItemId('n8n-router', 'model', 'balanced');

const renderComponent = createComponentRenderer(AgentModelSelector, {
	props: {
		selectedModel: null,
		credentials: {},
		modelsByProvider: {},
		isLoading: false,
		projectId: 'project-1',
	},
});

function routerModel(preset: string): AgentModelOption {
	return {
		provider: 'n8n-router',
		model: preset,
		name: preset,
		metadata: { functionCalling: true, available: true },
	};
}

describe('AgentModelSelector n8n Router', () => {
	beforeEach(() => {
		mocks.isEnabled.value = true;
		mocks.servableTypes = new Set([ROUTER_CREDENTIAL_TYPE]);
		mocks.restrictedTypes = new Set();
	});

	it('lists the router presets when the Gateway can serve the router', () => {
		const { getByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByTestId('n8n-router')).toHaveTextContent('n8n Router');
		expect(getByTestId(balancedId)).toHaveTextContent(
			'Balanced | Weigh cost against capability per prompt',
		);
		expect(getByTestId(buildMenuItemId('n8n-router', 'model', 'cost'))).toBeInTheDocument();
		expect(getByTestId(buildMenuItemId('n8n-router', 'model', 'quality'))).toBeInTheDocument();
	});

	it.each([
		['Gateway credits are off', () => (mocks.isEnabled.value = false)],
		['the Gateway cannot serve the router', () => mocks.servableTypes.clear()],
	])('hides the router when %s', (_name, setup) => {
		setup();
		const { queryByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(queryByTestId('n8n-router')).not.toBeInTheDocument();
		expect(queryByTestId(balancedId)).not.toBeInTheDocument();
	});

	it('selects a preset with the managed credential', async () => {
		const { getByTestId, emitted } = renderComponent({ pinia: createTestingPinia() });

		await userEvent.click(getByTestId(balancedId));

		expect(emitted().selectCredential).toEqual([['n8n-router', AI_GATEWAY_MANAGED_TAG]]);
		expect(emitted().change).toEqual([[{ provider: 'n8n-router', model: 'balanced' }]]);
	});

	it('disables the router and hides its presets when its credential type is restricted', () => {
		mocks.restrictedTypes.add(ROUTER_CREDENTIAL_TYPE);
		const { getByTestId, queryByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByTestId('n8n-router')).toBeDisabled();
		expect(queryByTestId(balancedId)).not.toBeInTheDocument();
	});

	it('shows the preset label, not its id, for the selected preset', () => {
		const { getByTestId } = renderComponent({
			pinia: createTestingPinia(),
			props: { selectedModel: routerModel('balanced') },
		});

		expect(getByTestId('selected-label')).toHaveTextContent('Balanced');
		expect(getByTestId('selected-label')).not.toHaveTextContent('balanced');
	});

	describe('custom preset', () => {
		const customId = buildMenuItemId('n8n-router', 'model', 'custom');

		it('is not offered unless the host allows it', () => {
			const { queryByTestId } = renderComponent({ pinia: createTestingPinia() });

			expect(queryByTestId(customId)).not.toBeInTheDocument();
		});

		it('opens the editor instead of selecting a model', async () => {
			const { getByTestId, emitted } = renderComponent({
				pinia: createTestingPinia(),
				props: { allowCustomRouterPreset: true },
			});

			expect(getByTestId(customId)).toHaveTextContent(
				'Custom | Choose the model for each kind of task',
			);
			await userEvent.click(getByTestId(customId));

			expect(emitted().editRouterPreset).toEqual([[]]);
			expect(emitted().selectCredential).toEqual([['n8n-router', AI_GATEWAY_MANAGED_TAG]]);
			expect(emitted().change).toBeUndefined();
		});

		it('shows the saved preset name in the menu and on the trigger', () => {
			const { getByTestId } = renderComponent({
				pinia: createTestingPinia(),
				props: {
					allowCustomRouterPreset: true,
					customRouterPresetLabel: 'Support routing',
					selectedModel: routerModel('custom'),
				},
			});

			expect(getByTestId(customId)).toHaveTextContent('Support routing');
			expect(getByTestId('selected-label')).toHaveTextContent('Support routing');
		});
	});
});
