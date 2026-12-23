<<<<<<< HEAD
import { fireEvent } from '@testing-library/vue';
=======
import { fireEvent, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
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
<<<<<<< HEAD
=======

it('shows a rule saved under the server-prefixed tool name on its tool row', async () => {
	const props = {
		actor: 'agent' as const,
		availableTools: [
			{ id: 'list', name: 'List', category: 'read' as const },
			{ id: 'create', name: 'Create', category: 'write' as const },
		],
		modelValue: {
			categories: { read: 'always_allow' as const, write: 'blocked' as const },
			tools: { srv_create: 'always_allow' as const },
		},
		serverTitle: 'Example',
		status: 'connected' as const,
	};

	const withName = renderComponent({ props: { ...props, serverName: 'srv' } });
	expect(withName.getByRole('button', { name: 'Write and delete tools' })).toHaveAttribute(
		'aria-expanded',
		'true',
	);
	// The Create row shows the saved rule (Allow), not the category permission (Block).
	const createRow = withName.getByText('Create').closest('div')!.parentElement!;
	await userEvent.click(within(createRow).getByRole('combobox'));
	const options = await screen.findAllByRole('option', { hidden: true });
	const selected = options.filter((option) => option.getAttribute('aria-selected') === 'true');
	expect(selected.map((option) => option.textContent?.trim())).toEqual(['Allow']);
	withName.unmount();

	const withoutName = renderComponent({ props });
	expect(withoutName.getByRole('button', { name: 'Write and delete tools' })).toHaveAttribute(
		'aria-expanded',
		'false',
	);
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
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
