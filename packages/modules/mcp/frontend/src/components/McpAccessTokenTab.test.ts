import userEvent from '@testing-library/user-event';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { ResponseError } from '@n8n/rest-api-client';
import { ref } from 'vue';
import * as api from '../mcp.api';
import McpAccessTokenTab from './McpAccessTokenTab.vue';

vi.mock('../mcp.api');
const { copy, showError } = vi.hoisted(() => ({ copy: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({ copy, copied: ref(false), isSupported: ref(true) }),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const serverUrl = 'https://example.com/mcp-server/http';
const renderComponent = createComponentRenderer(McpAccessTokenTab);

function renderTab(canRotate = true) {
	const pinia = createTestingPinia({ stubActions: false });
	useRBACStore().setGlobalScopes(
		canRotate ? ['mcpApiKey:create', 'mcpApiKey:rotate'] : ['mcpApiKey:create'],
	);
	return renderComponent({ pinia, props: { serverUrl } });
}

describe('McpAccessTokenTab', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(api.fetchApiKey).mockRejectedValue(
			new ResponseError('No key', { httpStatusCode: 404 }),
		);
		vi.mocked(api.rotateApiKey).mockResolvedValue({ apiKey: 'new-key' });
	});

	it('only issues a key after confirmation and copies the returned secret in the configuration', async () => {
		const view = renderTab();
		expect(view.getByDisplayValue(serverUrl)).toBeVisible();
		await userEvent.click(await view.findByRole('button', { name: 'Create API key' }));
		expect(showError).not.toHaveBeenCalled();
		expect(api.rotateApiKey).not.toHaveBeenCalled();
		expect(view.queryByTestId('mcp-access-token-json')).not.toBeInTheDocument();
		await userEvent.click(view.getByRole('button', { name: 'Confirm' }));
		expect(await view.findByDisplayValue('new-key')).toBeVisible();
		expect(api.rotateApiKey).toHaveBeenCalledWith(expect.anything(), 'read-only');
		await userEvent.click(view.getByTestId('mcp-config-snippet-copy'));
		expect(copy).toHaveBeenCalledWith(expect.stringContaining('Bearer new-key'));
		view.unmount();
		vi.mocked(api.fetchApiKey).mockResolvedValue({ apiKey: 'masked' });
		const reopened = renderTab();
		expect(await reopened.findByRole('button', { name: 'Rotate API key' })).toBeVisible();
		expect(reopened.queryByDisplayValue('new-key')).not.toBeInTheDocument();
	});

	it('never renders a GET response and lets the user cancel rotation', async () => {
		vi.mocked(api.fetchApiKey).mockResolvedValue({ apiKey: 'masked' });
		const view = renderTab();
		await userEvent.click(await view.findByRole('button', { name: 'Rotate API key' }));
		expect(view.queryByDisplayValue('masked')).not.toBeInTheDocument();
		expect(view.queryByTestId('mcp-access-token-json')).not.toBeInTheDocument();
		expect(view.getByText(/stops working immediately/)).toBeVisible();
		await userEvent.click(view.getByRole('button', { name: 'Cancel' }));
		expect(api.rotateApiKey).not.toHaveBeenCalled();
		await userEvent.click(view.getByRole('button', { name: 'Rotate API key' }));
		await userEvent.click(view.getByRole('button', { name: 'Confirm' }));
		expect(await view.findByDisplayValue('new-key')).toBeVisible();
	});

	it.each([
		['Build', 'build'],
		['Full access', 'full'],
	])('confirms the selected %s preset before issuance', async (label, preset) => {
		const view = renderTab();
		await userEvent.click(await view.findByRole('radio', { name: label }));
		await userEvent.click(view.getByRole('button', { name: 'Create API key' }));
		expect(api.rotateApiKey).not.toHaveBeenCalled();
		expect(view.getByRole('radio', { name: label })).toBeChecked();
		await userEvent.click(view.getByRole('button', { name: 'Confirm' }));
		expect(api.rotateApiKey).toHaveBeenCalledWith(expect.anything(), preset);
	});

	it('does not offer issuance when the key status is unknown', async () => {
		vi.mocked(api.fetchApiKey).mockRejectedValue(
			new ResponseError('Forbidden', { httpStatusCode: 403 }),
		);
		const view = renderTab();
		await waitAllPromises();
		expect(showError).toHaveBeenCalled();
		expect(view.queryByRole('button', { name: /API key/ })).not.toBeInTheDocument();
	});

	it('does not offer issuance without the rotate permission', async () => {
		const view = renderTab(false);
		await waitAllPromises();
		expect(view.queryByRole('button', { name: /API key/ })).not.toBeInTheDocument();
		expect(view.getByDisplayValue(serverUrl)).toBeVisible();
	});
});
