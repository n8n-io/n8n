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

	it('asks to add tools that Gateway credits cover, and shows one chip for each action', () => {
		const { getByTestId, getAllByTestId } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			"Want to give this workflow more tools? Gateway credits cover them, so you don't need accounts or API keys.",
		);
		expect(
			getAllByTestId('instance-ai-gateway-action-chip').map((chip) => chip.textContent),
		).toEqual([
			expect.stringContaining('Search the web'),
			expect.stringContaining('Read web page'),
		]);
	});

	// The visible title is the accessible name; the plus icon only decorates.
	it('names each chip by its visible title', () => {
		const { getByRole } = renderComponent({ props: { chips: [searchTheWeb] } });

		expect(getByRole('button', { name: 'Search the web' })).toBeInTheDocument();
	});

	it('asks to add the action that the user clicks', async () => {
		const { getAllByTestId, emitted } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		await userEvent.click(getAllByTestId('instance-ai-gateway-action-chip')[1]);

		expect(emitted().add).toEqual([[readWebPage]]);
	});

	it('asks about the Agent when the actions are for an Agent', () => {
		const { getByTestId } = renderComponent({
			props: { chips: [searchTheWeb], targetType: 'agent' },
		});

		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			'Want to give this agent more tools?',
		);
	});

	it('tells the user to send once every action is in the input', () => {
		const { getByTestId, queryAllByTestId } = renderComponent({ props: { chips: [] } });

		expect(queryAllByTestId('instance-ai-gateway-action-chip')).toHaveLength(0);
		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			'Send your message to add the tools you chose.',
		);
	});

	it('shows the action description on hover', async () => {
		const { getAllByTestId, findByText } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		await userEvent.hover(getAllByTestId('instance-ai-gateway-action-chip')[1]);

		expect(await findByText('Read one web page as clean markdown')).toBeInTheDocument();
	});

	// The offer goes away with the next message, so it needs no dismiss button.
	it('has no dismiss button', () => {
		const { queryByRole } = renderComponent({ props: { chips: [searchTheWeb] } });

		expect(queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
	});
});
