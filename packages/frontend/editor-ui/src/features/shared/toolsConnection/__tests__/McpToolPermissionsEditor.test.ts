import { fireEvent, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import McpToolPermissionsEditor from '@/features/shared/toolsConnection/McpToolPermissionsEditor.vue';

vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm: vi.fn() }) }));

const renderComponent = createComponentRenderer(McpToolPermissionsEditor);

it('opens Agent MCP categories with individual tool permissions independently', async () => {
	const { getByRole } = renderComponent({
		props: {
			actor: 'agent',
			availableTools: [
				{ id: 'list', name: 'List', category: 'read' },
				{ id: 'write', name: 'Write', category: 'write' },
			],
			modelValue: {
				categories: { read: 'always_allow', write: 'require_approval' },
				tools: { list: 'blocked', write: 'blocked' },
			},
			serverTitle: 'Example',
			status: 'connected',
		},
	});

	const read = getByRole('button', { name: 'Read-only tools' });
	const write = getByRole('button', { name: 'Write and delete tools' });
	expect(read).toHaveAttribute('aria-expanded', 'true');
	expect(write).toHaveAttribute('aria-expanded', 'true');

	await fireEvent.click(read);
	expect(read).toHaveAttribute('aria-expanded', 'false');
	expect(write).toHaveAttribute('aria-expanded', 'true');
});

it('sets Block on a tool whose category is Allow', async () => {
	const { emitted, getByRole } = renderComponent({
		props: {
			availableTools: [{ id: 'list', name: 'List', category: 'read' }],
			modelValue: {
				categories: { read: 'always_allow', write: 'require_approval' },
			},
			serverTitle: 'Example',
			status: 'connected',
		},
	});

	await userEvent.click(getByRole('button', { name: 'Read-only tools' }));
	await userEvent.click(screen.getByTestId('select-trigger'));
	await userEvent.click(await screen.findByRole('option', { name: 'Block' }));

	expect(emitted()['update:modelValue']).toEqual([
		[
			{
				categories: { read: 'always_allow', write: 'require_approval' },
				tools: { list: 'blocked' },
			},
		],
	]);
});
