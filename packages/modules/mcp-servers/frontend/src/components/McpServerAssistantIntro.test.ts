import type { McpServerToolCandidate } from '@n8n/api-types';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';
import { createComponentRenderer } from '@n8n/frontend-test-utils';

import McpServerAssistantIntro from './McpServerAssistantIntro.vue';

const listToolCandidates = vi.hoisted(() => vi.fn());
const permissions = vi.hoisted(() => ({ canAddWorkflows: true }));
vi.mock('../mcp-servers.api', () => ({
	listToolCandidates,
}));
vi.mock('../mcp-servers.permissions', () => ({
	getMcpServerPermissions: () => permissions,
}));

const renderEmptyState = createComponentRenderer(McpServerAssistantIntro, {
	props: {
		projectId: 'project-1',
		serverId: 'srv-1',
	},
});

const usableCandidate: McpServerToolCandidate = {
	workflowId: 'wf-1',
	name: 'Get campaign numbers',
	description: 'Numbers',
	reason: null,
};

const missingTriggerCandidate: McpServerToolCandidate = {
	workflowId: 'wf-2',
	name: 'Weekly newsletter',
	description: null,
	reason: 'missing_trigger',
};

describe('McpServerAssistantIntro', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		permissions.canAddWorkflows = true;
	});

	it('shows the positive intro and suggests adding the missing trigger when a workflow needs it', async () => {
		listToolCandidates.mockResolvedValue([usableCandidate, missingTriggerCandidate]);
		const { emitted } = renderEmptyState();

		expect(screen.getByTestId('mcp-assistant-intro')).toHaveTextContent(
			'Ask me to add tools, improve their descriptions, or get a workflow ready to be a tool. I change the page for you.',
		);
		const suggestion = await screen.findByTestId('mcp-assistant-suggestion');
		expect(suggestion).toHaveTextContent(
			'Add a supported trigger to Weekly newsletter, so that it can be a tool: When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger.',
		);

		await userEvent.click(suggestion);
		expect(emitted('select')).toEqual([
			[
				{
					text: 'Add a supported trigger to Weekly newsletter, so that it can be a tool: When Executed by Another Workflow, Webhook, Form Trigger, Chat Trigger, or Schedule Trigger.',
					prefillType: 'mcp_server_suggestion',
				},
			],
		]);
	});

	it('falls back to suggesting adding workflows when no workflow needs the trigger', async () => {
		listToolCandidates.mockResolvedValue([usableCandidate]);
		const { emitted } = renderEmptyState();

		const suggestion = await screen.findByTestId('mcp-assistant-suggestion');
		expect(suggestion).toHaveTextContent('Add the workflows that fit this server.');

		await userEvent.click(suggestion);
		expect(emitted('select')).toEqual([
			[
				{
					text: 'Add the workflows that fit this server.',
					prefillType: 'mcp_server_suggestion',
				},
			],
		]);
	});

	it('falls back to adding workflows when loading candidates fails', async () => {
		listToolCandidates.mockRejectedValue(new Error('Network error'));
		renderEmptyState();

		const suggestion = await screen.findByTestId('mcp-assistant-suggestion');
		expect(suggestion).toHaveTextContent('Add the workflows that fit this server.');
	});

	it('skips loading candidates and hides the workflow suggestion without workflow permissions', () => {
		permissions.canAddWorkflows = false;
		renderEmptyState();

		expect(screen.getByTestId('mcp-assistant-intro')).toBeInTheDocument();
		expect(listToolCandidates).not.toHaveBeenCalled();
		expect(screen.queryByTestId('mcp-assistant-suggestion')).not.toBeInTheDocument();
	});
});
