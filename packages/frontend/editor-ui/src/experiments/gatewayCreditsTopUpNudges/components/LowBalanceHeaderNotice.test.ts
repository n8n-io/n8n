import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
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
import LowBalanceHeaderNotice from './LowBalanceHeaderNotice.vue';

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

const renderComponent = createComponentRenderer(LowBalanceHeaderNotice, {
	props: { workflowId: 'wf-1' },
});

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

function setUp({
	balance = 0.35,
	published = true,
	nodes = [gatewayNode],
	variant = 'variant',
}: {
	balance?: number;
	published?: boolean;
	nodes?: ReturnType<typeof createTestNode>[];
	variant?: string;
} = {}) {
	const pinia = createTestingPinia({ stubActions: false });
	mockedStore(useSettingsStore).isAiGatewayEnabled = true;
	mockedStore(usePostHog).getVariant.mockReturnValue(variant);
	const aiGatewayStore = mockedStore(useAiGatewayStore);
	aiGatewayStore.fetchWallet.mockResolvedValue();
	aiGatewayStore.balance = balance;

	const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId('wf-1'));
	workflowDocumentStore.setNodes(nodes);
	workflowDocumentStore.setActiveState({
		activeVersionId: published ? 'version-1' : null,
		activeVersion: null,
	});

	return renderComponent({ pinia });
}

describe('LowBalanceHeaderNotice', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
	});

	it('shows the runs left and opens the top-up flow', async () => {
		vi.mocked(getGatewayUsage).mockResolvedValue({
			entries: [usage('exec-1', 0.1), usage('exec-2', 0.1)],
			total: 2,
		});

		const { findByText, getByText } = setUp();

		expect(await findByText('About 3 runs left')).toBeInTheDocument();
		// An href makes the link reachable with the keyboard.
		expect(getByText('Top up').closest('a')).toHaveAttribute('href', '#');
		await userEvent.click(getByText('Top up'));
		expect(openTopUpMock).toHaveBeenCalledWith({ source: 'editor_header' });
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'editor_header', variant: 'variant' }),
		);
	});

	it('ignores the run costs of a workflow that the user left', async () => {
		let resolveUsage: (value: { entries: AiGatewayUsageEntry[]; total: number }) => void = () => {};
		vi.mocked(getGatewayUsage).mockReturnValueOnce(
			new Promise((resolve) => {
				resolveUsage = resolve;
			}),
		);
		const { rerender, findByText, queryByText } = setUp();
		const secondWorkflow = useWorkflowDocumentStore(createWorkflowDocumentId('wf-2'));
		secondWorkflow.setNodes([gatewayNode]);
		secondWorkflow.setActiveState({ activeVersionId: 'version-1', activeVersion: null });

		await rerender({ workflowId: 'wf-2' });
		resolveUsage({ entries: [usage('exec-1', 0.1), usage('exec-2', 0.1)], total: 2 });
		await flushPromises();

		expect(await findByText('$0.35 left')).toBeInTheDocument();
		expect(queryByText(/runs left/)).not.toBeInTheDocument();
	});

	it('shows the balance when the workflow has no usage yet', async () => {
		const { getByText } = setUp();
		await flushPromises();

		expect(getByText('$0.35 left')).toBeInTheDocument();
	});

	it('shows that the credits are empty', async () => {
		const { getByText } = setUp({ balance: 0 });
		await flushPromises();

		expect(getByText('No Gateway credits left')).toBeInTheDocument();
	});

	it('counts the control group as exposed but shows it nothing', async () => {
		const { queryByTestId } = setUp({ variant: 'control' });
		await flushPromises();

		expect(queryByTestId('ai-gateway-low-balance-header-notice')).not.toBeInTheDocument();
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'editor_header', variant: 'control' }),
		);
		expect(getGatewayUsage).not.toHaveBeenCalled();
	});

	it.each([
		{ case: 'the balance is fine', options: { balance: 0.5 } },
		{ case: 'the workflow is not published', options: { published: false } },
		{ case: 'no node uses Gateway credits', options: { nodes: [ownCredentialNode] } },
	])('shows nothing when $case', async ({ options }) => {
		const { queryByTestId } = setUp(options);
		await flushPromises();

		expect(queryByTestId('ai-gateway-low-balance-header-notice')).not.toBeInTheDocument();
		expect(trackMock).not.toHaveBeenCalled();
	});
});
