import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import ModelConnectionRows from '../ModelConnectionRows.vue';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const LONG_MODEL = 'eu.anthropic.claude-sonnet-5-5-20260101-v1:0-with-a-long-suffix';

const connections = [
	{
		id: 'foundry',
		name: 'EU Foundry',
		type: 'azureOpenAiApi',
		modelName: 'claude-opus-5-5',
		detail: 'eu.services.ai.azure.com',
	},
	{ id: 'bedrock', name: 'EU Bedrock', type: 'aws', modelName: null },
	{ id: 'vertex', name: 'Vertex', type: 'googleVertexAiApi', modelName: LONG_MODEL },
];

const renderRows = createComponentRenderer(ModelConnectionRows, {
	props: { connections, activeId: 'foundry', canManage: true },
});

async function openMenu(id: string) {
	await userEvent.click(screen.getByTestId(`n8n-agent-model-connection-menu-${id}`));
}

describe('ModelConnectionRows', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
	});

	it('shows each connection with its name, meta line and model, and marks the active one', () => {
		const { getByTestId, getAllByTestId } = renderRows();

		const active = getByTestId('n8n-agent-model-connection-foundry');
		expect(active).toHaveTextContent('EU Foundry');
		expect(active).toHaveTextContent('instanceAi.modelConnections.status.active');
		// The meta line comes from one string, so its separators can change with the language
		expect(active).toHaveTextContent('instanceAi.modelConnections.meta.providerSignInDetail');
		expect(active).toHaveTextContent('claude-opus-5-5');
		const other = getByTestId('n8n-agent-model-connection-bedrock');
		expect(other).toHaveTextContent('EU Bedrock');
		expect(other).toHaveTextContent('settings.n8nAgent.modelConnections.noModel');
		expect(getAllByTestId('n8n-agent-model-connection-active')).toHaveLength(1);
	});

	it('shortens a long model name', () => {
		const { getByTestId } = renderRows();

		expect(getByTestId('n8n-agent-model-connection-vertex')).toHaveTextContent(
			'eu.anthropic.claude-sonnet-5-5-20260101-...',
		);
	});

	it('offers "Set as active" for a connection that is not active, and no "Change model"', async () => {
		const { emitted } = renderRows();

		await openMenu('bedrock');
		expect(await screen.findByTestId('n8n-agent-model-connection-set-active')).toBeVisible();
		expect(screen.queryByTestId('n8n-agent-model-connection-change-model')).toBeNull();
		await userEvent.click(screen.getByTestId('n8n-agent-model-connection-set-active'));
		await openMenu('bedrock');
		await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-edit'));
		await openMenu('bedrock');
		await userEvent.click(await screen.findByTestId('n8n-agent-model-connection-delete'));

		expect(emitted()).toMatchObject({
			'set-active': [['bedrock']],
			edit: [['bedrock']],
			delete: [['bedrock']],
		});
	});

	it('offers "Change model" for the active connection, and cannot delete it', async () => {
		const { emitted } = renderRows();

		await openMenu('foundry');
		expect(await screen.findByTestId('n8n-agent-model-connection-delete')).toHaveAttribute(
			'data-disabled',
		);
		expect(screen.queryByTestId('n8n-agent-model-connection-set-active')).toBeNull();
		await userEvent.click(screen.getByTestId('n8n-agent-model-connection-change-model'));

		expect(emitted()['change-model']).toEqual([['foundry']]);
		// A click on the menu does not open the row
		expect(emitted().edit).toBeUndefined();
	});

	it('opens the connection for an edit on a click on its row', async () => {
		const { emitted, getByTestId } = renderRows();

		await userEvent.click(getByTestId('n8n-agent-model-connection-foundry'));
		await userEvent.click(getByTestId('n8n-agent-model-connection-bedrock'));

		expect(emitted().edit).toEqual([['foundry'], ['bedrock']]);
		expect(emitted()['set-active']).toBeUndefined();
		expect(emitted()['change-model']).toBeUndefined();
	});

	describe('for a user who cannot manage connections', () => {
		it('opens the model of the connection on a click on its row', async () => {
			const { emitted, getByTestId } = renderRows({ props: { canManage: false } });

			await userEvent.click(getByTestId('n8n-agent-model-connection-foundry'));
			await userEvent.click(getByTestId('n8n-agent-model-connection-bedrock'));

			expect(emitted()['change-model']).toEqual([['foundry']]);
			expect(emitted()['set-active']).toEqual([['bedrock']]);
			expect(emitted().edit).toBeUndefined();
		});

		it('shows only the menu items that set the model', async () => {
			renderRows({ props: { canManage: false } });

			await openMenu('bedrock');
			expect(await screen.findByTestId('n8n-agent-model-connection-set-active')).toBeVisible();
			expect(screen.queryByTestId('n8n-agent-model-connection-edit')).toBeNull();
			expect(screen.queryByTestId('n8n-agent-model-connection-delete')).toBeNull();
		});
	});
});
