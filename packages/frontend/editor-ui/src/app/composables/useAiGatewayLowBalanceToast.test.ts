import type { VNode } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { render } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { mockedStore } from '@/__tests__/utils';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useAiGatewayLowBalanceToast } from './useAiGatewayLowBalanceToast';

const showMessageMock = vi.hoisted(() => vi.fn());
const openTopUpMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageMock }),
}));

vi.mock('@/app/composables/useAiGatewayTopUp', () => ({
	useAiGatewayTopUp: () => ({ openTopUp: openTopUpMock }),
}));

function lastToast():
	| { title: string; message: VNode; type: string; duration: number; onClose: () => void }
	| undefined {
	return showMessageMock.mock.lastCall?.[0];
}

describe('useAiGatewayLowBalanceToast', () => {
	let handles: Array<{ close: ReturnType<typeof vi.fn> }>;

	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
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

	it('shows a sticky warning toast with the balance when it is below $0.50', () => {
		mockedStore(useAiGatewayStore).balance = 0.3;

		const shown = useAiGatewayLowBalanceToast().showIfLowBalance();

		expect(shown).toBe(true);
		expect(lastToast()).toMatchObject({
			type: 'warning',
			duration: 0,
			title: 'Running low on Gateway credits',
		});
		const { getByText } = render({ render: () => lastToast()?.message });
		expect(getByText('You have $0.30 left.')).toBeInTheDocument();
	});

	it.each([0.5, 3, undefined])('does not show a toast when the balance is %s', (balance) => {
		mockedStore(useAiGatewayStore).balance = balance;

		const shown = useAiGatewayLowBalanceToast().showIfLowBalance();

		expect(shown).toBe(false);
		expect(showMessageMock).not.toHaveBeenCalled();
	});

	it('replaces the previous toast instead of stacking a second one', () => {
		mockedStore(useAiGatewayStore).balance = 0.2;
		const { showIfLowBalance } = useAiGatewayLowBalanceToast();

		showIfLowBalance();
		showIfLowBalance();

		expect(showMessageMock).toHaveBeenCalledTimes(2);
		expect(handles[0].close).toHaveBeenCalledTimes(1);
		expect(handles[1].close).not.toHaveBeenCalled();
	});

	it('opens the top-up flow and closes the toast when the user clicks "Top up"', async () => {
		mockedStore(useAiGatewayStore).balance = 0.1;
		useAiGatewayLowBalanceToast().showIfLowBalance();
		const { getByText } = render({ render: () => lastToast()?.message });

		await userEvent.click(getByText('Top up'));

		expect(openTopUpMock).toHaveBeenCalledWith({ source: 'canvas_run_toast' });
		expect(handles[0].close).toHaveBeenCalledTimes(1);
	});
});
