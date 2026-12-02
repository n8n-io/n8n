import { within, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import McpGatewayCreditsRedirectUrisDialog from './McpGatewayCreditsRedirectUrisDialog.vue';

const renderComponent = createComponentRenderer(McpGatewayCreditsRedirectUrisDialog);

// The dialog teleports to document.body; its root is renderless, so wait for content.
const body = () => within(document.body);

const saveButton = () => body().getByTestId('mcp-gateway-credits-redirect-uris-save');
const inputs = () => body().getAllByTestId('mcp-gateway-credits-redirect-uri-input');

const renderDialog = async (uris: string[]) => {
	const rendered = renderComponent({ props: { open: true, uris } });
	await waitFor(() => {
		expect(saveButton()).toBeInTheDocument();
	});
	return rendered;
};

describe('McpGatewayCreditsRedirectUrisDialog', () => {
	it('shows one empty row when no URIs are saved, and lets the user save an empty list', async () => {
		const { emitted } = await renderDialog([]);

		expect(inputs()).toHaveLength(1);
		expect(inputs()[0]).toHaveValue('');

		await userEvent.click(saveButton());

		expect(emitted('save')).toEqual([[[]]]);
	});

	it('shows the saved URIs exactly as saved', async () => {
		await renderDialog(['https://a.example.com/cb', 'https://b.example.com/cb']);

		expect(inputs().map((input) => (input as HTMLInputElement).value)).toEqual([
			'https://a.example.com/cb',
			'https://b.example.com/cb',
		]);
	});

	it('emits the trimmed URIs and drops empty rows', async () => {
		const { emitted } = await renderDialog([]);

		await userEvent.type(inputs()[0], '  https://nod.example.com/oauth/callback  ');
		await userEvent.click(body().getByTestId('mcp-gateway-credits-redirect-uri-add'));
		await userEvent.click(saveButton());

		expect(emitted('save')).toEqual([[['https://nod.example.com/oauth/callback']]]);
	});

	it.each(['http://nod.example.com/callback', 'http://localhost/callback', 'not-a-uri'])(
		'shows an error and blocks the save for %s',
		async (uri) => {
			await renderDialog([]);

			await userEvent.type(inputs()[0], uri);

			expect(body().getByTestId('mcp-gateway-credits-redirect-uri-error')).toBeVisible();
			expect(saveButton()).toBeDisabled();
		},
	);

	it('disables the add button at the maximum number of URIs', async () => {
		const uris = Array.from(
			{ length: MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS },
			(_, index) => `https://app${index}.example.com/cb`,
		);
		await renderDialog(uris);

		expect(body().getByTestId('mcp-gateway-credits-redirect-uri-add')).toBeDisabled();
	});

	it('shows the new saved list when it changes while the dialog is open', async () => {
		const { rerender } = await renderDialog([]);

		await rerender({ open: true, uris: ['https://nod.example.com/callback'] });

		await waitFor(() => {
			expect(inputs()[0]).toHaveValue('https://nod.example.com/callback');
		});
	});

	it('keeps typed URIs when the same saved list arrives as a new array', async () => {
		const saved = ['https://nod.example.com/callback'];
		const { rerender } = await renderDialog(saved);

		await userEvent.type(inputs()[0], '/extra');
		// Another settings save replaces the array without changing its content.
		await rerender({ open: true, uris: [...saved] });

		expect(inputs()[0]).toHaveValue('https://nod.example.com/callback/extra');
	});

	it('labels each input for screen readers', async () => {
		await renderDialog(['https://nod.example.com/callback']);

		expect(inputs()[0]).toHaveAccessibleName('Redirect URIs');
	});

	it('emits a close request on cancel', async () => {
		const { emitted } = await renderDialog([]);

		await userEvent.click(body().getByRole('button', { name: 'Cancel' }));

		expect(emitted('update:open')).toEqual([[false]]);
	});
});
