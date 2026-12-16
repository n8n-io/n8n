import type { McpServerPublishState } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';

import McpServerPublishButton from './McpServerPublishButton.vue';

const DRAFT_VERSION_ID = '0198a7a4-0000-7000-8000-00000000d1af';

const neverPublished: McpServerPublishState = {
	status: 'unpublished',
	hasPendingChanges: true,
	publishedVersionNumber: null,
	draftVersionId: DRAFT_VERSION_ID,
};
const pendingChanges: McpServerPublishState = {
	status: 'published',
	hasPendingChanges: true,
	publishedVersionNumber: 2,
	draftVersionId: DRAFT_VERSION_ID,
};
const upToDate: McpServerPublishState = { ...pendingChanges, hasPendingChanges: false };

const renderComponent = createComponentRenderer(McpServerPublishButton);

describe('McpServerPublishButton', () => {
	it.each<[string, McpServerPublishState, string, string, boolean]>([
		['a server that was never published', neverPublished, 'Publish', 'none', true],
		['a server with pending changes', pendingChanges, 'Publish', 'changes', true],
		['a server with no pending changes', upToDate, 'Published', 'published', false],
	])('shows the state of %s', (_case, publishState, label, dot, enabled) => {
		renderComponent({ props: { publishState, canPublish: true } });

		const button = screen.getByTestId('mcp-server-publish-button');
		expect(button).toHaveTextContent(label);
		const indicator = screen.queryByTestId('mcp-server-publish-indicator');
		if (dot === 'none') {
			expect(indicator).not.toBeInTheDocument();
		} else {
			expect(indicator).toHaveAttribute('data-state', dot);
		}
		if (enabled) {
			expect(button).toBeEnabled();
		} else {
			expect(button).toBeDisabled();
		}
	});

	it('emits publish on a click on the button', async () => {
		const { emitted } = renderComponent({
			props: { publishState: pendingChanges, canPublish: true },
		});

		await userEvent.click(screen.getByTestId('mcp-server-publish-button'));

		expect(emitted('publish')).toHaveLength(1);
	});

	it('emits publish from the menu', async () => {
		const { emitted } = renderComponent({
			props: { publishState: pendingChanges, canPublish: true },
		});

		await userEvent.click(screen.getByTestId('mcp-server-publish-menu-trigger'));
		await userEvent.click(await screen.findByTestId('mcp-server-publish-menu-publish'));

		expect(emitted('publish')).toHaveLength(1);
	});

	it('disables the button for a user who cannot publish', async () => {
		const { emitted } = renderComponent({
			props: { publishState: pendingChanges, canPublish: false },
		});

		// The button stays focusable, so its tooltip can tell why it is disabled.
		const button = screen.getByTestId('mcp-server-publish-button');
		expect(button).toHaveAttribute('aria-disabled', 'true');
		await userEvent.click(button);
		expect(emitted('publish')).toBeUndefined();
	});

	it('disables the button while a publish runs', () => {
		renderComponent({
			props: { publishState: pendingChanges, canPublish: true, publishing: true },
		});

		expect(screen.getByTestId('mcp-server-publish-button')).toBeDisabled();
	});
});
