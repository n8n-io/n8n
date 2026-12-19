import { createComponentRenderer } from '@/__tests__/render';
import { SURFACE_MCP_ONBOARDING_MODAL_KEY } from '@/experiments/surfaceMcpToNewCloudUsers/constants';
import { STORES } from '@n8n/stores';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { reactive } from 'vue';
import MCPOnboardingModal from './MCPOnboardingModal.vue';

const mockClipboardCopy = vi.fn();
const mockShowError = vi.fn();
const mockHasScope = vi.fn();

vi.mock('@n8n/stores/rbac.store', () => ({
	useRBACStore: () => ({ hasScope: mockHasScope }),
}));

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({
		copy: mockClipboardCopy,
		copied: { value: false },
		isSupported: { value: true },
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showError: mockShowError,
	}),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		urlBaseEditor: 'https://example.n8n.cloud/',
	}),
}));

const mockExperimentStore = {
	trackEnableClicked: vi.fn(),
	trackEnabled: vi.fn(),
	trackEnableFailed: vi.fn(),
	trackDismissed: vi.fn(),
	trackClientSelected: vi.fn(),
	trackSetupShown: vi.fn(),
	trackCopiedParameter: vi.fn(),
};

vi.mock('@/experiments/surfaceMcpToNewCloudUsers/stores/surfaceMcpToNewCloudUsers.store', () => ({
	useSurfaceMcpToNewCloudUsersStore: () => mockExperimentStore,
}));

type MockMcpStore = {
	mcpAccessEnabled: boolean;
	mcpManagedByEnv: boolean;
	serverUrl: string;
	setMcpAccessEnabled: ReturnType<typeof vi.fn>;
};

let mockMcpStore: MockMcpStore;

vi.mock('@n8n/frontend-module-mcp', async (importOriginal) => ({
	...(await importOriginal()),
	useMCPStore: () => mockMcpStore,
}));

const renderMcpOnboardingModal = createComponentRenderer(MCPOnboardingModal, {
	props: {
		data: {
			surface: 'tile',
		},
	},
	pinia: createTestingPinia({
		initialState: {
			[STORES.UI]: {
				modalStateById: {
					[SURFACE_MCP_ONBOARDING_MODAL_KEY]: { open: true },
				},
			},
		},
	}),
	global: {
		stubs: {
			// Stub N8nSwitch to avoid jsdom-triggered spurious model updates.
			N8nSwitch: {
				props: ['modelValue', 'disabled', 'loading'],
				template:
					'<button type="button" role="switch" :data-test-id="$attrs[\'data-test-id\']" :aria-checked="!!modelValue" :disabled="disabled || loading" @click="$emit(\'update:modelValue\')" />',
			},
		},
	},
});

async function renderComponent(options?: Parameters<typeof renderMcpOnboardingModal>[0]) {
	const rendered = renderMcpOnboardingModal(options);
	await rendered.findByTestId('mcp-onboarding-modal-content');
	return rendered;
}

