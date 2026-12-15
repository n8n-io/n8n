import type { McpServerToolResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';

import McpServerToolChip from './McpServerToolChip.vue';

const tool: McpServerToolResponse = {
	id: '0190a8d6-4a2e-7000-8000-0000000000a1',
	serverId: '0190a8d6-4a2e-7000-8000-000000000001',
	kind: 'workflow',
	targetId: 'wf-1',
	toolName: 'get_pipeline',
	description: 'Returns the pipeline numbers',
	draftSource: 'ai',
	position: 0,
	brokenReason: null,
	unpublishedChange: null,
	createdAt: '2026-11-24T10:00:00.000Z',
	updatedAt: '2026-11-24T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(McpServerToolChip);

describe('McpServerToolChip', () => {
	it('shows no pencil for a tool that the published version has', () => {
		renderComponent({ props: { tool } });

		expect(screen.queryByTestId('mcp-tool-chip-unpublished')).not.toBeInTheDocument();
	});

	it.each([
		['added', 'Added since the last publish'],
		['changed', 'Changed since the last publish'],
	] as const)(
		'shows the pencil and "Not published yet" for a tool with the change "%s"',
		async (unpublishedChange, detail) => {
			renderComponent({ props: { tool: { ...tool, unpublishedChange }, serverPublished: true } });

			expect(screen.getByTestId('mcp-tool-chip-unpublished')).toBeInTheDocument();
			await userEvent.hover(screen.getByTestId('mcp-tool-chip'));
			expect((await screen.findAllByText('Not published yet')).length).toBeGreaterThan(0);
			expect(screen.getAllByText(detail).length).toBeGreaterThan(0);
		},
	);

	it('shows only "Not published yet" for a server that was never published', async () => {
		renderComponent({
			props: { tool: { ...tool, unpublishedChange: 'added' }, serverPublished: false },
		});

		await userEvent.hover(screen.getByTestId('mcp-tool-chip'));
		expect((await screen.findAllByText('Not published yet')).length).toBeGreaterThan(0);
		expect(screen.queryByText('Added since the last publish')).not.toBeInTheDocument();
	});

	it('shows the warning reasons and the publish note together', async () => {
		renderComponent({
			props: {
				tool: { ...tool, unpublishedChange: 'changed' },
				warningReasons: ['Add a description'],
			},
		});

		expect(screen.getByTestId('mcp-tool-chip-warning')).toBeInTheDocument();
		expect(screen.getByTestId('mcp-tool-chip-unpublished')).toBeInTheDocument();
		await userEvent.hover(screen.getByTestId('mcp-tool-chip'));
		expect((await screen.findAllByText('Add a description')).length).toBeGreaterThan(0);
		expect(screen.getAllByText('Not published yet').length).toBeGreaterThan(0);
	});

	it('shows no pencil while AI drafts the tool', () => {
		renderComponent({ props: { tool: { ...tool, unpublishedChange: 'added' }, drafting: true } });

		expect(screen.queryByTestId('mcp-tool-chip-unpublished')).not.toBeInTheDocument();
	});
});
