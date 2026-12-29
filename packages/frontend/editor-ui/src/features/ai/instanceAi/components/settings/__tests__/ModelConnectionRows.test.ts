import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, within } from '@testing-library/vue';
import { setActivePinia } from 'pinia';
import { createComponentRenderer } from '@/__tests__/render';
import ModelConnectionRows from '@/features/ai/instanceAi/components/settings/ModelConnectionRows.vue';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const LONG_MODEL = 'eu.anthropic.claude-sonnet-5-5-20260101-v1:0-with-a-long-suffix';

const connections = [
	{ id: 'foundry', name: 'EU Foundry', type: 'azureOpenAiApi', modelName: 'claude-opus-5-5' },
	{ id: 'bedrock', name: 'EU Bedrock', type: 'aws', modelName: null },
	{ id: 'vertex', name: 'Vertex', type: 'googleVertexAiApi', modelName: LONG_MODEL },
	// The form cannot show this type
	{ id: 'groq', name: 'Groq', type: 'groqApi', modelName: 'llama-4' },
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

	it('has a long model name in full in the text and in its title', () => {
		const { getByTestId } = renderRows();

		const model = within(getByTestId('n8n-agent-model-connection-vertex')).getByTestId(
			'n8n-agent-model-connection-model',
		);
		expect(model).toHaveTextContent(LONG_MODEL);
		expect(model).toHaveAttribute('title', LONG_MODEL);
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

		expect(emitted().action).toEqual([
			['set-active', 'bedrock'],
			['edit', 'bedrock'],
			['delete', 'bedrock'],
		]);
	});

	it('offers "Change model" for the active connection, and cannot delete it', async () => {
		const { emitted } = renderRows();

		await openMenu('foundry');
		expect(await screen.findByTestId('n8n-agent-model-connection-delete')).toHaveAttribute(
			'data-disabled',
		);
		expect(screen.queryByTestId('n8n-agent-model-connection-set-active')).toBeNull();
		await userEvent.click(screen.getByTestId('n8n-agent-model-connection-change-model'));

		// A click on the menu does not open the row
		expect(emitted().action).toEqual([['change-model', 'foundry']]);
	});

	it('opens the connection for an edit on a click on its row', async () => {
		const { emitted, getByTestId } = renderRows();

		await userEvent.click(getByTestId('n8n-agent-model-connection-foundry'));
		await userEvent.click(getByTestId('n8n-agent-model-connection-bedrock'));

		expect(emitted().action).toEqual([
			['edit', 'foundry'],
			['edit', 'bedrock'],
		]);
	});

	it('offers no edit for a connection of a type that the form cannot show', async () => {
		const { emitted, getByTestId } = renderRows();

		await userEvent.click(getByTestId('n8n-agent-model-connection-groq'));

		expect(emitted().action).toEqual([['set-active', 'groq']]);
		await openMenu('groq');
		expect(await screen.findByTestId('n8n-agent-model-connection-delete')).toBeVisible();
		expect(screen.queryByTestId('n8n-agent-model-connection-edit')).toBeNull();
	});

	it('offers only the model of a connection to a user who cannot manage connections', async () => {
		const { emitted, getByTestId } = renderRows({ props: { canManage: false } });

		await userEvent.click(getByTestId('n8n-agent-model-connection-foundry'));
		await userEvent.click(getByTestId('n8n-agent-model-connection-bedrock'));

		expect(emitted().action).toEqual([
			['change-model', 'foundry'],
			['set-active', 'bedrock'],
		]);
		await openMenu('bedrock');
		expect(await screen.findByTestId('n8n-agent-model-connection-set-active')).toBeVisible();
		expect(screen.queryByTestId('n8n-agent-model-connection-edit')).toBeNull();
		expect(screen.queryByTestId('n8n-agent-model-connection-delete')).toBeNull();
	});
});