describe('MCPOnboardingModal', () => {
	beforeEach(() => {
		mockClipboardCopy.mockReset();
		mockShowError.mockReset();
		mockHasScope.mockImplementation((scope: string) => scope === 'mcp:manage');
		vi.clearAllMocks();

		mockMcpStore = reactive({
			mcpAccessEnabled: false,
			mcpManagedByEnv: false,
			serverUrl: 'https://example.n8n.cloud/mcp-server/http',
			setMcpAccessEnabled: vi.fn().mockImplementation(async () => {
				mockMcpStore.mcpAccessEnabled = true;
				return true;
			}),
		}) as MockMcpStore;
	});

	it('enables MCP, loads the prompt, and tracks enable telemetry when toggled on', async () => {
		const user = userEvent.setup();
		const { getByRole, findByText, getByTestId } = await renderComponent();

		expect(getByTestId('mcp-onboarding-modal-content')).toBeInTheDocument();
		await user.click(getByRole('switch'));

		expect(mockMcpStore.setMcpAccessEnabled).toHaveBeenCalledWith(true);
		expect(mockExperimentStore.trackEnableClicked).toHaveBeenCalledWith('tile');
		expect(await findByText(/Show me the n8n MCP connector/)).toBeInTheDocument();
		expect(mockExperimentStore.trackEnabled).toHaveBeenCalledWith('tile');
	});

	it('does not let members without management permission enable MCP', async () => {
		mockHasScope.mockReturnValue(false);
		const { getByRole } = await renderComponent();
		expect(getByRole('switch')).toBeDisabled();
	});

	it('hides the prompt when toggled off', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;
		mockMcpStore.setMcpAccessEnabled = vi.fn().mockImplementation(async () => {
			mockMcpStore.mcpAccessEnabled = false;
			return false;
		});

		const { getByRole, findByText, queryByTestId } = await renderComponent();

		await findByText(/Show me the n8n MCP connector/);
		await user.click(getByRole('switch'));

		expect(mockMcpStore.setMcpAccessEnabled).toHaveBeenCalledWith(false);
		expect(queryByTestId('mcp-onboarding-client-setup')).not.toBeInTheDocument();
		expect(mockExperimentStore.trackEnableClicked).not.toHaveBeenCalled();
		expect(mockExperimentStore.trackEnabled).not.toHaveBeenCalled();
	});

	it('disables the toggle when MCP is managed by the environment', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpManagedByEnv = true;

		const { getByRole } = await renderComponent();

		const toggle = getByRole('switch');
		expect(toggle).toBeDisabled();

		await user.click(toggle);

		expect(mockMcpStore.setMcpAccessEnabled).not.toHaveBeenCalled();
	});

	it('renders the prompt immediately when MCP is already enabled on mount', async () => {
		mockMcpStore.mcpAccessEnabled = true;

		const { findByTestId, findByText, getByTestId } = await renderComponent();

		expect(await findByText(/Show me the n8n MCP connector/)).toBeInTheDocument();
		expect(await findByText('https://example.n8n.cloud/mcp-server/http')).toBeInTheDocument();
		expect(await findByText('Paste the prompt in Claude')).toBeInTheDocument();
		expect(await findByText('Paste Server URL')).toBeInTheDocument();
		expect(await findByTestId('mcp-onboarding-claude-server-url')).toBeInTheDocument();
		expect(getByTestId('mcp-onboarding-copy-server-url-button')).toBeEnabled();
		expect(mockExperimentStore.trackSetupShown).toHaveBeenCalledWith('tile', 'claude', 'prompt');
	});

	it('copies the Claude server URL with server-url telemetry', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByTestId } = await renderComponent();

		await user.click(getByTestId('mcp-onboarding-copy-server-url-button'));

		expect(mockClipboardCopy).toHaveBeenCalledWith('https://example.n8n.cloud/mcp-server/http');
		expect(mockExperimentStore.trackCopiedParameter).toHaveBeenCalledWith(
			'tile',
			'claude',
			'server-url',
		);
	});

	it('preserves the resolved prompt if disabling MCP fails', async () => {
		const user = userEvent.setup();
		const error = new Error('disable failed');
		mockMcpStore.mcpAccessEnabled = true;
		mockMcpStore.setMcpAccessEnabled = vi.fn().mockRejectedValue(error);

		const { getByRole, findByText, getByTestId } = await renderComponent();

		await findByText(/Show me the n8n MCP connector/);
		await user.click(getByRole('switch'));

		await waitFor(() => {
			expect(mockShowError).toHaveBeenCalledWith(error, 'Error updating MCP access');
		});
		expect(await findByText(/Show me the n8n MCP connector/)).toBeInTheDocument();
		expect(getByTestId('mcp-onboarding-copy-prompt-button')).toBeEnabled();
	});

	it('switches to Claude Code setup instructions', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, getByTestId } = await renderComponent();

		await user.click(getByText('Claude Code'));

		expect(mockExperimentStore.trackClientSelected).toHaveBeenCalledWith('tile', 'claude_code');
		expect(mockExperimentStore.trackSetupShown).toHaveBeenCalledWith(
			'tile',
			'claude_code',
			'prompt',
		);
		expect(document.body.textContent).toContain('claude mcp add --scope user --transport http n8n');
		expect(getByTestId('mcp-onboarding-restart-step')).toHaveTextContent(
			'Restart Claude Code and connect to n8n',
		);
	});

	it('switches between Claude Code and Codex setup instructions', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, getByTestId, queryByTestId } = await renderComponent();

		await user.click(getByText('Codex'));

		expect(mockExperimentStore.trackClientSelected).toHaveBeenCalledWith('tile', 'codex');
		expect(document.body.textContent).toContain('Paste the prompt in Codex');
		expect(document.body.textContent).toContain('[mcp_servers.n8n]');
		expect(queryByTestId('mcp-onboarding-claude-server-url')).not.toBeInTheDocument();
		expect(getByTestId('mcp-onboarding-restart-step')).toHaveTextContent(
			'Restart Codex and connect to n8n',
		);
	});

	it('switches to Claude setup instructions', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, queryByTestId } = await renderComponent();

		await user.click(getByText('Claude'));

		expect(mockExperimentStore.trackClientSelected).not.toHaveBeenCalled();
		expect(document.body.textContent).toContain('Show me the n8n MCP connector');
		expect(document.body.textContent).toContain('Paste the prompt in Claude');
		expect(document.body.textContent).toContain('Paste Server URL');
		expect(document.body.textContent).not.toContain(
			'claude mcp add --scope user --transport http n8n',
		);
		expect(queryByTestId('mcp-onboarding-restart-step')).not.toBeInTheDocument();
	});

	it('switches to ChatGPT setup instructions', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, getByTestId, queryByTestId } = await renderComponent();

		await user.click(getByText('ChatGPT'));

		expect(mockExperimentStore.trackClientSelected).toHaveBeenCalledWith('tile', 'chatgpt');
		expect(mockExperimentStore.trackSetupShown).toHaveBeenCalledWith(
			'tile',
			'chatgpt',
			'chatgpt_custom_app',
		);
		expect(getByTestId('mcp-onboarding-chatgpt-developer-mode-step')).toBeInTheDocument();
		expect(getByTestId('mcp-onboarding-chatgpt-custom-app-step')).toBeInTheDocument();
		expect(document.body.textContent).toContain('Enable developer mode in ChatGPT');
		expect(document.body.textContent).toContain('Turn on developer mode.');
		expect(document.body.textContent).toContain('App name');
		expect(document.body.textContent).toContain('n8n');
		expect(document.body.textContent).toContain('https://example.n8n.cloud/mcp-server/http');
		expect(document.body.textContent).not.toContain('After you turn it on');
		expect(document.body.textContent).not.toContain('Click Create, then use these values:');
		expect(document.body.textContent).not.toContain('Description');
		expect(document.body.textContent).not.toContain(
			'Connect ChatGPT to this n8n instance through MCP.',
		);
		expect(document.body.textContent).not.toContain('complete the n8n OAuth flow');
		expect(document.body.textContent).not.toContain('[mcp_servers.n8n]');
		expect(queryByTestId('mcp-onboarding-client-setup')).not.toBeInTheDocument();
		expect(queryByTestId('mcp-onboarding-claude-server-url')).not.toBeInTheDocument();
		expect(queryByTestId('mcp-onboarding-copy-prompt-button')).not.toBeInTheDocument();
		expect(queryByTestId('mcp-onboarding-restart-step')).not.toBeInTheDocument();

		await user.click(getByTestId('mcp-onboarding-copy-chatgpt-server-url-button'));

		expect(mockClipboardCopy).toHaveBeenCalledWith('https://example.n8n.cloud/mcp-server/http');
		expect(mockExperimentStore.trackCopiedParameter).toHaveBeenCalledWith(
			'tile',
			'chatgpt',
			'server-url',
		);

		await user.click(getByTestId('mcp-onboarding-copy-chatgpt-app-name-button'));

		expect(mockClipboardCopy).toHaveBeenCalledWith('n8n');
		expect(mockExperimentStore.trackCopiedParameter).toHaveBeenCalledWith(
			'tile',
			'chatgpt',
			'chatgpt-app-name',
		);
	});

	it('switches to Cursor setup instructions', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, getByTestId } = await renderComponent();

		await user.click(getByText('Cursor'));

		expect(mockExperimentStore.trackClientSelected).toHaveBeenCalledWith('tile', 'cursor');
		expect(document.body.textContent).toContain('~/.cursor/mcp.json');
		expect(document.body.textContent).toContain('complete the n8n OAuth flow');
		expect(document.body.textContent).not.toContain('Authorization');
		expect(getByTestId('mcp-onboarding-restart-step')).toHaveTextContent(
			'Restart Cursor and connect to n8n',
		);
	});

	it('forwards prompt copy telemetry with the selected client', async () => {
		const user = userEvent.setup();
		mockMcpStore.mcpAccessEnabled = true;

		const { getByText, getByTestId } = await renderComponent();

		await user.click(getByText('Cursor'));
		await user.click(getByTestId('mcp-onboarding-copy-prompt-button'));

		expect(mockExperimentStore.trackCopiedParameter).toHaveBeenCalledWith(
			'tile',
			'cursor',
			'agent-prompt',
		);
	});

	it('tracks tile modal close as a dismissal when MCP remains disabled', async () => {
		const user = userEvent.setup();
		const { getByTestId } = await renderComponent({ props: { data: { surface: 'tile' } } });

		await user.click(getByTestId('dialog-close-button'));

		expect(mockExperimentStore.trackDismissed).toHaveBeenCalledWith('tile', {
			activeClient: 'claude',
			enabledDuringThisOpen: false,
			mcpAccessEnabled: false,
		});
	});
});
