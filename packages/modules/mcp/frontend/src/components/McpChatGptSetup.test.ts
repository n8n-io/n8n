import { waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ref } from 'vue';
import McpChatGptSetup from './McpChatGptSetup.vue';

const { copySpy } = vi.hoisted(() => ({ copySpy: vi.fn() }));

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({ copy: copySpy, copied: ref(false), isSupported: ref(true) }),
}));

const SERVER_URL = 'https://acme.app.n8n.cloud/mcp-server/http';
const TEST_PROMPT = 'Use n8n to list the n8n projects I can access. Do not change anything.';

const renderComponent = createComponentRenderer(McpChatGptSetup, {
	props: { serverUrl: SERVER_URL },
});

type RenderResult = ReturnType<typeof renderComponent>;

const step = (result: RenderResult, id: string) =>
	within(result.getByTestId(`mcp-chatgpt-step-${id}`));

/** Opens a hint by its question and checks the data-attr that PostHog uses for the click. */
const expandHint = async (result: RenderResult, testId: string, question: string) => {
	const hint = within(result.getByTestId(testId));
	const toggle = hint.getByRole('button', { name: question });
	expect(toggle).toHaveAttribute('data-attr', testId);
	await userEvent.click(toggle);
	return hint;
};

const platformOption = (result: RenderResult, name: 'Web' | 'Desktop') =>
	within(result.getByRole('radiogroup', { name: 'Where you use ChatGPT' })).getByRole('radio', {
		name,
	});

const showDesktopSetup = async (result: RenderResult) => {
	await userEvent.click(platformOption(result, 'Desktop'));
};

const DESKTOP_SCOPE = 'For local Work and Codex sessions';

