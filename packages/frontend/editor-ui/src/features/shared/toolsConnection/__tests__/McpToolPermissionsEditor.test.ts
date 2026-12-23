import { fireEvent, within } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import McpToolPermissionsEditor from '@/features/shared/toolsConnection/McpToolPermissionsEditor.vue';

vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm: vi.fn() }) }));

const renderComponent = createComponentRenderer(McpToolPermissionsEditor);

async function selectedOptionsOfCreateRow(renderResult: ReturnType<typeof renderComponent>) {
	await fireEvent.click(renderResult.getByRole('button', { name: 'Write and delete tools' }));
	const createRow = renderResult.getByText('Create').closest('div')!.parentElement!;
	await fireEvent.click(within(createRow).getByRole('combobox'));
	const options = within(document.body).getAllByRole('option', { hidden: true });
	return options
		.filter((option) => option.getAttribute('aria-selected') === 'true')
		.map((option) => option.textContent?.trim());
}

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

	// The Create row shows the saved rule (Allow), not the category permission (Block).
	const withName = renderComponent({ props: { ...props, serverName: 'srv' } });
	expect(await selectedOptionsOfCreateRow(withName)).toEqual(['Allow']);
	withName.unmount();

	// Without the server name the prefixed key cannot be matched, so the category applies.
	const withoutName = renderComponent({ props });
	expect(await selectedOptionsOfCreateRow(withoutName)).toEqual(['Block']);
});
