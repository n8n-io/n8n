import { describe, it, expect, beforeEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import InstanceAiGatewayActionsOffer from '../InstanceAiGatewayActionsOffer.vue';
import type { GatewayActionChip } from '../../gatewayActionsOffer';

const searchTheWeb: GatewayActionChip = {
	slug: 'n8n-connect-search-the-web',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
	title: 'Search the web',
};
const readWebPage: GatewayActionChip = {
	slug: 'n8n-connect-read-web-page',
	nodeTypeName: '@n8n/mcp-registry.n8nConnectReadWebPage',
	title: 'Read web page',
};

const renderComponent = createComponentRenderer(InstanceAiGatewayActionsOffer);

describe('InstanceAiGatewayActionsOffer', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('says that Gateway credits cover the tools, and shows one chip for each action', () => {
		const { getByTestId, getAllByTestId } = renderComponent({
			props: { chips: [searchTheWeb, readWebPage] },
		});

		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			'Gateway credits cover these tools',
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

	it('tells the user to send once every action is in the input', () => {
		const { getByTestId, queryAllByTestId } = renderComponent({ props: { chips: [] } });

		expect(queryAllByTestId('instance-ai-gateway-action-chip')).toHaveLength(0);
		expect(getByTestId('instance-ai-gateway-actions-offer')).toHaveTextContent(
			'Send your message to add the tools you chose.',
		);
	});

	it('can be dismissed', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { chips: [searchTheWeb] } });

		await userEvent.click(getByTestId('instance-ai-gateway-actions-dismiss'));

		expect(emitted().dismiss).toHaveLength(1);
	});
});
