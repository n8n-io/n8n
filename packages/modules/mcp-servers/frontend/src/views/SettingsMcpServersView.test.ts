import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';

import SettingsMcpServersView from './SettingsMcpServersView.vue';

const { getMcpServersSettings, updateMcpServersSettings, showError, setTitle, track } = vi.hoisted(
	() => ({
		getMcpServersSettings: vi.fn(),
		updateMcpServersSettings: vi.fn(),
		showError: vi.fn(),
		setTitle: vi.fn(),
		track: vi.fn(),
	}),
);

vi.mock('../mcp-servers.api', () => ({
	getMcpServersSettings,
	updateMcpServersSettings,
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('@n8n/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({ set: setTitle }),
}));

const render = createComponentRenderer(SettingsMcpServersView);

describe('SettingsMcpServersView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		useSettingsStore().moduleSettings['mcp-servers'] = { enabled: true };
		getMcpServersSettings.mockResolvedValue({ enabled: true });
		updateMcpServersSettings.mockImplementation(
			async (_context, body: { enabled: boolean }) => body,
		);
	});

	it('loads the current switch state and saves turn-off and turn-on choices', async () => {
		const user = userEvent.setup();
		render();

		const toggle = await screen.findByTestId('mcp-servers-enable-toggle');
		expect(toggle).toHaveAttribute('aria-checked', 'true');
		expect(setTitle).toHaveBeenCalledWith('MCP servers');
		expect(screen.getByTestId('mcp-servers-preview-badge')).toBeInTheDocument();
		expect(screen.queryByTestId('mcp-servers-enterprise-readiness-badge')).not.toBeInTheDocument();

		await user.click(toggle);

		await waitFor(() => {
			expect(updateMcpServersSettings).toHaveBeenCalledWith(expect.anything(), { enabled: false });
		});
		expect(toggle).toHaveAttribute('aria-checked', 'false');
		expect(useSettingsStore().moduleSettings['mcp-servers']).toEqual({ enabled: false });
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_TOGGLED_CUSTOM_MCP_SERVERS,
			{ state: false },
		);

		await user.click(toggle);

		await waitFor(() => {
			expect(updateMcpServersSettings).toHaveBeenCalledWith(expect.anything(), { enabled: true });
		});
		expect(toggle).toHaveAttribute('aria-checked', 'true');
		expect(useSettingsStore().moduleSettings['mcp-servers']).toEqual({ enabled: true });
	});

	it('shows the limited enterprise badge on the enterprise plan', async () => {
		useSettingsStore().$patch({
			settings: { license: { planName: 'Enterprise' } },
		});
		render();

		await screen.findByTestId('mcp-servers-enable-toggle');
		expect(screen.getByTestId('mcp-servers-enterprise-readiness-badge')).toBeInTheDocument();
	});

	it('shows a retry button when loading fails and recovers on retry', async () => {
		const user = userEvent.setup();
		getMcpServersSettings.mockRejectedValueOnce(new Error('network error'));
		getMcpServersSettings.mockResolvedValueOnce({ enabled: false });

		render();

		const retry = await screen.findByRole('button', { name: 'Retry' });
		expect(showError).toHaveBeenCalledTimes(1);

		await user.click(retry);

		const toggle = await screen.findByTestId('mcp-servers-enable-toggle');
		expect(toggle).toHaveAttribute('aria-checked', 'false');
		expect(useSettingsStore().moduleSettings['mcp-servers']).toEqual({ enabled: false });
	});

	it('keeps the previous switch state and reports an error when saving fails', async () => {
		const user = userEvent.setup();
		updateMcpServersSettings.mockRejectedValueOnce(new Error('save failed'));

		render();

		const toggle = await screen.findByTestId('mcp-servers-enable-toggle');
		await user.click(toggle);

		await waitFor(() => {
			expect(showError).toHaveBeenCalledTimes(1);
		});
		expect(toggle).toHaveAttribute('aria-checked', 'true');
		expect(useSettingsStore().moduleSettings['mcp-servers']).toEqual({ enabled: true });
		expect(track).not.toHaveBeenCalled();
	});
});
