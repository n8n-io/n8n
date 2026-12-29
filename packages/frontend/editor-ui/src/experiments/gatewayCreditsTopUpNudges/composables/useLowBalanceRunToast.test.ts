import type { VNode } from 'vue';
import type { AiGatewayUsageEntry } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mockedStore } from '@/__tests__/utils';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { usePostHog } from '@/app/stores/posthog.store';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useLowBalanceRunToast } from './useLowBalanceRunToast';

const showMessageMock = vi.hoisted(() => vi.fn());
const openTopUpMock = vi.hoisted(() => vi.fn());
const trackMock = vi.hoisted(() => vi.fn());
const isDroppedMock = vi.hoisted(() => vi.fn(() => false));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageMock }),
	isDroppedNotification: isDroppedMock,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: openTopUpMock }),
}));

vi.mock('@/features/ai/assistant/assistant.api', () => ({
	getGatewayUsage: vi.fn(),
}));

const run = { executionId: 'exec-3', workflowId: 'wf-1' };

function usage(executionId: string, cost: number, workflowId = 'wf-1'): AiGatewayUsageEntry {
	return {
		provider: 'openai',
		model: 'gpt-5-mini',
		timestamp: 0,
		cost,
		metadata: { executionId, workflowId },
	};
}

function lastToast():
	| { title: string; message: VNode; type: string; duration: number; onClose: () => void }
	| undefined {
	return showMessageMock.mock.lastCall?.[0];
}

function renderToastMessage() {
	return render({ render: () => lastToast()?.message });
}

