import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import type { ChatNudge } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import LowBalanceChatCard from './LowBalanceChatCard.vue';

const openTopUpMock = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: openTopUpMock }),
}));

const renderComponent = createComponentRenderer(LowBalanceChatCard);

function render(nudge: ChatNudge, subject: 'agent' | 'automation' = 'agent') {
	return renderComponent({
		pinia: createTestingPinia(),
		props: { nudge, subject, source: 'n8n_chat' },
	});
}

describe('LowBalanceChatCard', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it.each([
		{
			nudge: { level: 'low', balance: 0.35, runsLeft: 10 } as const,
			subject: 'agent' as const,
			title: 'Your Gateway credits are running low.',
			message: 'About 10 runs left before this agent stops.',
		},
		{
			nudge: { level: 'low', balance: 0.35, runsLeft: 1 } as const,
			subject: 'automation' as const,
			title: 'Your Gateway credits are running low.',
			message: 'About 1 run left before your automation stops.',
		},
		{
			nudge: { level: 'low', balance: 0.35, runsLeft: 0 } as const,
			subject: 'agent' as const,
			title: 'Your Gateway credits are running low.',
			message: '$0.35 left before this agent stops.',
		},
		{
			nudge: { level: 'low', balance: 0.35, runsLeft: 0 } as const,
			subject: 'automation' as const,
			title: 'Your Gateway credits are running low.',
			message: '$0.35 left before your automation stops.',
		},
		{
			nudge: { level: 'empty', balance: 0, runsLeft: 0 } as const,
			subject: 'agent' as const,
			title: 'Your Gateway credits are empty.',
			message: 'This run stopped. Top up to keep your agents running.',
		},
		{
			nudge: { level: 'empty', balance: 0, runsLeft: 0 } as const,
			subject: 'automation' as const,
			title: 'Your Gateway credits are empty.',
			message: 'This run stopped. Top up to keep your automations running.',
		},
	])('shows "$message"', ({ nudge, subject, title, message }) => {
		const { getByText } = render(nudge, subject);

		expect(getByText(title)).toBeInTheDocument();
		expect(getByText(message)).toBeInTheDocument();
	});

	it('opens the top-up flow and hides the card', async () => {
		const { getByText, emitted } = render({ level: 'low', balance: 0.2, runsLeft: 2 });

		await userEvent.click(getByText('Top up'));

		expect(openTopUpMock).toHaveBeenCalledWith({ source: 'n8n_chat' });
		expect(emitted('dismiss')).toHaveLength(1);
	});

	it('hides the card on "Not now"', async () => {
		const { getByText, emitted } = render({ level: 'low', balance: 0.2, runsLeft: 2 });

		await userEvent.click(getByText('Not now'));

		expect(emitted('dismiss')).toHaveLength(1);
		expect(openTopUpMock).not.toHaveBeenCalled();
	});
});
