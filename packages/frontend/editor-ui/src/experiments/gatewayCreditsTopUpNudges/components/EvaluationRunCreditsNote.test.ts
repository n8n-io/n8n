import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import EvaluationRunCreditsNote from './EvaluationRunCreditsNote.vue';

const openTopUpMock = vi.hoisted(() => vi.fn());
const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: openTopUpMock }),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

const renderComponent = createComponentRenderer(EvaluationRunCreditsNote);

function usage(executionId: string, cost: number): AiGatewayUsageEntry {
	return {
		provider: 'openai',
		model: 'gpt-5-mini',
		timestamp: 0,
		cost,
		metadata: { executionId, workflowId: 'wf-1' },
	};
}

// The run used $3.80: two test cases, plus usage of another execution.
const runUsage = [usage('exec-1', 1.8), usage('exec-2', 1.5), usage('exec-2', 0.5), usage('x', 9)];

function setUp({
	balance = 1.51,
	variant = 'variant',
	isFinished = true,
}: { balance?: number; variant?: string; isFinished?: boolean } = {}) {
	const pinia = createTestingPinia({ stubActions: false });
	mockedStore(useSettingsStore).isAiGatewayEnabled = true;
	mockedStore(usePostHog).getVariant.mockReturnValue(variant);
	const aiGatewayStore = mockedStore(useAiGatewayStore);
	aiGatewayStore.fetchWallet.mockResolvedValue();
	aiGatewayStore.balance = balance;

	return renderComponent({
		pinia,
		props: { executionIds: ['exec-1', 'exec-2'], isFinished },
	});
}

describe('EvaluationRunCreditsNote', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: runUsage, total: runUsage.length });
	});

	it('shows the run cost when the balance does not pay for another run', async () => {
		const { getByText } = setUp();
		await flushPromises();

		expect(getByText('This run used $3.80 of Gateway credits')).toBeInTheDocument();
		expect(getByText('$1.51 left, not enough for another full run.')).toBeInTheDocument();
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'evaluation_run', variant: 'variant' }),
		);
	});

	it('shows the runs left when the balance is low but pays for more runs', async () => {
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [usage('exec-1', 0.1)], total: 1 });

		const { getByText } = setUp({ balance: 0.35 });
		await flushPromises();

		expect(getByText('$0.35 left, enough for about 3 more runs.')).toBeInTheDocument();
	});

	it('opens the top-up flow', async () => {
		const { getByText } = setUp();
		await flushPromises();

		await userEvent.click(getByText('Top up'));

		expect(openTopUpMock).toHaveBeenCalledWith({ source: 'evaluation_run' });
	});

	it('counts the control group as exposed but shows it nothing', async () => {
		const { queryByTestId } = setUp({ variant: 'control' });
		await flushPromises();

		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'evaluation_run', variant: 'control' }),
		);
	});

	it('shows nothing when the balance pays for more runs and is not low', async () => {
		const { queryByTestId } = setUp({ balance: 8 });
		await flushPromises();

		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('shows nothing when the run used no Gateway credits', async () => {
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [usage('x', 1)], total: 1 });

		const { queryByTestId } = setUp({ balance: 0.2 });
		await flushPromises();

		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not read the usage while the run is in progress', async () => {
		setUp({ isFinished: false });
		await flushPromises();

		expect(getGatewayUsage).not.toHaveBeenCalled();
	});
});
