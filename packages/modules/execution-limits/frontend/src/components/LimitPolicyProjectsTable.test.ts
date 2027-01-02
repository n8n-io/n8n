import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/vue';
import { h } from 'vue';

import LimitPolicyProjectsTable from './LimitPolicyProjectsTable.vue';

const renderComponent = createComponentRenderer(LimitPolicyProjectsTable);

const finance = {
	id: 'finance-id',
	name: 'Finance',
	icon: { type: 'icon', value: 'folder', color: 'danger' },
};
const sales = { id: 'sales-id', name: 'Sales Automation' };
const columns = [
	{ key: 'executions', label: 'Executions / hard limit', align: 'end' },
	{ key: 'assignedAt', label: 'Assigned' },
] satisfies Array<{ key: string; label: string; align?: 'start' | 'end' }>;

const cellSlot = ({
	row,
	column,
}: {
	row: { id: string; name: string };
	column: { key: string; label: string; align?: string };
}) => h('span', `${row.name}:${row.id}:${column.key}:${column.label}:${column.align ?? ''}`);

function render(props: Record<string, unknown> = {}, slots: Record<string, unknown> = {}) {
	return renderComponent({
		props: { rows: [finance, sales], columns, ...props },
		slots: { cell: cellSlot, ...slots },
	});
}

