import { fireEvent, screen } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import McpToolPermissionsEditor from '@/features/shared/toolsConnection/McpToolPermissionsEditor.vue';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm }) }));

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

it('marks the tools that the server added, and opens their group', () => {
	const { getByRole, getAllByTestId } = renderComponent({
		props: {
			actor: 'agent',
			availableTools: [
				{ id: 'list', name: 'List', category: 'read' },
				{ id: 'archive', name: 'Archive', category: 'write' },
			],
			modelValue: { categories: { read: 'always_allow', write: 'blocked' } },
			serverTitle: 'Example',
			status: 'connected',
			newToolIds: ['archive'],
		},
	});

	expect(getByRole('button', { name: 'Write and delete tools' })).toHaveAttribute(
		'aria-expanded',
		'true',
	);
	expect(getByRole('button', { name: 'Read-only tools' })).toHaveAttribute(
		'aria-expanded',
		'false',
	);
	expect(getAllByTestId('tools-connection-new-tool')).toHaveLength(1);
});

describe('allowing all write tools', () => {
	function renderBlocked(write: 'blocked' | 'require_approval') {
		return renderComponent({
			props: {
				actor: 'agent',
				availableTools: [
					{ id: 'create', name: 'Create', category: 'write' },
					{ id: 'delete', name: 'Delete', category: 'write' },
				],
				modelValue: { categories: { read: 'always_allow', write } },
				serverTitle: 'Notion',
				status: 'connected',
			},
		});
	}

	it('offers to keep blocked tools blocked, and keeps them when the user agrees', async () => {
		confirm.mockResolvedValue(MODAL_CONFIRM);
		const { getByRole, emitted } = renderBlocked('blocked');

		await fireEvent.click(getByRole('button', { name: 'Block' }));
		await fireEvent.click(screen.getByRole('menuitem', { name: 'Allow' }));

		expect(confirm).toHaveBeenCalledWith(
			'All 2 tools in this group can then change or delete Notion content.',
			expect.objectContaining({
				confirmButtonText: 'Keep blocked',
				cancelButtonText: 'Allow anyway',
			}),
		);
		expect(emitted('update:modelValue')).toBeUndefined();
	});

	it('offers to keep asking first when the tools asked first, and allows them on Allow anyway', async () => {
		confirm.mockResolvedValue(MODAL_CANCEL);
		const { getByRole, emitted } = renderBlocked('require_approval');

		await fireEvent.click(getByRole('button', { name: 'Ask first' }));
		await fireEvent.click(screen.getByRole('menuitem', { name: 'Allow' }));

		expect(confirm).toHaveBeenCalledWith(
			expect.any(String),
			expect.objectContaining({ confirmButtonText: 'Keep Ask first' }),
		);
		expect(emitted('update:modelValue')).toEqual([
			[{ categories: { read: 'always_allow', write: 'always_allow' } }],
		]);
	});
});
