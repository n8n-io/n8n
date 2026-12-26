import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { ref, unref, type Ref } from 'vue';
import userEvent from '@testing-library/user-event';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { createTestNode } from '@/__tests__/mocks';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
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

const gatewayNode = createTestNode({
	name: 'OpenAI Chat Model',
	credentials: { openAiApi: { id: 'cred-1', name: 'Gateway', __aiGatewayManaged: true } },
});
const ownCredentialNode = createTestNode({
	name: 'Own OpenAI',
	credentials: { openAiApi: { id: 'cred-2', name: 'Mine' } },
});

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
	nodes = [gatewayNode],
}: {
	balance?: number;
	/** A ref lets a test change the variant later, as PostHog does when the flags load. */
	variant?: string | Ref<string | undefined>;
	isFinished?: boolean;
	nodes?: ReturnType<typeof createTestNode>[];
} = {}) {
	const pinia = createTestingPinia({ stubActions: false });
	mockedStore(useSettingsStore).isAiGatewayEnabled = true;
	mockedStore(usePostHog).getVariant.mockImplementation(() => unref(variant));
	const aiGatewayStore = mockedStore(useAiGatewayStore);
	aiGatewayStore.fetchWallet.mockResolvedValue();
	aiGatewayStore.balance = balance;
	useWorkflowDocumentStore(createWorkflowDocumentId('wf-1')).setNodes(nodes);

	return renderComponent({
		pinia,
		props: { workflowId: 'wf-1', executionIds: ['exec-1', 'exec-2'], isFinished },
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
		const { getByRole } = setUp();
		await flushPromises();

		await userEvent.click(getByRole('button', { name: 'Top up' }));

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

		const { queryByTestId } = setUp({ balance: 0.2, nodes: [ownCredentialNode] });
		await flushPromises();

		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		expect(trackMock).not.toHaveBeenCalled();
	});

	describe('when the Gateway returns no usage', () => {
		beforeEach(() => {
			vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
		});

		it('shows the balance when the workflow uses Gateway credits', async () => {
			const { getByText, queryByText } = setUp({ balance: 0.35 });
			await flushPromises();

			expect(getByText('$0.35 of Gateway credits left.')).toBeInTheDocument();
			expect(queryByText(/This run used/)).not.toBeInTheDocument();
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
				expect.objectContaining({ placement: 'evaluation_run' }),
			);
		});

		it('shows an empty balance', async () => {
			const { getByText } = setUp({ balance: 0 });
			await flushPromises();

			expect(getByText('No Gateway credits left.')).toBeInTheDocument();
		});

		it('shows nothing when the balance is not low', async () => {
			const { queryByTestId } = setUp({ balance: 1.51 });
			await flushPromises();

			expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		});

		it('shows nothing when the workflow does not use Gateway credits', async () => {
			const { queryByTestId } = setUp({ balance: 0.35, nodes: [ownCredentialNode] });
			await flushPromises();

			expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
			expect(trackMock).not.toHaveBeenCalled();
		});
	});

	it('ignores the cost of a run that the user left', async () => {
		let resolveUsage: (value: { entries: AiGatewayUsageEntry[]; total: number }) => void = () => {};
		vi.mocked(getGatewayUsage).mockReturnValueOnce(
			new Promise((resolve) => {
				resolveUsage = resolve;
			}),
		);
		const { rerender, queryByTestId } = setUp({ balance: 1 });

		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
		await rerender({ executionIds: ['exec-3'] });
		resolveUsage({ entries: runUsage, total: runUsage.length });
		await flushPromises();

		// Without the cost of the first run, a $1 balance is not low enough for a note.
		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
	});

	it('reads the usage once when the run view passes the same IDs again', async () => {
		const { rerender, getByText } = setUp();
		await flushPromises();

		// The run view builds a new array on each poll.
		await rerender({ executionIds: ['exec-1', 'exec-2'] });
		await flushPromises();

		expect(getGatewayUsage).toHaveBeenCalledTimes(1);
		expect(getByText('This run used $3.80 of Gateway credits')).toBeInTheDocument();
	});

	it('hides the note without a second exposure when the balance refills', async () => {
		const { queryByTestId } = setUp();
		await flushPromises();
		expect(queryByTestId('ai-gateway-evaluation-run-note')).toBeInTheDocument();

		mockedStore(useAiGatewayStore).balance = 50;
		await flushPromises();

		expect(queryByTestId('ai-gateway-evaluation-run-note')).not.toBeInTheDocument();
		expect(trackMock).toHaveBeenCalledTimes(1);
	});

	it('reads the usage only once the user is in the experiment', async () => {
		const variant = ref<string>();
		const { getByText } = setUp({ variant });
		await flushPromises();
		expect(getGatewayUsage).not.toHaveBeenCalled();

		// The flag loads later and puts the user in the experiment.
		variant.value = 'variant';
		await flushPromises();

		expect(getByText('This run used $3.80 of Gateway credits')).toBeInTheDocument();
	});

	it('does not read the usage while the run is in progress', async () => {
		setUp({ isFinished: false });
		await flushPromises();

		expect(getGatewayUsage).not.toHaveBeenCalled();
	});
});
