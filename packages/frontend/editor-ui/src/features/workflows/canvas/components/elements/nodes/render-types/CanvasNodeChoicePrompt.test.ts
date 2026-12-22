import { computed, ref } from 'vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import CanvasNodeChoicePrompt from './CanvasNodeChoicePrompt.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { EditorEnabledFeaturesKey, WorkflowIdKey } from '@/app/constants/injectionKeys';
import { InstanceAiEditorCapabilityKey } from '@/app/composables/useInstanceAiEditorCapability';

// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
import { useMcpTrialStore } from '@/experiments/surfaceMcpToTrialUsers/stores/mcpTrial.store';
// EOF Experiment cleanup

// Experiment cleanup (158_build_manually_by_default)
const { instanceAiOverride, buildManuallyStore, instanceAiReady } = vi.hoisted(() => ({
	instanceAiOverride: { value: undefined as boolean | undefined },
	buildManuallyStore: { isComposerVariant: false },
	instanceAiReady: { value: true },
}));

vi.mock('@/app/composables/useEditorContext', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/app/composables/useEditorContext')>();
	return {
		...actual,
		useEditorContext: () => {
			const context = actual.useEditorContext();
			const override = instanceAiOverride.value;
			return override === undefined
				? context
				: { ...context, instanceAi: computed(() => override) };
		},
	};
});

vi.mock('@/experiments/buildManuallyByDefault/stores/buildManuallyByDefault.store', () => ({
	useBuildManuallyByDefaultStore: () => buildManuallyStore,
}));

vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => computed(() => instanceAiReady.value),
}));
// EOF Experiment cleanup

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => ({ params: {}, name: '' }),
	RouterLink: { template: '<a><slot /></a>' },
}));

vi.mock('@/experiments/utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/experiments/utils')>()),
	isExtraTemplateLinksExperimentEnabled: () => false,
}));

const renderComponent = createComponentRenderer(CanvasNodeChoicePrompt, {
	global: {
		provide: {
			[WorkflowIdKey]: computed(() => 'wf-1'),
		},
	},
});

describe('CanvasNodeChoicePrompt', () => {
	const setupStores = ({ isAiBuilderEnabled }: { isAiBuilderEnabled: boolean }) => {
		const testingPinia = createTestingPinia();
		setActivePinia(testingPinia);
		mockedStore(useSettingsStore).isAiBuilderEnabled = isAiBuilderEnabled;
		return testingPinia;
	};

	it('shows the Build with AI option when the AI builder is available', () => {
		const { getByTestId } = renderComponent({
			pinia: setupStores({ isAiBuilderEnabled: true }),
		});

		expect(getByTestId('canvas-add-first-step-button')).toBeInTheDocument();
		expect(getByTestId('canvas-build-with-ai-button')).toBeInTheDocument();
	});

	it('hides the Build with AI option when the editor host disables the AI builder', () => {
		// NOTE: no `merge: true` — lodash merge drops Symbol keys, which would
		// silently discard the EditorEnabledFeaturesKey provide. The default
		// (spread) path preserves symbols and the renderer-level provide.
		const { getByTestId, queryByTestId } = renderComponent({
			pinia: setupStores({ isAiBuilderEnabled: true }),
			global: {
				provide: {
					[EditorEnabledFeaturesKey]: ref({
						aiAssistant: false,
						aiBuilder: false,
					}),
				},
			},
		});

		expect(getByTestId('canvas-add-first-step-button')).toBeInTheDocument();
		expect(queryByTestId('canvas-build-with-ai-button')).not.toBeInTheDocument();
	});

	it('hides the Build with AI option when the instance has the AI builder disabled', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			pinia: setupStores({ isAiBuilderEnabled: false }),
		});

		expect(getByTestId('canvas-add-first-step-button')).toBeInTheDocument();
		expect(queryByTestId('canvas-build-with-ai-button')).not.toBeInTheDocument();
	});

	it('renders the assistant sparkles icon on the Build with AI tile', () => {
		const { getByTestId } = renderComponent({
			pinia: setupStores({ isAiBuilderEnabled: true }),
		});

		expect(
			getByTestId('canvas-build-with-ai-button').querySelector('[data-icon="sparkles"]'),
		).toBeInTheDocument();
	});

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	it('keeps manual creation and replaces Build with AI until the first workflow write', async () => {
		const pinia = setupStores({ isAiBuilderEnabled: true });
		const trial = mockedStore(useMcpTrialStore);
		trial.shouldShowEntryPoints = true;
		const { getByRole, getByTestId, queryByTestId, findByRole, findByTestId, queryByRole } =
			renderComponent({ pinia });

		expect(getByTestId('canvas-add-first-step-button')).toBeInTheDocument();
		expect(queryByTestId('canvas-build-with-ai-button')).not.toBeInTheDocument();
		await userEvent.click(getByRole('button', { name: 'Connect your AI' }));
		expect(trial.openEntry).toHaveBeenCalledWith('canvas');

		trial.hasConnectedClient = true;
		await userEvent.click(await findByRole('button', { name: 'View first prompt' }));
		expect(trial.openEntry).toHaveBeenCalledTimes(2);
		expect(trial.openEntry).toHaveBeenLastCalledWith('canvas');

		trial.shouldShowEntryPoints = false;
		expect(await findByTestId('canvas-build-with-ai-button')).toBeInTheDocument();
		expect(queryByRole('button', { name: 'View first prompt' })).not.toBeInTheDocument();
	});
	// EOF Experiment cleanup

	// Experiment cleanup (158_build_manually_by_default)
	describe('build manually by default composer arm', () => {
		beforeEach(() => {
			instanceAiOverride.value = true;
			buildManuallyStore.isComposerVariant = false;
			instanceAiReady.value = true;
		});

		afterEach(() => {
			instanceAiOverride.value = undefined;
		});

		const renderWithInstanceAi = () =>
			renderComponent({
				pinia: setupStores({ isAiBuilderEnabled: true }),
				global: { provide: { [InstanceAiEditorCapabilityKey]: { openWorkflow: vi.fn() } } },
			});

		it('shows the Build with AI tile outside the composer arm', () => {
			expect(
				renderWithInstanceAi().getByTestId('canvas-instance-ai-build-with-ai-button'),
			).toBeInTheDocument();
		});

		it('hides the tile in the composer arm, where the composer replaces it', () => {
			buildManuallyStore.isComposerVariant = true;

			expect(
				renderWithInstanceAi().queryByTestId('canvas-instance-ai-build-with-ai-button'),
			).not.toBeInTheDocument();
		});

		it('keeps the tile in the composer arm until the Assistant setup is finished', () => {
			buildManuallyStore.isComposerVariant = true;
			instanceAiReady.value = false;

			expect(
				renderWithInstanceAi().getByTestId('canvas-instance-ai-build-with-ai-button'),
			).toBeInTheDocument();
		});
	});
	// EOF Experiment cleanup
});
