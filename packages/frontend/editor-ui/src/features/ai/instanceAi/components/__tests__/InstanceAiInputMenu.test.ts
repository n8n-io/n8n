import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { getTooltip } from '@/__tests__/utils';
import InstanceAiInputMenu from '../InstanceAiInputMenu.vue';

const { action, refreshSkills, track, coachmark } = vi.hoisted(() => ({
	action: vi.fn(),
	refreshSkills: vi.fn(),
	track: vi.fn(),
	coachmark: { show: false },
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('../../composables/useInstanceAiInputMenuItems', async () => {
	const { ref } = await import('vue');

	return {
		useInstanceAiInputMenuItems: (_attachFiles: () => void) => ({
			menuItems: ref([{ id: 'action', label: 'Action', data: { action } }]),
			disconnectedConnectionCount: ref(0),
			refreshSkills,
			handleSubMenuToggle: vi.fn(),
			handleSearch: vi.fn(),
		}),
	};
});

vi.mock('../../composables/useLocalBrowserCoachmark', async (importOriginal) => {
	const { ref } = await import('vue');

	return {
		...(await importOriginal<typeof import('../../composables/useLocalBrowserCoachmark')>()),
		useLocalBrowserCoachmark: () => ({
			shouldShowCoachmark: ref(coachmark.show),
			onDismissCoachmark: vi.fn(),
		}),
	};
});

const renderComponent = createComponentRenderer(InstanceAiInputMenu);

describe('InstanceAiInputMenu', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		coachmark.show = false;
	});

	it('links the virtual browser hint to its docs page', async () => {
		coachmark.show = true;
		const { findByTestId } = renderComponent();

		const link = await findByTestId('instance-ai-local-browser-coachmark-docs');

		expect(link).toHaveAttribute(
			'href',
			'https://docs.n8n.io/build/ways-of-building-workflows/n8n-assistant/virtual-browser',
		);
		expect(link).toHaveAttribute('target', '_blank');
	});

	it('renders the non-send button as a labeled ghost button', () => {
		const { getByRole } = renderComponent();
		const button = getByRole('button', { name: /Add .*files/ });

		expect(button.className).toContain('ghost');
		expect(button).toHaveAccessibleName();
	});

	it('tracks clicking the plus button', async () => {
		const { getByRole } = renderComponent();

		await userEvent.click(getByRole('button', { name: /Add .*files/ }));

		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_AI_ASSISTANT_INPUT_PLUS_BUTTON,
			{},
		);
	});

	it('runs the selected menu action once', async () => {
		const { getByRole } = renderComponent();

		await userEvent.click(getByRole('button', { name: /Add .*files/ }));
		await userEvent.click(getByRole('menuitem', { name: 'Action' }));

		expect(action).toHaveBeenCalledOnce();
	});

	it('refreshes skills each time the menu opens', async () => {
		const { getByRole } = renderComponent();
		const trigger = getByRole('button', { name: /Add .*files/ });
		expect(refreshSkills).not.toHaveBeenCalled();

		await userEvent.click(trigger);
		expect(refreshSkills).toHaveBeenCalledOnce();

		await userEvent.click(getByRole('menuitem', { name: 'Action' }));
		expect(refreshSkills).toHaveBeenCalledOnce();

		await userEvent.click(trigger);
		expect(refreshSkills).toHaveBeenCalledTimes(2);
	});

	it('disables both the trigger and menu interaction', async () => {
		const { getByRole, queryByRole } = renderComponent({ props: { disabled: true } });
		const trigger = getByRole('button', { name: /Add .*files/ });

		expect(trigger).toBeDisabled();
		await userEvent.click(trigger);
		expect(queryByRole('menuitem', { name: 'Action' })).not.toBeInTheDocument();
		expect(action).not.toHaveBeenCalled();
	});

	it('closes an open menu when it becomes disabled', async () => {
		const { getByRole, queryByRole, rerender } = renderComponent();

		await userEvent.click(getByRole('button', { name: /Add .*files/ }));
		expect(getByRole('menuitem', { name: 'Action' })).toBeInTheDocument();

		await rerender({ disabled: true });

		await waitFor(() =>
			expect(queryByRole('menuitem', { name: 'Action' })).not.toBeInTheDocument(),
		);
	});

	it('explains the streaming restriction on focus and blocks menu activation', async () => {
		const user = userEvent.setup();
		const { getByRole, queryByRole, rerender } = renderComponent({
			props: { disabled: true, isStreaming: true },
		});
		const trigger = getByRole('button', { name: /Add .*files/ });
		expect(trigger).toHaveAttribute('aria-disabled', 'true');
		await user.tab();
		expect(trigger).toHaveFocus();
		await waitFor(() => {
			expect(getTooltip()).toHaveTextContent(
				'Stop the response to add context with connectors, files, and more',
			);
		});
		expect(trigger).toHaveAccessibleDescription(
			'Stop the response to add context with connectors, files, and more',
		);
		await user.keyboard('{Enter} ');
		await user.click(trigger);
		expect(queryByRole('menuitem', { name: 'Action' })).not.toBeInTheDocument();
		expect(action).not.toHaveBeenCalled();
		expect(track).not.toHaveBeenCalled();

		await rerender({ disabled: false, isStreaming: false });
		expect(getByRole('button', { name: /Add .*files/ })).toBeEnabled();
	});
});