describe('McpChatGptSetup', () => {
	beforeEach(() => {
		copySpy.mockClear();
	});

	describe('web', () => {
		it('shows the four web steps by default', () => {
			const result = renderComponent();

			expect(platformOption(result, 'Web')).toHaveAttribute('aria-checked', 'true');
			expect(platformOption(result, 'Desktop')).toHaveAttribute('aria-checked', 'false');
			expect(result.queryByText(DESKTOP_SCOPE)).not.toBeInTheDocument();
			const steps = result.getByTestId('mcp-chatgpt-steps');
			expect(within(steps).getAllByRole('listitem')).toHaveLength(4);
			expect(steps).toHaveTextContent(
				/Copy your n8n server URL.*Open Plugins in ChatGPT.*Set up the n8n plugin.*Install the plugin and connect/,
			);
		});

		it('marks each platform option for analytics', () => {
			const result = renderComponent();

			expect(within(platformOption(result, 'Web')).getByText('Web')).toHaveAttribute(
				'data-attr',
				'mcp-chatgpt-platform-web',
			);
			expect(within(platformOption(result, 'Desktop')).getByText('Desktop')).toHaveAttribute(
				'data-attr',
				'mcp-chatgpt-platform-desktop',
			);
		});

		it('shows the server URL and emits server-url when the user copies it', async () => {
			const result = renderComponent();
			const copyStep = step(result, 'copyUrl');

			expect(copyStep.getByRole('textbox')).toHaveValue(SERVER_URL);

			await userEvent.click(copyStep.getByRole('button'));

			expect(copySpy).toHaveBeenCalledWith(SERVER_URL);
			expect(result.emitted('copy')).toEqual([['server-url']]);
		});

		it('shows the Open Plugins button beside the step title', () => {
			const result = renderComponent();

			const titleRow = step(result, 'openPlugins').getByText(
				'Open Plugins in ChatGPT',
			).parentElement;
			expect(titleRow).toContainElement(result.getByTestId('mcp-chatgpt-open-plugins'));
			expect(result.getAllByText('Open Plugins in ChatGPT')).toHaveLength(1);
		});

		it('links to the ChatGPT Plugins page in a new tab', () => {
			const result = renderComponent();

			const link = result.getByTestId('mcp-chatgpt-open-plugins');
			expect(link.tagName).toBe('A');
			expect(link).toHaveAttribute('href', 'https://chatgpt.com/plugins');
			expect(link).toHaveAttribute('target', '_blank');
			expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
			expect(link).toHaveAttribute('data-attr', 'mcp-chatgpt-open-plugins');
			expect(link).toHaveTextContent('Open Plugins');
			expect(link.querySelector('[data-icon="external-link"]')).toHaveAttribute(
				'aria-hidden',
				'true',
			);
		});

		it('names the ChatGPT controls that the user selects', () => {
			const result = renderComponent();

			const openPlugins = step(result, 'openPlugins');
			expect(openPlugins.getByText('Add', { selector: 'strong' })).toBeInTheDocument();
			expect(
				openPlugins.getByText('Add custom MCP server', { selector: 'strong' }),
			).toBeInTheDocument();

			const createPlugin = step(result, 'createPlugin');
			for (const label of [
				'n8n',
				'Connection',
				'OAuth',
				'I understand and want to continue',
				'Create as a plugin',
			]) {
				expect(createPlugin.getByText(label, { selector: 'strong' })).toBeInTheDocument();
			}
			expect(step(result, 'createPlugin').getByText(/Name it/)).toHaveTextContent(
				'Name it n8n. Paste the URL under Connection and choose OAuth. Select I understand and want to continue, then select Create as a plugin.',
			);
			expect(step(result, 'installPlugin').getByText(/Install it if prompted/)).toBeInTheDocument();
		});

		it('tells the user what to do when the custom MCP server option is missing', async () => {
			const result = renderComponent();

			expect(result.queryByText(/only admins and members they allow/)).not.toBeInTheDocument();

			const hint = await expandHint(
				result,
				'mcp-chatgpt-hint-missing-option',
				"Can't find this option?",
			);

			expect(hint.getByText(/only admins and members they allow/)).toBeVisible();
		});

		it('explains how to check the connection with the n8n plugin', async () => {
			const result = renderComponent();

			const hint = await expandHint(
				result,
				'mcp-chatgpt-hint-check-connection',
				'How do I check the connection?',
			);

			expect(hint.getByText('@', { selector: 'strong' })).toBeInTheDocument();
			expect(hint.getByText(/select your n8n plugin/)).toHaveTextContent(
				'In a new chat, type @ and select your n8n plugin. Try this request:',
			);
			expect(hint.getByTestId('mcp-config-snippet')).toHaveTextContent(TEST_PROMPT);
			expect(hint.getByText('If ChatGPT shows your projects, n8n is connected.')).toBeVisible();
		});

		it('emits test-prompt when the user copies the test request', async () => {
			const result = renderComponent();
			const hint = await expandHint(
				result,
				'mcp-chatgpt-hint-check-connection',
				'How do I check the connection?',
			);

			await userEvent.click(hint.getByTestId('mcp-config-snippet-copy'));

			expect(copySpy).toHaveBeenCalledWith(TEST_PROMPT);
			expect(result.emitted('copy')).toEqual([['test-prompt']]);
		});
	});

	describe('desktop', () => {
		it('switches to the four desktop steps', async () => {
			const result = renderComponent();

			await showDesktopSetup(result);

			expect(platformOption(result, 'Desktop')).toHaveAttribute('aria-checked', 'true');
			expect(platformOption(result, 'Web')).toHaveAttribute('aria-checked', 'false');
			expect(result.queryByText(DESKTOP_SCOPE)).not.toBeInTheDocument();
			const steps = result.getByTestId('mcp-chatgpt-steps');
			expect(within(steps).getAllByRole('listitem')).toHaveLength(4);
			expect(steps).toHaveTextContent(
				/Copy your n8n server URL.*Open Settings in the desktop app.*Add the server.*Sign in to n8n/,
			);
			expect(result.queryByTestId('mcp-chatgpt-open-plugins')).not.toBeInTheDocument();
			expect(step(result, 'copyUrl').getByRole('textbox')).toHaveValue(SERVER_URL);
		});

		it('names the desktop controls that the user selects', async () => {
			const result = renderComponent();
			await showDesktopSetup(result);

			const openSettings = step(result, 'openSettings');
			for (const label of ['Plugins', 'Add', 'Add MCP server']) {
				expect(openSettings.getByText(label, { selector: 'strong' })).toBeInTheDocument();
			}
			const addServer = step(result, 'addServer');
			for (const label of ['n8n', 'Streamable HTTP', 'URL', 'Save', 'Restart']) {
				expect(addServer.getByText(label, { selector: 'strong' })).toBeInTheDocument();
			}
			expect(addServer.getByText(/Leave the token and header fields empty/)).toBeInTheDocument();
			expect(
				step(result, 'signIn').getByText('Authenticate', { selector: 'strong' }),
			).toBeInTheDocument();
		});

		it('warns about an n8n server that Codex already added', async () => {
			const result = renderComponent();
			await showDesktopSetup(result);

			const hint = await expandHint(
				result,
				'mcp-chatgpt-hint-existing-server',
				'Already set up n8n in Codex?',
			);

			expect(hint.getByText(/Check for an existing n8n server on this computer/)).toBeVisible();
		});

		it('explains how to check the connection with /mcp', async () => {
			const result = renderComponent();
			await showDesktopSetup(result);

			const hint = await expandHint(
				result,
				'mcp-chatgpt-hint-check-connection',
				'How do I check the connection?',
			);

			expect(hint.getByText('/mcp', { selector: 'strong' })).toBeInTheDocument();
			expect(hint.getByText(/to check the server/)).toHaveTextContent(
				'In a new chat, use /mcp to check the server. Try this request:',
			);
			expect(hint.queryByText('@', { selector: 'strong' })).not.toBeInTheDocument();
			expect(hint.getByTestId('mcp-config-snippet')).toHaveTextContent(TEST_PROMPT);
		});

		it('returns to the web steps from the segment control', async () => {
			const result = renderComponent();
			await showDesktopSetup(result);

			await userEvent.click(platformOption(result, 'Web'));

			expect(platformOption(result, 'Web')).toHaveAttribute('aria-checked', 'true');
			expect(result.queryByText(DESKTOP_SCOPE)).not.toBeInTheDocument();
			expect(result.getByTestId('mcp-chatgpt-open-plugins')).toBeInTheDocument();
		});

		it('selects the platform from the keyboard', async () => {
			const result = renderComponent();

			platformOption(result, 'Web').focus();
			await userEvent.keyboard('{ArrowRight}');

			await waitFor(() => {
				expect(platformOption(result, 'Desktop')).toHaveAttribute('aria-checked', 'true');
			});
			expect(result.getByTestId('mcp-chatgpt-steps')).toHaveTextContent(
				'Open Settings in the desktop app',
			);
		});
	});
});