describe('LimitPolicyProjectsTable', () => {
	it('shows a row for each project with the caller columns and the first column icon', () => {
		const { container, getByText } = render();

		expect(getByText('Finance')).toBeInTheDocument();
		expect(getByText('Sales Automation')).toBeInTheDocument();
		expect(getByText('Project')).toBeInTheDocument();
		expect(getByText('Executions / hard limit')).toBeInTheDocument();
		expect(getByText('Assigned')).toBeInTheDocument();
		expect(
			getByText('Finance:finance-id:executions:Executions / hard limit:end'),
		).toBeInTheDocument();
		expect(
			getByText('Sales Automation:sales-id:executions:Executions / hard limit:end'),
		).toBeInTheDocument();
		expect(getByText('Finance:finance-id:assignedAt:Assigned:')).toBeInTheDocument();
		expect(getByText('Sales Automation:sales-id:assignedAt:Assigned:')).toBeInTheDocument();

		expect(container.querySelectorAll('[data-icon="folder"]')).toHaveLength(1);
		expect(container.querySelector('[data-icon="folder"]')).toHaveStyle({
			color: 'var(--color--danger)',
		});
		const salesRow = [...container.querySelectorAll('tr')].find((row) =>
			row.textContent?.includes('Sales Automation'),
		);
		expect(salesRow?.querySelector('[data-icon]')).toBeNull();
	});

	it('emits update:search on type and on clear', async () => {
		const { container, getByPlaceholderText, emitted, rerender } = render();

		await userEvent.type(getByPlaceholderText('Search projects'), 'Fin');

		const searchEmits = () => emitted()['update:search'] as Array<[string]> | undefined;
		expect(searchEmits()?.at(-1)).toEqual(['Fin']);

		await rerender({ search: 'Fin' });

		const input = getByPlaceholderText('Search projects');
		const searchBox = input.closest('div')?.parentElement ?? container;
		const clearButton = searchBox.querySelector('button') ?? container.querySelector('button');
		expect(clearButton).not.toBeNull();
		await fireEvent.click(clearButton!);

		expect(searchEmits()?.at(-1)).toEqual(['']);
	});

	it('emits update:selected on a row checkbox click, on and off', async () => {
		const { getByRole, emitted, rerender } = render();

		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance' }));

		expect(emitted()['update:selected']).toEqual([[['finance-id']]]);

		await rerender({ selected: ['finance-id'] });
		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance' }));

		expect(emitted()['update:selected']?.at(-1)).toEqual([[]]);
	});

	it('emits update:selected on the header checkbox, all rows and none', async () => {
		const { getByRole, emitted, rerender } = render();

		await fireEvent.click(getByRole('checkbox', { name: 'Select all rows' }));

		expect(emitted()['update:selected']?.at(-1)).toEqual([['finance-id', 'sales-id']]);

		await rerender({ selected: ['finance-id', 'sales-id'] });
		await fireEvent.click(getByRole('checkbox', { name: 'Select all rows' }));

		expect(emitted()['update:selected']?.at(-1)).toEqual([[]]);
	});

	it('keeps a hidden selected ID when the header checkbox adds the shown rows', async () => {
		const { getByRole, emitted } = render({
			rows: [finance],
			selected: ['sales-id'],
		});

		await fireEvent.click(getByRole('checkbox', { name: 'Select all rows' }));

		expect(emitted()['update:selected']?.at(-1)).toEqual([['sales-id', 'finance-id']]);
	});

	it('removes only the shown rows when the header checkbox clears a mixed selection', async () => {
		const { getByRole, emitted } = render({
			rows: [finance],
			selected: ['finance-id', 'sales-id'],
		});

		await fireEvent.click(getByRole('checkbox', { name: 'Select all rows' }));

		expect(emitted()['update:selected']?.at(-1)).toEqual([['sales-id']]);
	});

	it('shows the selection bar only with a selection and clears it on Clear selection', async () => {
		const { getByRole, getByTestId, queryByTestId, emitted, rerender } = render();

		expect(queryByTestId('selected-items-info')).not.toBeInTheDocument();

		await rerender({ selected: ['finance-id'] });
		expect(getByTestId('selected-items-info')).toHaveTextContent('1 row selected');

		await rerender({ selected: ['finance-id', 'sales-id'] });
		expect(getByTestId('selected-items-info')).toHaveTextContent('2 rows selected');

		await fireEvent.click(getByRole('button', { name: 'Clear selection' }));
		expect(emitted()['update:selected']?.at(-1)).toEqual([[]]);
	});

	it('shows Load more when hasMore and emits load-more on click', async () => {
		const { getByRole, emitted } = render({ hasMore: true });
		await fireEvent.click(getByRole('button', { name: 'Load more' }));
		expect(emitted()['load-more']).toHaveLength(1);
	});

	it('shows no Load more when hasMore is false', () => {
		const { queryByRole } = render({ hasMore: false });
		expect(queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
	});

	it('disables Load more while loading so clicks do not emit load-more', async () => {
		const { getByRole, emitted } = render({ hasMore: true, loading: true });
		const button = getByRole('button', { name: 'Load more' });
		expect(button).toBeDisabled();
		await userEvent.click(button);
		expect(emitted()['load-more']).toBeUndefined();
	});

	it('shows the empty slot inside a padded wrapper when there are no rows and not loading', () => {
		const { getByText } = render(
			{ rows: [] },
			{ empty: '<span>No project matches. Change the search.</span>' },
		);

		const emptyText = getByText('No project matches. Change the search.');
		expect(emptyText).toBeInTheDocument();
		expect(emptyText.parentElement?.className).toContain('empty');
	});

	it('shows the loading state and not the empty slot while loading', () => {
		const { container, queryByText } = render(
			{ rows: [], loading: true },
			{ empty: '<span>No project matches. Change the search.</span>' },
		);

		expect(container.querySelector('.el-skeleton')).not.toBeNull();
		expect(queryByText('No project matches. Change the search.')).not.toBeInTheDocument();
	});

	it('passes the selected IDs to the bulk-actions slot and styles the selection bar', () => {
		const bulkActions = ({ selectedIds }: { selectedIds: string[] }) =>
			h('button', `Bulk ${selectedIds.join(',')}`);

		const { getByRole, getByTestId } = render(
			{ selected: ['finance-id', 'sales-id'] },
			{ 'bulk-actions': bulkActions },
		);

		expect(getByRole('button', { name: 'Bulk finance-id,sales-id' })).toBeInTheDocument();
		expect(getByTestId('selected-items-info').className).toContain('selection-bar');
	});

	it('shows no Delete button with a selection and no bulk-actions slot', () => {
		const { getByRole, queryByRole, queryByTestId } = render({
			selected: ['finance-id'],
		});

		expect(queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
		expect(queryByTestId('delete-selected-button')).not.toBeInTheDocument();
		expect(getByRole('button', { name: 'Clear selection' })).toBeInTheDocument();
	});

	it('renders no bulk action with no selection', () => {
		const bulkActions = ({ selectedIds }: { selectedIds: string[] }) =>
			h('button', `Bulk ${selectedIds.join(',')}`);
		const { queryByText } = render({}, { 'bulk-actions': bulkActions });
		expect(queryByText(/Bulk/)).not.toBeInTheDocument();
	});

	it('uses the text colour for an icon with no colour', () => {
		const { container } = renderComponent({
			props: {
				rows: [{ id: 'plain-id', name: 'Plain Bank', icon: { type: 'icon', value: 'folder' } }],
				columns,
			},
			slots: { cell: cellSlot },
			global: {
				stubs: {
					// The real icon renders via `<Component :is>`, so jsdom drops its inline colour; capture the prop instead.
					N8nIcon: {
						props: ['icon', 'color', 'size'] as const,
						template: '<span :data-icon="icon" :data-color="color" />',
					},
				},
			},
		});

		// 'text-base' resolves to var(--color--text) in N8nIcon (iconColor.ts).
		expect(container.querySelector('[data-icon="folder"]')).toHaveAttribute(
			'data-color',
			'text-base',
		);
	});

	it('shows an emoji icon beside the name and no icon glyph for it', async () => {
		const { container, getByText, queryByText, rerender } = render();

		await rerender({
			rows: [{ id: 'marketing-id', name: 'Marketing Ops', icon: { type: 'emoji', value: '📣' } }],
		});

		expect(getByText('Marketing Ops')).toBeInTheDocument();
		const emoji = getByText('📣');
		expect(emoji).toBeInTheDocument();
		expect(emoji.className).toContain('emoji');
		expect(container.querySelector('[data-icon]')).toBeNull();

		await rerender({ rows: [{ id: 'marketing-id', name: 'Marketing Ops' }] });
		expect(container.querySelector('[data-icon]')).toBeNull();
		expect(queryByText('📣')).not.toBeInTheDocument();
	});

	it('reserves the icon slot on rows without an icon only when another row has one', async () => {
		const { container, rerender } = render();
		const salesRow = [...container.querySelectorAll('tr')].find((row) =>
			row.textContent?.includes('Sales Automation'),
		);
		expect(salesRow?.querySelector('[aria-hidden="true"]')).not.toBeNull();

		await rerender({ rows: [sales] });
		const plainRow = [...container.querySelectorAll('tr')].find((row) =>
			row.textContent?.includes('Sales Automation'),
		);
		expect(plainRow?.querySelector('[aria-hidden="true"]')).toBeNull();
	});
});
