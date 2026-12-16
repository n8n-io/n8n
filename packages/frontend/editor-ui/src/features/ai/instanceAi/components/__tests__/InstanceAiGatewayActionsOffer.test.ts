import { describe, it, expect, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import InstanceAiGatewayActionsOffer from '@/features/ai/instanceAi/components/InstanceAiGatewayActionsOffer.vue';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

const searchTheWeb: GatewayActionChip = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
	tags: ['news'],
};
const readWebPage: GatewayActionChip = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
	description: 'Read one web page as clean markdown',
	tags: ['url'],
};

const renderComponent = createComponentRenderer(InstanceAiGatewayActionsOffer);

describe('InstanceAiGatewayActionsOffer', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	// Startup does not wait for the node types, and each chip shows its node's icon.
	it('loads the node types for the chip icons', () => {
		renderComponent({ props: { chips: [searchTheWeb] } });

		expect(useNodeTypesStore().loadNodeTypesIfNotLoaded).toHaveBeenCalled();
	});

	it('names the workflow in the title, says Gateway credits cover the tools, and shows one chip for each action', () => {
		const { getByTestId, getAllByTestId } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		const card = getByTestId('instance-ai-gateway-actions-offer');
		expect(card).toHaveTextContent('Give your workflow superpowers');
		expect(card).toHaveTextContent('Included with your Gateway credits, with nothing to set up.');
		expect(
			getAllByTestId('instance-ai-gateway-action-chip').map((chip) => chip.textContent),
		).toEqual([
			expect.stringContaining('Search the web'),
			expect.stringContaining('Read web page'),
		]);
	});

	it('names the agent in the title when the actions are for an Agent', () => {
		const { getByTestId } = renderComponent({
			props: { chips: [searchTheWeb], targetType: 'agent' },
		});

		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			'Give your agent superpowers',
		);
	});

	it('counts the tools in the add button', () => {
		const { getByTestId } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		expect(getByTestId('instance-ai-gateway-actions-add-all')).toHaveTextContent('Add 2 tools');
	});

	it('says "Add tool" for one tool', () => {
		const { getByTestId } = renderComponent({ props: { chips: [searchTheWeb] } });

		expect(getByTestId('instance-ai-gateway-actions-add-all')).toHaveTextContent('Add tool');
	});

	// The chips only show what the add button adds.
	it('does not make the chips buttons', () => {
		const { queryByRole } = renderComponent({ props: { chips: [searchTheWeb] } });

		expect(queryByRole('button', { name: 'Search the web' })).not.toBeInTheDocument();
	});

	it('asks to add every action, or to dismiss the card', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		await userEvent.click(getByTestId('instance-ai-gateway-actions-add-all'));
		await userEvent.click(getByTestId('instance-ai-gateway-actions-dismiss'));

		expect(emitted().addAll).toHaveLength(1);
		expect(emitted().dismiss).toHaveLength(1);
	});

	it('shows "More tools" only when the host can open the full list', async () => {
		const { queryByTestId, getByTestId, emitted, rerender } = renderComponent({
			props: { chips: [searchTheWeb] },
		});
		expect(queryByTestId('instance-ai-gateway-actions-more')).not.toBeInTheDocument();

		await rerender({ chips: [searchTheWeb], showMoreTools: true });
		await userEvent.click(getByTestId('instance-ai-gateway-actions-more'));

		expect(emitted().moreTools).toHaveLength(1);
	});

	it('shows the action description on hover', async () => {
		const { getAllByTestId, findByText } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		await userEvent.hover(getAllByTestId('instance-ai-gateway-action-chip')[1]);

		expect(await findByText('Read one web page as clean markdown')).toBeInTheDocument();
	});
});
