/* eslint-disable import-x/no-extraneous-dependencies -- test-only Vue mounting */
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import AgentModelComparisonModal from '@/features/agents/components/AgentModelComparisonModal.vue';

const state = vi.hoisted(() => ({
	goldCases: [] as Array<{ id: string; threadId: string; state: 'gold'; firstUserMessage: string }>,
	goldLoad: vi.fn(),
	/** The agent whose cases the store holds, as `projectId:agentId`. */
	loadedKey: null as string | null,
	estimate: vi.fn(),
	start: vi.fn(),
	routerPush: vi.fn(),
	closeModal: vi.fn(),
	selectCredential: vi.fn(),
}));

vi.mock('@/features/agents/components/modals/AgentModal.vue', () => ({
	default: {
		name: 'AgentModal',
		props: ['open', 'title', 'size', 'busy'],
		template: '<div><slot /><slot name="footerActions" /></div>',
	},
}));
vi.mock('@/features/agents/components/AgentModelSelector.vue', () => ({
	default: {
		name: 'AgentModelSelector',
		props: ['selectedModel', 'credentials', 'modelsByProvider', 'isLoading', 'projectId'],
		emits: ['change', 'selectCredential'],
		template: '<button data-test-id="model-selector-stub" />',
	},
}));
vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, unknown> }) =>
			options?.interpolate ? `${key}:${JSON.stringify(options.interpolate)}` : key,
	}),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.routerPush }) }));
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		modalsById: { 'comparison-modal': { open: true } },
		closeModal: state.closeModal,
	}),
}));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => ({ currentUserId: 'user-1' }) }));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		get goldCases() {
			return state.goldCases;
		},
		isLoadedFor: (projectId: string, agentId: string) =>
			state.loadedKey === `${projectId}:${agentId}`,
		load: state.goldLoad,
	}),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({ estimate: state.estimate, start: state.start }),
}));
vi.mock('@/features/agents/composables/useModelCatalog', async () => {
	const { ref } = await import('vue');
	return {
		useModelCatalog: () => ({
			ensureLoaded: vi.fn().mockResolvedValue(undefined),
			getModelsForPicker: () => ({}),
			isLoading: ref(false),
		}),
	};
});
vi.mock('@/features/agents/composables/useAgentModelCredentials', async () => {
	const { ref } = await import('vue');
	return {
		useAgentModelCredentials: () => ({
			credentialsByProvider: ref({ openai: 'cred-1', anthropic: 'cred-2' }),
			selectCredential: state.selectCredential,
		}),
	};
});

const InputStub = {
	props: ['modelValue', 'type', 'min', 'max'],
	emits: ['update:modelValue'],
	template:
		'<input :type="type" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
};

const goldCase = (id: string) => ({
	id,
	threadId: `thread-${id}`,
	state: 'gold' as const,
	firstUserMessage: `Message ${id}`,
});

function mountModal(
	options: { agentId?: string; onStarted?: (comparisonId: string) => void } = {},
) {
	const { agentId = 'a-1', onStarted } = options;
	return mount(AgentModelComparisonModal, {
		props: {
			modalName: 'comparison-modal',
			data: { projectId: 'p-1', agentId, ...(onStarted ? { onStarted } : {}) },
		},
		global: {
			stubs: { N8nInput: InputStub },
		},
	});
}

type Wrapper = ReturnType<typeof mountModal>;

const settle = async () => await vi.advanceTimersByTimeAsync(0);
const afterDebounce = async () => await vi.advanceTimersByTimeAsync(1000);

async function pickModel(wrapper: Wrapper, provider = 'openai', model = 'gpt-4o') {
	wrapper.findComponent({ name: 'AgentModelSelector' }).vm.$emit('change', { provider, model });
	await settle();
}

const compare = (wrapper: Wrapper) => wrapper.get('[data-test-id="comparison-modal-compare"]');
const checkboxes = (wrapper: Wrapper) =>
	wrapper.findAll('[data-test-id="comparison-modal-cases"] [role="checkbox"]');

