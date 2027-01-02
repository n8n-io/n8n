import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AgentExampleGoalLine from '@/features/agents/components/quality/AgentExampleGoalLine.vue';

const canUpdate = ref(true);
const goal = ref<string | null>('Old goal');
const author = ref<string | null>('Ada');
const setGoal = vi.fn();
const showError = vi.fn();

vi.mock('@/features/agents/composables/useAgentPermissions', () => ({
	useAgentPermissions: () => ({ canUpdate }),
}));
vi.mock('@/features/agents/agentGoldCases.store', () => ({
	useAgentGoldCasesStore: () => ({
		goalFor: () => goal.value,
		authorFor: () => author.value,
		setGoal,
	}),
}));
vi.mock('@/features/agents/agentComparisons.store', () => ({
	useAgentComparisonsStore: () => ({
		summaries: [],
		reports: {},
		list: vi.fn().mockResolvedValue(undefined),
		load: vi.fn(),
	}),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const renderComponent = createComponentRenderer(AgentExampleGoalLine, {
	props: { projectId: 'p1', agentId: 'a1', threadId: 't1' },
	global: { stubs: { N8nLink: true } },
});

describe('AgentExampleGoalLine', () => {
	beforeEach(() => {
		canUpdate.value = true;
		goal.value = 'Old goal';
		author.value = 'Ada';
		setGoal.mockReset().mockResolvedValue(undefined);
		showError.mockReset();
	});

	async function editWith(text: string, key: string) {
		const user = userEvent.setup();
		const utils = renderComponent();
		const input = utils.getByTestId('agent-example-goal').querySelector('input');
		await user.click(utils.getByTestId('agent-example-goal'));
		const field =
			input ?? (utils.getByTestId('agent-example-goal').querySelector('input') as Element);
		await user.clear(field);
		if (text) await user.type(field, text);
		await user.keyboard(key);
		return utils;
	}

	it('saves the trimmed goal on Enter', async () => {
		await editWith('  New goal  ', '{Enter}');
		await waitFor(() => expect(setGoal).toHaveBeenCalledWith('p1', 'a1', 't1', 'New goal'));
	});

	it('saves nothing on Escape', async () => {
		await editWith('New goal', '{Escape}');
		expect(setGoal).not.toHaveBeenCalled();
	});

	it('saves nothing for a blank value', async () => {
		await editWith('   ', '{Enter}');
		expect(setGoal).not.toHaveBeenCalled();
	});

	it('saves nothing for an unchanged value', async () => {
		await editWith('Old goal', '{Enter}');
		expect(setGoal).not.toHaveBeenCalled();
	});

	it('shows an error when the save fails', async () => {
		const error = new Error('nope');
		setGoal.mockRejectedValue(error);
		await editWith('New goal', '{Enter}');
		await waitFor(() => expect(showError).toHaveBeenCalledWith(error, 'Could not save the goal'));
	});

	it('does not enter edit mode without canUpdate', async () => {
		canUpdate.value = false;
		const user = userEvent.setup();
		const { getByTestId } = renderComponent();
		await user.click(getByTestId('agent-example-goal'));
		expect(getByTestId('agent-example-goal').querySelector('input:not([readonly])')).toBeNull();
	});

	it('shows who added the example', () => {
		const { getByTestId } = renderComponent();
		expect(getByTestId('agent-example-author')).toHaveTextContent('Added by Ada');
	});

	it('shows the author line when the example has no goal yet', () => {
		goal.value = null;
		const { getByTestId } = renderComponent();
		expect(getByTestId('agent-example-author')).toHaveTextContent('Added by Ada');
	});

	it('adds a goal to an example without one', async () => {
		goal.value = null;
		await editWith('New goal', '{Enter}');
		await waitFor(() => expect(setGoal).toHaveBeenCalledWith('p1', 'a1', 't1', 'New goal'));
	});

	it('shows no goal input without a goal and without canUpdate', () => {
		goal.value = null;
		canUpdate.value = false;
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('agent-example-goal')).not.toBeInTheDocument();
	});

	it('hides the author line when the author is unknown', () => {
		author.value = null;
		const { queryByTestId } = renderComponent();
		expect(queryByTestId('agent-example-author')).not.toBeInTheDocument();
	});
});
