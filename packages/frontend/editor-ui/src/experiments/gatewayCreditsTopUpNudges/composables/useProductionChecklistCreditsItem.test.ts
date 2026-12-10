import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h, ref, type Ref } from 'vue';
import { render } from '@testing-library/vue';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mockedStore } from '@/__tests__/utils';
import { createTestNode } from '@/__tests__/mocks';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useProductionChecklistCreditsItem } from './useProductionChecklistCreditsItem';

const trackMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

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

/** Runs the composable inside a component, because it registers `onMounted`. */
async function setUp({
	balance = 0.35,
	isPublished = true,
	nodes = [gatewayNode],
	variant = 'variant',
	workflowId = ref('wf-1'),
}: {
	balance?: number;
	isPublished?: boolean;
	nodes?: Array<ReturnType<typeof createTestNode>>;
	variant?: string;
	workflowId?: Ref<string>;
} = {}) {
	mockedStore(usePostHog).getVariant.mockReturnValue(variant);
	const aiGatewayStore = mockedStore(useAiGatewayStore);
	aiGatewayStore.fetchWallet.mockResolvedValue();
	aiGatewayStore.balance = balance;

	let result!: ReturnType<typeof useProductionChecklistCreditsItem>;
	render(
		defineComponent({
			setup() {
				result = useProductionChecklistCreditsItem({
					workflowId: () => workflowId.value,
					nodes: () => nodes,
					isPublished: () => isPublished,
				});
				return () => h('div');
			},
		}),
	);
	await flushPromises();
	return result;
}

describe('useProductionChecklistCreditsItem', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(useSettingsStore).isAiGatewayEnabled = true;
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
	});

	it('shows the runs of this automation left', async () => {
		vi.mocked(getGatewayUsage).mockResolvedValue({
			entries: [usage('exec-1', 0.01), usage('exec-2', 0.01)],
			total: 2,
		});

		const { item } = await setUp();

		expect(item.value).toEqual({
			title: 'Top up Gateway credits',
			description:
				'About 35 runs of this automation left. Production runs stop when credits run out.',
			actionLabel: 'Top up',
			variant: 'warning',
			completed: false,
		});
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'production_checklist', variant: 'variant' }),
		);
	});

	it('ignores the run costs of a workflow that the user left', async () => {
		let resolveUsage: (value: { entries: AiGatewayUsageEntry[]; total: number }) => void = () => {};
		vi.mocked(getGatewayUsage).mockReturnValueOnce(
			new Promise((resolve) => {
				resolveUsage = resolve;
			}),
		);
		const workflowId = ref('wf-1');
		const { item } = await setUp({ workflowId });

		workflowId.value = 'wf-2';
		await flushPromises();
		resolveUsage({ entries: [usage('exec-1', 0.01), usage('exec-2', 0.01)], total: 2 });
		await flushPromises();

		expect(item.value?.description).toBe('$0.35 left. Production runs stop when credits run out.');
	});

	it.each([
		{ balance: 0.35, description: '$0.35 left. Production runs stop when credits run out.' },
		{ balance: 0, description: 'No Gateway credits left. Production runs stop until you top up.' },
	])('shows "$description" without a runs estimate', async ({ balance, description }) => {
		const { item } = await setUp({ balance });

		expect(item.value?.description).toBe(description);
	});

	it('counts the control group as exposed but adds no item', async () => {
		const { item } = await setUp({ variant: 'control' });

		expect(item.value).toBeNull();
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			expect.objectContaining({ placement: 'production_checklist', variant: 'control' }),
		);
	});

	it.each([
		{ case: 'the balance is fine', options: { balance: 0.5 } },
		{ case: 'the workflow is not published', options: { isPublished: false } },
		{ case: 'no node uses Gateway credits', options: { nodes: [ownCredentialNode] } },
	])('adds no item when $case', async ({ options }) => {
		const { item } = await setUp(options);

		expect(item.value).toBeNull();
		expect(trackMock).not.toHaveBeenCalled();
	});
});