describe('useLowBalanceRunToast', () => {
	let handles: Array<{ close: ReturnType<typeof vi.fn> }>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia({ stubActions: false }));
		mockedStore(usePostHog).getVariant.mockReturnValue('variant');
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries: [], total: 0 });
		handles = [];
		showMessageMock.mockImplementation(() => {
			const handle = { close: vi.fn() };
			handles.push(handle);
			return handle;
		});
	});

	afterEach(() => {
		// Closing the toast clears the module-level handle, so tests stay independent.
		lastToast()?.onClose();
	});

	it.each([
		{
			case: 'the run cost and the runs left',
			balance: 0.35,
			entries: [usage('exec-3', 0.1), usage('exec-2', 0.05), usage('exec-2', 0.05)],
			message: 'This run used $0.10. You have $0.35 left, enough for about 3 more runs.',
		},
		{
			case: 'only the runs left when the Gateway has not recorded this run yet',
			balance: 0.35,
			entries: [usage('exec-2', 0.1), usage('exec-1', 5, 'other-workflow')],
			message: 'You have $0.35 left, enough for about 3 more runs.',
		},
		{
			case: 'one run left in the singular',
			balance: 0.15,
			entries: [usage('exec-2', 0.1)],
			message: 'You have $0.15 left, enough for about 1 more run.',
		},
		{
			case: 'no runs left when one run costs more than the balance',
			balance: 0.05,
			entries: [usage('exec-3', 0.0042), usage('exec-2', 0.2)],
			message: 'This run used $0.004. You have $0.05 left.',
		},
		{
			case: 'only the balance when the workflow has no usage',
			balance: 0.35,
			entries: [usage('exec-1', 0.1, 'other-workflow')],
			message: 'You have $0.35 left.',
		},
	])('shows $case', async ({ balance, entries, message }) => {
		mockedStore(useAiGatewayStore).balance = balance;
		vi.mocked(getGatewayUsage).mockResolvedValue({ entries, total: entries.length });

		const shown = await useLowBalanceRunToast().showIfLowBalance(run);

		expect(shown).toBe(true);
		expect(lastToast()).toMatchObject({
			type: 'warning',
			duration: 0,
			title: 'Running low on Gateway credits',
		});
		expect(renderToastMessage().getByText(message)).toBeInTheDocument();
	});

	it('shows only the balance when the usage request fails', async () => {
		mockedStore(useAiGatewayStore).balance = 0.35;
		vi.mocked(getGatewayUsage).mockRejectedValue(new Error('Gateway unavailable'));

		await useLowBalanceRunToast().showIfLowBalance(run);

		expect(renderToastMessage().getByText('You have $0.35 left.')).toBeInTheDocument();
	});

	it('counts the control group as exposed but shows it nothing', async () => {
		mockedStore(usePostHog).getVariant.mockReturnValue('control');
		mockedStore(useAiGatewayStore).balance = 0.2;

		const shown = await useLowBalanceRunToast().showIfLowBalance(run);

		expect(shown).toBe(false);
		expect(trackMock).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_TOP_UP_NUDGE_EXPOSED,
			{
				placement: 'canvas_run_toast',
				variant: 'control',
				'$feature/168_gateway_credits_top_up_nudges': 'control',
			},
		);
		expect(getGatewayUsage).not.toHaveBeenCalled();
		expect(showMessageMock).not.toHaveBeenCalled();
	});

	it.each([0.5, undefined])('does nothing when the balance is %s', async (balance) => {
		mockedStore(useAiGatewayStore).balance = balance;

		const shown = await useLowBalanceRunToast().showIfLowBalance(run);

		expect(shown).toBe(false);
		expect(trackMock).not.toHaveBeenCalled();
		expect(showMessageMock).not.toHaveBeenCalled();
	});

	it('reports a toast that the toast system dropped as not shown', async () => {
		mockedStore(useAiGatewayStore).balance = 0.2;
		isDroppedMock.mockReturnValueOnce(true);
		const { showIfLowBalance } = useLowBalanceRunToast();

		expect(await showIfLowBalance(run)).toBe(false);
		await showIfLowBalance(run);

		// The dropped toast is not the active toast, so the next toast does not close it.
		expect(handles[0].close).not.toHaveBeenCalled();
	});

	it('titles the toast for an empty balance', async () => {
		mockedStore(useAiGatewayStore).balance = 0;

		await useLowBalanceRunToast().showIfLowBalance(run);

		expect(lastToast()?.title).toBe('No Gateway credits left');
	});

	it.each([
		{ balance: 0, shown: true },
		{ balance: 0.2, shown: false },
	])(
		'shows the toast after a failed run only when the balance is empty ($balance)',
		async ({ balance, shown }) => {
			mockedStore(useAiGatewayStore).balance = balance;

			expect(await useLowBalanceRunToast().showIfLowBalance(run, { emptyOnly: true })).toBe(shown);
			expect(trackMock).toHaveBeenCalledTimes(shown ? 1 : 0);
		},
	);

	it('shows no toast when a top-up lands while the usage request runs', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = 0;
		vi.mocked(getGatewayUsage).mockImplementationOnce(async () => {
			aiGatewayStore.balance = 20;
			return { entries: [], total: 0 };
		});

		expect(await useLowBalanceRunToast().showIfLowBalance(run, { emptyOnly: true })).toBe(false);
		expect(showMessageMock).not.toHaveBeenCalled();
	});

	it('closes the earlier toast when a top-up lands while the next usage request runs', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = 0.2;
		const { showIfLowBalance } = useLowBalanceRunToast();
		await showIfLowBalance(run);
		vi.mocked(getGatewayUsage).mockImplementationOnce(async () => {
			aiGatewayStore.balance = 20;
			return { entries: [], total: 0 };
		});

		expect(await showIfLowBalance(run)).toBe(false);
		expect(handles[0].close).toHaveBeenCalledTimes(1);
		expect(showMessageMock).toHaveBeenCalledTimes(1);
	});

	it('keeps the earlier toast when the balance runs out while the next usage request runs', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = 0.2;
		const { showIfLowBalance } = useLowBalanceRunToast();
		await showIfLowBalance(run);
		vi.mocked(getGatewayUsage).mockImplementationOnce(async () => {
			aiGatewayStore.balance = 0;
			return { entries: [], total: 0 };
		});

		await showIfLowBalance(run);

		expect(handles[0].close).not.toHaveBeenCalled();
	});

	it('closes the earlier toast when a later run leaves the balance fine', async () => {
		const aiGatewayStore = mockedStore(useAiGatewayStore);
		aiGatewayStore.balance = 0.2;
		const { showIfLowBalance } = useLowBalanceRunToast();
		await showIfLowBalance(run);

		// The user topped up before the next run.
		aiGatewayStore.balance = 20;

		expect(await showIfLowBalance(run)).toBe(false);
		expect(handles[0].close).toHaveBeenCalledTimes(1);
	});

	it('replaces the previous toast instead of stacking a second one', async () => {
		mockedStore(useAiGatewayStore).balance = 0.2;
		const { showIfLowBalance } = useLowBalanceRunToast();

		await showIfLowBalance(run);
		await showIfLowBalance(run);

		expect(showMessageMock).toHaveBeenCalledTimes(2);
		expect(handles[0].close).toHaveBeenCalledTimes(1);
		expect(handles[1].close).not.toHaveBeenCalled();
	});

	it('opens the top-up flow and closes the toast when the user clicks "Top up"', async () => {
		mockedStore(useAiGatewayStore).balance = 0.1;
		await useLowBalanceRunToast().showIfLowBalance(run);

		await userEvent.click(renderToastMessage().getByRole('button', { name: 'Top up' }));

		expect(openTopUpMock).toHaveBeenCalledWith({ source: 'canvas_run_toast' });
		expect(handles[0].close).toHaveBeenCalledTimes(1);
	});
});
