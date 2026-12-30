import { flushPromises } from '@vue/test-utils';
import { defineComponent } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AgentQualitySettingsPanel from './AgentQualitySettingsPanel.vue';

const flag = vi.hoisted(() => ({ on: true }));
vi.mock('@/features/agents/composables/useAgentsModelComparisonFlag', async () => {
	const { computed } = await import('vue');
	return { useAgentsModelComparisonFlag: () => computed(() => flag.on) };
});

const store = vi.hoisted(() => ({
	schedule: null as unknown,
	loadSchedule: vi.fn(),
	saveSchedule: vi.fn(),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => store,
}));

const showError = vi.hoisted(() => vi.fn());
const resetCap = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

// The schedule control has its own test. Here it only passes on what it saves.
const ScheduleStub = defineComponent({
	name: 'AgentQualityCheckSchedule',
	props: ['schedule', 'disabledReason', 'readOnly'],
	emits: ['save'],
	setup(_props, { expose }) {
		expose({ resetCap });
	},
	template: `<button data-test-id="schedule-stub" :data-reason="disabledReason ?? ''"
		:data-read-only="String(readOnly)"
		@click="$emit('save', { cadence: 'weekly', spendCapUsd: 5 })" />`,
});

const renderComponent = createComponentRenderer(AgentQualitySettingsPanel, {
	global: { stubs: { AgentQualityCheckSchedule: ScheduleStub } },
});

const props = { projectId: 'project-1', agentId: 'agent-1', isPublished: true };

describe('AgentQualitySettingsPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		flag.on = true;
		store.loadSchedule.mockResolvedValue(undefined);
		store.saveSchedule.mockResolvedValue(undefined);
	});

	it('shows the Improve panel and loads the schedule of the agent', async () => {
		const { getByText } = renderComponent({ props });
		await flushPromises();

		expect(getByText('Improve')).toBeInTheDocument();
		expect(store.loadSchedule).toHaveBeenCalledWith('project-1', 'agent-1');
	});

	it('saves the schedule of the agent', async () => {
		const { getByTestId } = renderComponent({ props });
		await flushPromises();

		getByTestId('schedule-stub').click();
		await flushPromises();

		expect(store.saveSchedule).toHaveBeenCalledWith('project-1', 'agent-1', {
			cadence: 'weekly',
			spendCapUsd: 5,
		});
	});

	it('shows the error of a refused save', async () => {
		store.saveSchedule.mockRejectedValue(
			new Error('Compare models once before you schedule checks.'),
		);
		const { getByTestId } = renderComponent({ props });
		await flushPromises();

		getByTestId('schedule-stub').click();
		await flushPromises();

		expect(showError).toHaveBeenCalled();
		// The form shows the saved cap again, not the refused one.
		expect(resetCap).toHaveBeenCalled();
	});

	it('shows the schedule read-only to a user who cannot change the agent', async () => {
		const { getByTestId } = renderComponent({ props: { ...props, disabled: true } });
		await flushPromises();

		expect(getByTestId('schedule-stub').dataset.readOnly).toBe('true');
	});

	it('cannot turn checks on for an agent that is not published', async () => {
		const { getByTestId } = renderComponent({ props: { ...props, isPublished: false } });
		await flushPromises();

		expect(getByTestId('schedule-stub').dataset.reason).toBe(
			'Publish the agent to schedule checks.',
		);
	});

	it('shows nothing and loads nothing when the flag is off', async () => {
		flag.on = false;
		const { queryByTestId } = renderComponent({ props });
		await flushPromises();

		expect(queryByTestId('agent-quality-settings')).toBeNull();
		expect(store.loadSchedule).not.toHaveBeenCalled();
	});
});
