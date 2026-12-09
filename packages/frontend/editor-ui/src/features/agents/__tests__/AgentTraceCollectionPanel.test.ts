import { configure, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentTraceCollectionPanel from '../components/AgentTraceCollectionPanel.vue';

configure({ testIdAttribute: 'data-testid' });

const { showError, setAgentTraceCollection } = vi.hoisted(() => ({
	showError: vi.fn(),
	setAgentTraceCollection: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError }),
}));

vi.mock('../composables/useAgentApi', () => ({ setAgentTraceCollection }));

const renderPanel = (props: { collectTraces: boolean; disabled?: boolean }) =>
	createComponentRenderer(AgentTraceCollectionPanel, {
		props: { projectId: 'project-1', agentId: 'agent-1', disabled: false, ...props },
		pinia: createTestingPinia(),
	})();

const toggle = (view: ReturnType<typeof renderPanel>) =>
	view.getByTestId('agent-collect-traces-toggle');

function isChecked(view: ReturnType<typeof renderPanel>) {
	return toggle(view).getAttribute('aria-checked') === 'true';
}

describe('AgentTraceCollectionPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setAgentTraceCollection.mockResolvedValue(undefined);
	});

	it('shows the stored choice', () => {
		const view = renderPanel({ collectTraces: true });

		expect(isChecked(view)).toBe(true);
	});

	it('saves the new choice for the agent', async () => {
		const view = renderPanel({ collectTraces: false });

		await userEvent.click(toggle(view));

		expect(setAgentTraceCollection).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'agent-1',
			true,
		);
		await waitFor(() => expect(isChecked(view)).toBe(true));
		expect(view.emitted('update:collectTraces')).toEqual([[true]]);
	});

	it('restores the stored choice and shows an error when saving fails', async () => {
		setAgentTraceCollection.mockRejectedValue(new Error('offline'));
		const view = renderPanel({ collectTraces: false });

		await userEvent.click(toggle(view));

		await waitFor(() => expect(showError).toHaveBeenCalled());
		expect(isChecked(view)).toBe(false);
		expect(view.emitted('update:collectTraces')).toBeUndefined();
	});

	it('ignores clicks while a save is in progress', async () => {
		let finishSave: () => void = () => {};
		setAgentTraceCollection.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishSave = resolve;
			}),
		);
		const view = renderPanel({ collectTraces: false });

		await userEvent.click(toggle(view));
		await userEvent.click(toggle(view));
		finishSave();

		await waitFor(() => expect(view.emitted('update:collectTraces')).toEqual([[true]]));
		expect(setAgentTraceCollection).toHaveBeenCalledTimes(1);
		expect(isChecked(view)).toBe(true);
	});

	it('does not apply a save that finishes after the user opens another agent', async () => {
		let finishSave: () => void = () => {};
		setAgentTraceCollection.mockReturnValueOnce(
			new Promise<void>((resolve) => {
				finishSave = resolve;
			}),
		);
		const view = renderPanel({ collectTraces: false });

		await userEvent.click(toggle(view));
		await view.rerender({ agentId: 'agent-2', collectTraces: false });
		finishSave();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(view.emitted('update:collectTraces')).toBeUndefined();
		expect(isChecked(view)).toBe(false);
	});

	it('does not save when the user cannot edit the agent', async () => {
		const view = renderPanel({ collectTraces: false, disabled: true });

		await userEvent.click(toggle(view));

		expect(setAgentTraceCollection).not.toHaveBeenCalled();
	});
});