describe('AgentModelComparisonModal', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		state.goldCases = [goldCase('g1'), goldCase('g2'), goldCase('g3')];
		state.loadedKey = null;
		state.goldLoad.mockReset().mockImplementation(async (projectId: string, agentId: string) => {
			state.loadedKey = `${projectId}:${agentId}`;
		});
		state.estimate.mockReset().mockResolvedValue({
			cases: 3,
			runs: 18,
			estimatedCostUsd: 1.2,
			skipped: [],
		});
		state.start.mockReset().mockResolvedValue({ id: 'cmp-1' });
		state.routerPush.mockReset();
		state.closeModal.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the gold cases of the agent and checks all of them at first', async () => {
		const wrapper = mountModal();
		await settle();

		expect(state.goldLoad).toHaveBeenCalledWith('p-1', 'a-1');
		expect(checkboxes(wrapper)).toHaveLength(3);
		expect(checkboxes(wrapper).every((box) => box.attributes('aria-checked') === 'true')).toBe(
			true,
		);
		expect(wrapper.text()).toContain('Message g1');
	});

	it('shows no case while the cases of the agent load, also when the store holds another agent', async () => {
		state.loadedKey = 'p-1:a-other';
		state.goldLoad.mockReturnValue(new Promise(() => {}));
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);

		expect(wrapper.find('[data-test-id="comparison-modal-cases-loading"]').exists()).toBe(true);
		expect(checkboxes(wrapper)).toHaveLength(0);
		expect(compare(wrapper).attributes('disabled')).toBeDefined();
	});

	it('shows no stale case after a switch to an agent whose load fails, and Retry loads its cases', async () => {
		const wrapper = mountModal({ agentId: 'a-1' });
		await settle();
		expect(checkboxes(wrapper)).toHaveLength(3);

		// The store keeps the cases of the first agent when the load for the second one fails.
		state.goldLoad.mockRejectedValueOnce(new Error('Network error'));
		await wrapper.setProps({ data: { projectId: 'p-1', agentId: 'a-2' } });
		await settle();
		await pickModel(wrapper);

		expect(state.goldLoad).toHaveBeenLastCalledWith('p-1', 'a-2');
		expect(checkboxes(wrapper)).toHaveLength(0);
		expect(wrapper.text()).not.toContain('Message g1');
		expect(wrapper.find('[data-test-id="comparison-modal-cases-error"]').exists()).toBe(true);
		expect(compare(wrapper).attributes('disabled')).toBeDefined();
		await compare(wrapper).trigger('click');
		expect(state.start).not.toHaveBeenCalled();

		state.goldCases = [goldCase('b1')];
		await wrapper.get('[data-test-id="comparison-modal-cases-retry"]').trigger('click');
		await settle();

		expect(state.goldLoad).toHaveBeenCalledTimes(3);
		expect(wrapper.find('[data-test-id="comparison-modal-cases-error"]').exists()).toBe(false);
		expect(checkboxes(wrapper)).toHaveLength(1);
		expect(wrapper.text()).toContain('Message b1');
		expect(compare(wrapper).attributes('disabled')).toBeUndefined();
	});

	it('drops a late load of the agent that the modal left', async () => {
		let answerFirst: () => void = () => {};
		state.goldLoad
			.mockImplementationOnce(
				async () =>
					await new Promise<void>((resolve) => {
						answerFirst = resolve;
					}),
			)
			.mockRejectedValueOnce(new Error('Network error'));
		const wrapper = mountModal({ agentId: 'a-1' });
		await settle();
		await wrapper.setProps({ data: { projectId: 'p-1', agentId: 'a-2' } });
		await settle();

		answerFirst();
		await settle();

		expect(wrapper.find('[data-test-id="comparison-modal-cases-error"]').exists()).toBe(true);
		expect(checkboxes(wrapper)).toHaveLength(0);
	});

	it('says that there is no gold case yet', async () => {
		state.goldCases = [];
		const wrapper = mountModal();
		await settle();

		expect(wrapper.text()).toContain('agentComparison.modal.casesEmpty');
		expect(compare(wrapper).attributes('disabled')).toBeDefined();
	});

	it('warns that tools outside the simulated services run as in the preview chat', async () => {
		const wrapper = mountModal();
		await settle();

		const warning = wrapper.get('[data-test-id="comparison-modal-warning"]');
		expect(warning.text()).toContain('agentComparison.modal.warning');
		// Fixed advice is a note, not an urgent alert.
		expect(warning.attributes('role')).toBe('note');
	});

	it('cannot compare before a model is picked', async () => {
		const wrapper = mountModal();
		await settle();

		expect(compare(wrapper).attributes('disabled')).toBeDefined();
	});

	it('adds a picked model with its credential, once, and removes it on request', async () => {
		const wrapper = mountModal();
		await settle();

		await pickModel(wrapper);
		await pickModel(wrapper);
		await pickModel(wrapper, 'anthropic', 'claude-sonnet-4');

		const models = wrapper.findAll('[data-test-id="comparison-modal-model"]');
		expect(models.map((item) => item.text())).toEqual([
			expect.stringContaining('openai/gpt-4o'),
			expect.stringContaining('anthropic/claude-sonnet-4'),
		]);
		expect(compare(wrapper).attributes('disabled')).toBeUndefined();

		await wrapper.get('[data-test-id="comparison-modal-remove-model"]').trigger('click');
		expect(wrapper.findAll('[data-test-id="comparison-modal-model"]')).toHaveLength(1);
	});

	it('cannot compare when no case is checked', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);

		for (const box of checkboxes(wrapper)) await box.trigger('click');

		expect(compare(wrapper).attributes('disabled')).toBeDefined();
	});

	it('estimates the comparison after a pause and shows the runs and the rough cost', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		expect(state.estimate).not.toHaveBeenCalled();

		await afterDebounce();

		expect(state.estimate).toHaveBeenCalledTimes(1);
		expect(state.estimate).toHaveBeenCalledWith('p-1', 'a-1', {
			models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }],
			repeats: 3,
			goldCaseIds: undefined,
		});
		expect(wrapper.get('[data-test-id="comparison-modal-estimate"]').text()).toContain(
			'agentComparison.modal.estimate:{"runs":18,"cost":"$1.20"}',
		);
	});

	it('says that the cost is unknown when the estimate has none', async () => {
		state.estimate.mockResolvedValue({ cases: 3, runs: 18, estimatedCostUsd: null, skipped: [] });
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await afterDebounce();

		expect(wrapper.get('[data-test-id="comparison-modal-estimate"]').text()).toContain(
			'agentComparison.modal.estimateUnknown:{"runs":18}',
		);
	});

	it('shows the reason when the estimate is refused, and cannot compare', async () => {
		state.estimate.mockRejectedValue(
			new Error('This comparison needs 300 runs. The limit is 200.'),
		);
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await afterDebounce();

		expect(wrapper.get('[data-test-id="comparison-modal-error"]').text()).toContain(
			'This comparison needs 300 runs. The limit is 200.',
		);
		expect(compare(wrapper).attributes('disabled')).toBeDefined();
	});

	it('drops an estimate that arrives after a newer one was asked for', async () => {
		let answerFirst: (value: unknown) => void = () => {};
		state.estimate
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answerFirst = resolve;
				}),
			)
			.mockResolvedValueOnce({ cases: 3, runs: 36, estimatedCostUsd: 2.4, skipped: [] });
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await afterDebounce();
		await pickModel(wrapper, 'anthropic', 'claude-sonnet-4');
		await afterDebounce();

		answerFirst({ cases: 3, runs: 18, estimatedCostUsd: 1.2, skipped: [] });
		await settle();

		expect(wrapper.get('[data-test-id="comparison-modal-estimate"]').text()).toContain('"runs":36');
	});

	it('sends only the checked cases when some are unchecked, and the repeats', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await checkboxes(wrapper)[1].trigger('click');
		await wrapper.get('[data-test-id="comparison-modal-repeats"]').setValue('5');

		await compare(wrapper).trigger('click');
		await settle();

		expect(state.start).toHaveBeenCalledWith('p-1', 'a-1', {
			models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }],
			repeats: 5,
			goldCaseIds: ['g1', 'g3'],
		});
	});

	it('sends no case ids when every case is checked', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);

		await compare(wrapper).trigger('click');
		await settle();

		const input = state.start.mock.calls[0][2] as { goldCaseIds?: string[]; repeats: number };
		expect(input.goldCaseIds).toBeUndefined();
		expect(input.repeats).toBe(3);
	});

	it('keeps the repeats between 1 and 5', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await wrapper.get('[data-test-id="comparison-modal-repeats"]').setValue('50');

		await compare(wrapper).trigger('click');
		await settle();

		expect(state.start.mock.calls[0][2]).toMatchObject({ repeats: 5 });
	});

	it('opens the report and closes the modal after the comparison started', async () => {
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);

		await compare(wrapper).trigger('click');
		await settle();

		expect(state.routerPush).toHaveBeenCalledWith({
			name: AGENT_BUILDER_VIEW,
			params: { projectId: 'p-1', agentId: 'a-1' },
			query: { section: 'improve', comparison: 'cmp-1' },
		});
		expect(state.closeModal).toHaveBeenCalledWith('comparison-modal');
	});

	it('hands the new comparison to the embedded builder instead of changing the URL', async () => {
		const onStarted = vi.fn();
		const wrapper = mountModal({ onStarted });
		await settle();
		await pickModel(wrapper);

		await compare(wrapper).trigger('click');
		await settle();

		expect(onStarted).toHaveBeenCalledWith('cmp-1');
		expect(state.routerPush).not.toHaveBeenCalled();
		expect(state.closeModal).toHaveBeenCalledWith('comparison-modal');
	});

	it('shows the reason and stays open when the server refuses to start', async () => {
		state.start.mockRejectedValue(new Error('You cannot use the credential of the model.'));
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);

		await compare(wrapper).trigger('click');
		await settle();

		expect(wrapper.get('[data-test-id="comparison-modal-error"]').text()).toContain(
			'You cannot use the credential of the model.',
		);
		expect(state.closeModal).not.toHaveBeenCalled();
		expect(state.routerPush).not.toHaveBeenCalled();
		expect(compare(wrapper).attributes('disabled')).toBeUndefined();
	});

	it('does not navigate or show an error for a start that ends after the modal opened for another agent', async () => {
		let finishStart: (value: { id: string }) => void = () => {};
		state.start.mockImplementation(
			async () =>
				await new Promise<{ id: string }>((resolve) => {
					finishStart = resolve;
				}),
		);
		const wrapper = mountModal();
		await settle();
		await pickModel(wrapper);
		await compare(wrapper).trigger('click');
		await settle();

		await wrapper.setProps({ data: { projectId: 'p-1', agentId: 'a-2' } });
		await settle();
		finishStart({ id: 'cmp-late' });
		await settle();

		expect(state.routerPush).not.toHaveBeenCalled();
		expect(state.closeModal).not.toHaveBeenCalled();
		expect(wrapper.find('[data-test-id="comparison-modal-error"]').exists()).toBe(false);
	});

	it('still hands a late start to the caller, which checks that it applies', async () => {
		let finishStart: (value: { id: string }) => void = () => {};
		state.start.mockImplementation(
			async () =>
				await new Promise<{ id: string }>((resolve) => {
					finishStart = resolve;
				}),
		);
		const onStarted = vi.fn();
		const wrapper = mountModal({ onStarted });
		await settle();
		await pickModel(wrapper);
		await compare(wrapper).trigger('click');
		await settle();

		await wrapper.setProps({ data: { projectId: 'p-1', agentId: 'a-2', onStarted } });
		await settle();
		finishStart({ id: 'cmp-late' });
		await settle();

		expect(onStarted).toHaveBeenCalledWith('cmp-late');
		expect(state.closeModal).not.toHaveBeenCalled();
	});
});
