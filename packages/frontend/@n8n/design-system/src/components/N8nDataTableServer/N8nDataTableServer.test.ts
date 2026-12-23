import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/vue';
import { mount } from '@vue/test-utils';
import { preprocessCSS, resolveConfig } from 'vite';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

import { PAGINATION_ALL_ITEMS_PER_PAGE } from '../N8nPagination';
import N8nDataTableServer, { type TableHeader } from './N8nDataTableServer.vue';
import { createComponentRenderer } from '../../__tests__/render';

const renderComponent = createComponentRenderer(N8nDataTableServer<Item>);

const getRenderedOptions = async () => {
	const dropdown = await waitFor(() => screen.getByRole('listbox'));
	expect(dropdown).toBeInTheDocument();
	return dropdown.querySelectorAll('[data-test-id="select-item"]');
};

const itemFactory = () => ({
	id: crypto.randomUUID() as string,
	firstName: crypto.randomUUID() as string,
	lastName: crypto.randomUUID() as string,
});
type Item = ReturnType<typeof itemFactory>;

// Keep the rendered server page small. itemsLength sets the total for pagination.
const items: Item[] = Array.from({ length: 3 }, itemFactory);
const headers: Array<TableHeader<Item>> = [
	{
		title: 'Id',
		key: 'id',
	},
	{
		title: 'First name',
		key: 'firstName',
	},
	{
		title: 'Last name',
		value: 'lastName',
	},
	{
		title: 'Full name',
		key: 'fullName',
		value(item: Item) {
			return `${item.firstName}|${item.lastName}`;
		},
	},
	{
		title: 'Empty Column',
	},
];

describe('N8nDataTableServer', () => {
	it('should render a table', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items, headers, itemsLength: items.length },
		});

		expect(container.querySelectorAll('thead tr').length).toEqual(1);
		expect(container.querySelectorAll('tbody tr').length).toEqual(items.length);
		expect(container.querySelectorAll('tbody tr td').length).toEqual(headers.length * items.length);
	});

	it('should render dynamic slots', () => {
		const slotName = 'item.id' as `item.${string}`;
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items, headers, itemsLength: items.length },
			slots: {
				[slotName]: ({ item }: { item: Item }) => {
					return `🍌 ${item.id}`;
				},
			},
		});

		const rows = container.querySelectorAll('tbody tr');

		rows.forEach((tr, index) => {
			expect(tr.querySelector('td')?.textContent).toBe(`🍌 ${items[index].id}`);
		});
	});

	it('renders the header slot of a column in place of its title', () => {
		const slotName = 'header.id' as `header.${string}`;
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items, headers, itemsLength: items.length },
			slots: { [slotName]: () => '🍌 header' },
		});

		const titles = Array.from(container.querySelectorAll('thead th'), (th) =>
			th.textContent?.trim(),
		);
		expect(titles[0]).toBe('🍌 header');
		expect(titles.slice(1)).toEqual(headers.slice(1).map((header) => header.title));
	});

	it('uses the server page count when a source exceeds the page size', async () => {
		const { getByTestId, getByRole } = render(N8nDataTableServer<Item>, {
			props: {
				items: [],
				headers,
				itemsLength: 100,
				itemsPerPage: 10,
				pageCount: 2,
			},
		});
		expect(getByTestId('pagination')).toBeInTheDocument();
		expect(getByRole('button', { name: 'Page 2' })).toBeInTheDocument();
		expect(() => getByRole('button', { name: 'Page 10' })).toThrow();
	});

	it('shows one page in All mode with a server page count', () => {
		const { getByRole, getByTestId } = renderComponent({
			props: {
				items,
				headers,
				itemsLength: 100,
				itemsPerPage: PAGINATION_ALL_ITEMS_PER_PAGE,
				pageCount: 1,
				showAll: true,
			},
		});

		expect(getByRole('button', { name: 'Page 1' })).toBeInTheDocument();
		expect(getByTestId('pagination-prev')).toBeDisabled();
		expect(getByTestId('pagination-next')).toBeDisabled();
	});

	it('shows a group row before the first row of each group, with one cell per column', () => {
		const grouped: Item[] = [
			{ id: '1', firstName: 'a', lastName: 'x' },
			{ id: '2', firstName: 'b', lastName: 'x' },
			{ id: '3', firstName: 'c', lastName: '' },
			{ id: '4', firstName: 'd', lastName: 'y' },
		];
		const { container } = render(N8nDataTableServer<Item>, {
			props: {
				items: grouped,
				headers,
				itemsLength: grouped.length,
				// A row without a group gets no group row.
				groupBy: (row: Record<string, string>) => row.lastName || undefined,
				extraGroups: [{ group: 'z', index: 4 }],
			},
			slots: {
				'group.id': ({ group }: { group: string }) => `Group ${group}`,
				'group.firstName': ({ item }: { item?: Item }) => item?.firstName ?? 'empty',
			},
		});

		const rows = [...container.querySelectorAll('tbody tr')];
		const groupRows = rows.filter((row) => row.classList.contains('group-row'));
		expect(rows.map((row) => row.classList.contains('group-row'))).toEqual([
			true,
			false,
			false,
			false,
			true,
			false,
			true,
		]);
		expect(groupRows.map((row) => row.querySelectorAll('td').length)).toEqual([
			headers.length,
			headers.length,
			headers.length,
		]);
		expect(groupRows.map((row) => row.querySelector('td')?.textContent)).toEqual([
			'Group x',
			'Group y',
			'Group z',
		]);
		expect(groupRows.map((row) => row.querySelectorAll('td')[1].textContent)).toEqual([
			'a',
			'd',
			'empty',
		]);
	});

	it('keeps the group row of a folded group and leaves out its rows', () => {
		const grouped: Item[] = [
			{ id: '1', firstName: 'a', lastName: 'x' },
			{ id: '2', firstName: 'b', lastName: 'y' },
		];
		const { container } = render(N8nDataTableServer<Item>, {
			props: {
				items: grouped,
				headers,
				itemsLength: grouped.length,
				groupBy: (row: Record<string, string>) => row.lastName,
				collapsedGroups: ['y'],
			},
			slots: { 'group.id': ({ group }: { group: string }) => `Group ${group}` },
		});

		const rows = [...container.querySelectorAll('tbody tr')];
		expect(rows.map((row) => row.textContent?.startsWith('Group'))).toEqual([true, false, true]);
		// The folded group row is the last row, so it gets the last-row style.
		expect(rows[rows.length - 1]).toHaveClass('group-row');
	});

	it('emits click:group with the group of the clicked group row, and applies its props', async () => {
		const grouped: Item[] = [{ id: '1', firstName: 'a', lastName: 'x' }];
		const { container, emitted } = render(N8nDataTableServer<Item>, {
			props: {
				items: grouped,
				headers,
				itemsLength: grouped.length,
				groupBy: (row: Record<string, string>) => row.lastName,
				extraGroups: [{ group: 'z', index: 1 }],
				groupRowProps: (group: string) => ({ class: group === 'x' ? 'clickable' : undefined }),
			},
		});

		const groupRows = container.querySelectorAll('tr.group-row');
		expect(groupRows[0]).toHaveClass('clickable');
		expect(groupRows[1]).not.toHaveClass('clickable');
		await userEvent.click(groupRows[0]);
		await userEvent.click(groupRows[1]);

		expect(
			emitted<[MouseEvent, { group: string }]>('click:group')?.map(([, payload]) => payload),
		).toEqual([{ group: 'x' }, { group: 'z' }]);
	});

	it('shows an extra group before the row at its index, and after the last row past it', () => {
		const grouped: Item[] = [
			{ id: '1', firstName: 'a', lastName: '' },
			{ id: '2', firstName: 'b', lastName: 'y' },
		];
		const { container } = render(N8nDataTableServer<Item>, {
			props: {
				items: grouped,
				headers,
				itemsLength: grouped.length,
				groupBy: (row: Record<string, string>) => row.lastName || undefined,
				// A folded group between the two rows, and an empty group at the end.
				extraGroups: [
					{ group: 'folded', index: 1 },
					{ group: 'empty', index: 9 },
				],
			},
			slots: { 'group.id': ({ group }: { group: string }) => `Group ${group}` },
		});

		expect(
			[...container.querySelectorAll('tbody tr')].map(
				(row) => row.querySelector('td')?.textContent,
			),
		).toEqual(['1', 'Group folded', 'Group y', '2', 'Group empty']);
	});

	it('shows the extra groups when the page has no rows', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: {
				items: [],
				headers,
				itemsLength: 1,
				groupBy: (row: Record<string, string>) => row.lastName,
				extraGroups: [{ group: 'folded', index: 0 }],
			},
		});

		expect(container.querySelectorAll('tbody tr.group-row')).toHaveLength(1);
	});

	it('should synchronize the state', async () => {
		const { container, rerender } = render(N8nDataTableServer<Item>, {
			props: { items, headers, itemsLength: items.length },
		});

		expect(container.querySelector('tbody tr td')?.textContent).toBe(items[0].id);

		await rerender({
			items: [{ id: '1', firstName: '1', lastName: '1' }],
			headers,
			itemsLength: 1,
		});
		expect(container.querySelector('tbody tr td')?.textContent).toBe('1');
	});

	it('should emit options for sorting', async () => {
		const { getByRole, emitted } = renderComponent({
			props: { items, headers, itemsLength: 100 },
		});

		await userEvent.click(getByRole('button', { name: 'Id' }));
		await userEvent.click(getByRole('button', { name: 'Id' }));

		expect(emitted('update:options').length).toBe(2);
		expect(emitted('update:options')[0]).toStrictEqual([
			expect.objectContaining({ sortBy: [{ id: 'id', desc: false }] }),
		]);
		expect(emitted('update:options')[1]).toStrictEqual([
			expect.objectContaining({ sortBy: [{ id: 'id', desc: true }] }),
		]);
	});

	it('should emit options when the page changes', async () => {
		const { emitted, getByTestId } = renderComponent({
			props: { items, headers, itemsLength: 100 },
		});

		await userEvent.click(within(getByTestId('pagination')).getByText('2'));

		expect(emitted('update:options')).toStrictEqual([
			[expect.objectContaining({ page: 1, itemsPerPage: 10 })],
		]);
	});

	it('should emit options when the page size changes', async () => {
		const { emitted, findAllByRole } = renderComponent({
			props: { items, headers, itemsLength: 100 },
		});

		const selectInput = await findAllByRole('combobox');
		await userEvent.click(selectInput[0]);

		const options = await getRenderedOptions();
		expect(options.length).toBe(4);

		const option50 = Array.from(options).find((option) => option.textContent === '50/page');
		await userEvent.click(option50!);

		await waitFor(() => {
			expect(emitted('update:options')).toStrictEqual([
				[expect.objectContaining({ page: 0, itemsPerPage: 50 })],
			]);
		});
	});

	it('should emit options for sorting with initial sort', async () => {
		const { getByRole, emitted } = renderComponent({
			props: { items, headers, itemsLength: 100, sortBy: [{ id: 'id', desc: true }] },
		});

		await userEvent.click(getByRole('button', { name: 'Id' }));
		await userEvent.click(getByRole('button', { name: 'Id' }));

		expect(emitted('update:options').length).toBe(2);
		expect(emitted('update:options')[0]).toStrictEqual([expect.objectContaining({ sortBy: [] })]);
		expect(emitted('update:options')[1]).toStrictEqual([
			expect.objectContaining({ sortBy: [{ id: 'id', desc: false }] }),
		]);
	});

	describe('sort headers', () => {
		it('should reach each sortable header with the Tab key, in column order', async () => {
			const { getByRole } = renderComponent({ props: { items, headers, itemsLength: 3 } });

			for (const name of ['Id', 'First name', 'Last name', 'Full name']) {
				await userEvent.tab();
				expect(getByRole('button', { name })).toHaveFocus();
			}

			await userEvent.tab();
			expect(getByRole('columnheader', { name: 'Empty Column' })).not.toContainElement(
				document.activeElement as HTMLElement,
			);
		});

		it('should sort with Enter and reverse the order with Space', async () => {
			const { getByRole, emitted } = renderComponent({
				props: { items, headers, itemsLength: 100 },
			});

			getByRole('button', { name: 'Id' }).focus();
			await userEvent.keyboard('{Enter}');
			await userEvent.keyboard(' ');

			expect(emitted('update:options')).toStrictEqual([
				[expect.objectContaining({ sortBy: [{ id: 'id', desc: false }] })],
				[expect.objectContaining({ sortBy: [{ id: 'id', desc: true }] })],
			]);
		});

		it('should set aria-sort on the sorted header only', async () => {
			const { getByRole, getAllByRole } = renderComponent({
				props: { items, headers, itemsLength: 100 },
			});
			const idHeader = getByRole('columnheader', { name: 'Id' });

			expect(getAllByRole('columnheader').filter((th) => th.hasAttribute('aria-sort'))).toEqual([]);

			await userEvent.click(getByRole('button', { name: 'Id' }));
			expect(idHeader).toHaveAttribute('aria-sort', 'ascending');
			expect(getAllByRole('columnheader').filter((th) => th.hasAttribute('aria-sort'))).toEqual([
				idHeader,
			]);

			await userEvent.click(getByRole('button', { name: 'Id' }));
			expect(idHeader).toHaveAttribute('aria-sort', 'descending');
		});

		it('should not sort a column that disables sorting or has no value', async () => {
			const { getByRole, emitted } = renderComponent({
				props: {
					items,
					headers: [{ title: 'Id', key: 'id', disableSort: true }, { title: 'Empty Column' }],
					itemsLength: 3,
				},
			});

			for (const name of ['Id', 'Empty Column']) {
				const header = getByRole('columnheader', { name });
				expect(within(header).queryByRole('button')).not.toBeInTheDocument();
				await userEvent.click(header);
				expect(header).not.toHaveAttribute('aria-sort');
			}
			expect(emitted('update:options')).toBeUndefined();
		});

		it('should add a column to the sort with Shift when multiSort is on', async () => {
			const { getByRole, emitted } = renderComponent({
				props: { items, headers, itemsLength: 100, multiSort: true },
			});

			// The default userEvent API forgets a held key between calls, so one session holds Shift.
			const user = userEvent.setup();
			await user.click(getByRole('button', { name: 'Id' }));
			await user.keyboard('{Shift>}');
			await user.click(getByRole('button', { name: 'First name' }));
			await user.keyboard('{/Shift}');

			expect(emitted('update:options').at(-1)).toStrictEqual([
				expect.objectContaining({
					sortBy: [
						{ id: 'id', desc: false },
						{ id: 'firstName', desc: false },
					],
				}),
			]);
		});

		it('should not sort when a resize drag ends on the header title', async () => {
			const { getByRole, emitted } = renderComponent({
				props: { items, headers, itemsLength: 100 },
			});
			const resizer = getByRole('columnheader', { name: 'Id' }).querySelector('.resizer')!;

			await userEvent.pointer([
				{ keys: '[MouseLeft>]', target: resizer },
				{ target: getByRole('button', { name: 'Id' }) },
				{ keys: '[/MouseLeft]' },
			]);
			expect(emitted('update:options')).toBeUndefined();

			// A plain click on the same title still sorts, so the drag is what did not.
			await userEvent.click(getByRole('button', { name: 'Id' }));
			expect(emitted('update:options')).toHaveLength(1);
		});

		it('should keep the sort indicator inline even when an unscoped .sort-indicator rule sets display: flex', async () => {
			const currentDir = dirname(fileURLToPath(import.meta.url));
			const sfcPath = resolve(currentDir, 'N8nDataTableServer.vue');
			const source = readFileSync(sfcPath, 'utf8');
			const { descriptor } = parse(source, { filename: sfcPath });
			const viteConfig = await resolveConfig(
				{
					configFile: false,
					root: resolve(currentDir, '../../..'),
					logLevel: 'silent',
				},
				'serve',
			);
			const rawScopeId: unknown =
				typeof N8nDataTableServer === 'object' && N8nDataTableServer !== null
					? Object.getOwnPropertyDescriptor(N8nDataTableServer, '__scopeId')?.value
					: undefined;
			const scopeId = typeof rawScopeId === 'string' ? rawScopeId : 'data-v-test';

			const chunks: string[] = [];
			for (const style of descriptor.styles) {
				const css =
					style.lang === 'scss' || style.lang === 'sass'
						? (await preprocessCSS(style.content, `${sfcPath}.${style.lang}`, viteConfig)).code
						: style.content;
				const compiled = await compileStyleAsync({
					source: css,
					filename: sfcPath,
					id: scopeId,
					scoped: Boolean(style.scoped),
					modules: Boolean(style.module),
				});
				if (compiled.errors.length > 0) {
					throw new Error(`Failed to compile styles for ${sfcPath}: ${compiled.errors.join('\n')}`);
				}
				chunks.push(compiled.code);
			}

			const leakingStyle = document.createElement('style');
			leakingStyle.textContent = '.sort-indicator { display: flex; flex-direction: column; }';
			const componentStyle = document.createElement('style');
			componentStyle.textContent = chunks.join('\n');
			document.head.append(leakingStyle, componentStyle);

			try {
				const { getByRole, container } = renderComponent({
					props: { items, headers, itemsLength: items.length },
				});

				await userEvent.click(getByRole('button', { name: 'Id' }));

				const sortIndicator = container.querySelector<HTMLElement>('.sort-indicator');
				expect(sortIndicator).not.toBeNull();
				expect(getComputedStyle(sortIndicator!).display).toBe('inline');
			} finally {
				leakingStyle.remove();
				componentStyle.remove();
			}
		});
	});

	describe('column resize', () => {
		// jsdom does not apply the :hover style, so the test checks the state class that the
		// header uses to hide the hover bars of the other columns during a drag.
		it('should mark the header as resizing only while a column resize is active', async () => {
			const { container, getByRole } = renderComponent({
				props: { items, headers, itemsLength: 3 },
			});
			const thead = container.querySelector('thead')!;
			const resizer = getByRole('columnheader', { name: 'Id' }).querySelector('.resizer')!;
			expect(thead).not.toHaveClass('is-resizing');

			await fireEvent.mouseDown(resizer, { clientX: 100 });
			// Release the drag on every path, so the document listeners of the resize do not
			// stay active for the next tests.
			try {
				await fireEvent.mouseMove(document, { clientX: 160 });
				await fireEvent.mouseEnter(getByRole('columnheader', { name: 'First name' }));

				expect([...container.querySelectorAll('.resizer.is-resizing')]).toEqual([resizer]);
				expect(thead).toHaveClass('is-resizing');
			} finally {
				await fireEvent.mouseUp(document, { clientX: 160 });
			}

			expect(container.querySelector('.resizer.is-resizing')).toBeNull();
			expect(thead).not.toHaveClass('is-resizing');
		});
	});

	it('should not show the pagination if there are no items', async () => {
		const { queryByTestId } = render(N8nDataTableServer<Item>, {
			props: { items: [], headers, itemsLength: 0 },
		});

		expect(queryByTestId('pagination')).not.toBeInTheDocument();
	});

	it('should not show the pagination if there are less items than the smallest page size value', async () => {
		const { queryByTestId } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 3), headers, itemsLength: 3 },
		});

		expect(queryByTestId('pagination')).not.toBeInTheDocument();
	});

	it('should sync external selection model changes into row checkboxes', async () => {
		const selectionItems = items.slice(0, 3);
		const { container, emitted, rerender } = render(N8nDataTableServer<Item>, {
			props: { items: selectionItems, headers, itemsLength: 3, showSelect: true, selection: [] },
		});

		const rowCheckboxes = container.querySelectorAll<HTMLElement>('tbody [role="checkbox"]');
		expect(rowCheckboxes.length).toBe(3);

		await userEvent.click(rowCheckboxes[0]);

		expect(emitted('update:selection').at(-1)).toEqual([[selectionItems[0].id]]);
		expect(rowCheckboxes[0]).toHaveAttribute('aria-checked', 'true');

		// Clearing the model from the outside must uncheck the rows
		await rerender({ selection: [] });

		await waitFor(() => {
			expect(rowCheckboxes[0]).toHaveAttribute('aria-checked', 'false');
		});
	});

	it('should render one skeleton row per page size while the first page loads', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items: [], headers, itemsLength: 100, loading: true, itemsPerPage: 25 },
		});

		expect(container.querySelectorAll('tbody tr').length).toBe(25);
	});

	it('should render a bounded skeleton while All is loading', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: {
				items: [],
				headers,
				itemsLength: 100,
				loading: true,
				itemsPerPage: PAGINATION_ALL_ITEMS_PER_PAGE,
				showAll: true,
			},
		});

		expect(container.querySelectorAll('tbody tr').length).toBe(10);
	});

	it('should return to the first page when the page size changes', async () => {
		const { emitted, findAllByRole } = renderComponent({
			props: { items, headers, itemsLength: 106, itemsPerPage: 50, page: 2 },
		});

		const selectInput = await findAllByRole('combobox');
		await userEvent.click(selectInput[0]);

		const options = await getRenderedOptions();
		expect(options.length).toBe(4);

		const option100 = Array.from(options).find((option) => option.textContent === '100/page');
		await userEvent.click(option100!);

		expect(emitted('update:options')).toEqual(
			expect.arrayContaining([
				expect.arrayContaining([expect.objectContaining({ page: 0, itemsPerPage: 100 })]),
			]),
		);
	});

	it('should pin the first column, and the selection column, when asked to', async () => {
		const { container, rerender } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 2), headers, itemsLength: 2, pinColumns: 1 },
		});

		const headerCells = container.querySelectorAll('thead tr th');
		expect(headerCells[0]).toHaveClass('is-pinned');
		expect(headerCells[0]).toHaveClass('is-pinned-edge');
		expect(headerCells[0]).toHaveStyle({ left: '0px' });
		expect(headerCells[1]).not.toHaveClass('is-pinned');

		const bodyCells = container.querySelectorAll('tbody tr:first-child td');
		expect(bodyCells[0]).toHaveClass('is-pinned');
		expect(bodyCells[0]).toHaveClass('is-pinned-edge');
		expect(bodyCells[1]).not.toHaveClass('is-pinned');

		await rerender({ showSelect: true });

		const cells = await waitFor(() => {
			const rowCells = container.querySelectorAll('tbody tr:first-child td');
			expect(rowCells[1]).toHaveStyle({ left: '40px' });
			return rowCells;
		});
		expect(cells[0]).toHaveClass('is-pinned');
		expect(cells[0]).not.toHaveClass('is-pinned-edge');
		expect(cells[1]).toHaveClass('is-pinned', 'is-pinned-edge');
		expect(cells[2]).not.toHaveClass('is-pinned');
	});

	it('pins trailing columns in headers, source groups, and data rows', async () => {
		const { container, rerender } = render(N8nDataTableServer<Item>, {
			props: {
				items: items.slice(0, 1),
				headers,
				itemsLength: 1,
				pinColumns: 1,
				pinEndColumns: 2,
				groupBy: () => 'source',
			},
		});

		for (const row of container.querySelectorAll('tr')) {
			const cells = row.querySelectorAll('th, td');
			expect(cells[0]).toHaveStyle({ left: '0px' });
			expect(cells[1]).not.toHaveClass('is-pinned');
			expect(cells[3]).toHaveClass('is-pinned-end-edge');
			expect(cells[3]).toHaveStyle({ right: '150px' });
			expect(cells[4]).toHaveStyle({ right: '0px' });
		}

		await rerender({ pinColumns: 4 });
		const cells = container.querySelectorAll('thead th');
		expect(cells[3]).toHaveStyle({ left: '450px' });
		expect(cells[4]).toHaveClass('is-pinned-end-edge');
		expect(cells[4]).toHaveStyle({ right: '0px' });
	});

	it('should pin the leading columns when given a count', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 2), headers, itemsLength: 2, pinColumns: 2 },
		});

		const headerCells = container.querySelectorAll('thead tr th');
		expect(headerCells[0]).toHaveClass('is-pinned');
		expect(headerCells[0]).not.toHaveClass('is-pinned-edge');
		expect(headerCells[1]).toHaveClass('is-pinned-edge');
		expect(headerCells[1]).toHaveStyle({ left: '150px' });
		expect(headerCells[2]).not.toHaveClass('is-pinned');

		const bodyCells = container.querySelectorAll('tbody tr:first-child td');
		expect(bodyCells[0]).toHaveClass('is-pinned');
		expect(bodyCells[1]).toHaveClass('is-pinned-edge');
		expect(bodyCells[2]).not.toHaveClass('is-pinned');
	});

	it('should scroll a cell into view when it gets focus from the keyboard only', async () => {
		const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
		scrollIntoView.mockClear();
		const { getByRole } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 1), headers, itemsLength: 1, pinColumns: 1 },
		});

		await userEvent.click(getByRole('button', { name: 'First name' }));
		expect(scrollIntoView).not.toHaveBeenCalled();

		await userEvent.tab();
		expect(getByRole('button', { name: 'Last name' })).toHaveFocus();
		expect(scrollIntoView).toHaveBeenCalledOnce();
		expect(scrollIntoView.mock.contexts[0]).toBe(getByRole('button', { name: 'Last name' }));
		expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
	});

	describe('keyboard focus near pinned cells', () => {
		// jsdom has no layout, so each test gives the scroll container and the cells their geometry.
		function mockScroll(element: HTMLElement, property: 'scrollLeft' | 'scrollTop', start: number) {
			const state = { value: start };
			Object.defineProperty(element, property, {
				get: () => state.value,
				set: (value: number) => (state.value = value),
			});
			return state;
		}
		function mockRect(element: Element, rect: Partial<DOMRect>) {
			vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
				top: 50,
				bottom: 80,
				left: 0,
				right: 0,
				...rect,
			} as DOMRect);
		}

		it('should move a focused cell out from under the pinned columns, but not move for a pinned cell', () => {
			const { container, getByRole } = render(N8nDataTableServer<Item>, {
				props: { items, headers, itemsLength: 3, pinColumns: 1, pinEndColumns: 2 },
			});
			const scroll = container.querySelector<HTMLElement>('.table-scroll')!;
			Object.defineProperty(scroll, 'clientWidth', { value: 800 });
			mockRect(scroll, { left: 0 });
			mockRect(container.querySelector('thead')!, { bottom: 36 });
			const scrollLeft = mockScroll(scroll, 'scrollLeft', 400);
			const headerCell = (name: string) => getByRole('columnheader', { name });

			// The pinned columns are 150px on the left and 300px on the right, so 150-500px is clear.
			mockRect(headerCell('Id'), { left: 0, right: 150 });
			getByRole('button', { name: 'Id' }).focus();
			expect(scrollLeft.value).toBe(400);

			mockRect(headerCell('First name'), { left: 100, right: 250 });
			getByRole('button', { name: 'First name' }).focus();
			expect(scrollLeft.value).toBe(350);

			mockRect(headerCell('Last name'), { left: 400, right: 600 });
			getByRole('button', { name: 'Last name' }).focus();
			expect(scrollLeft.value).toBe(450);
		});

		it('should move a focused row out from under the sticky header, but not move for a header', () => {
			const { container, getAllByRole, getByRole } = render(N8nDataTableServer<Item>, {
				props: { items, headers, itemsLength: 3, showSelect: true, selection: [] },
			});
			const scroll = container.querySelector<HTMLElement>('.table-scroll')!;
			const scrollTop = mockScroll(scroll, 'scrollTop', 100);
			mockRect(container.querySelector('thead')!, { bottom: 36 });
			const rowCheckbox = getAllByRole('checkbox')[1];
			mockRect(rowCheckbox.closest('td')!, { top: 10 });
			mockRect(getByRole('columnheader', { name: 'Id' }), { top: 0 });

			getByRole('button', { name: 'Id' }).focus();
			expect(scrollTop.value).toBe(100);

			rowCheckbox.focus();
			expect(scrollTop.value).toBe(74);
		});
	});

	it('should not pin any column by default', () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 2), headers, itemsLength: 2 },
		});

		expect(container.querySelector('.is-pinned')).toBeNull();
	});

	it('should show the pinned edge only after the table has scrolled sideways', async () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 2), headers, itemsLength: 2, pinColumns: 1 },
		});

		const wrapper = container.querySelector('.n8n-data-table-server-wrapper')!;
		const scroller = container.querySelector<HTMLElement>('.table-scroll')!;
		expect(wrapper).not.toHaveClass('is-scrolled-left');

		// jsdom has no layout, so stand in for a table that has been scrolled.
		let scrollLeft = 0;
		Object.defineProperty(scroller, 'scrollLeft', {
			get: () => scrollLeft,
			set: (value: number) => {
				scrollLeft = value;
			},
			configurable: true,
		});

		scroller.scrollLeft = 40;
		scroller.dispatchEvent(new Event('scroll'));
		await waitFor(() => {
			expect(wrapper).toHaveClass('is-scrolled-left');
		});

		scroller.scrollLeft = 0;
		scroller.dispatchEvent(new Event('scroll'));
		await waitFor(() => {
			expect(wrapper).not.toHaveClass('is-scrolled-left');
		});
	});

	it('should show the right-edge hint only while columns remain past that edge', async () => {
		const { container } = render(N8nDataTableServer<Item>, {
			props: { items: items.slice(0, 2), headers, itemsLength: 2 },
		});

		const wrapper = container.querySelector('.n8n-data-table-server-wrapper')!;
		const scroller = container.querySelector<HTMLElement>('.table-scroll')!;
		expect(wrapper).not.toHaveClass('can-scroll-right');

		// jsdom has no layout, so stand in for a table that is wider than its frame.
		let scrollLeft = 0;
		Object.defineProperty(scroller, 'scrollLeft', {
			get: () => scrollLeft,
			set: (value: number) => {
				scrollLeft = value;
			},
			configurable: true,
		});
		Object.defineProperty(scroller, 'scrollWidth', { get: () => 800, configurable: true });
		Object.defineProperty(scroller, 'clientWidth', { get: () => 400, configurable: true });

		scroller.dispatchEvent(new Event('scroll'));
		await waitFor(() => {
			expect(wrapper).toHaveClass('can-scroll-right');
		});

		scroller.scrollLeft = 400;
		scroller.dispatchEvent(new Event('scroll'));
		await waitFor(() => {
			expect(wrapper).not.toHaveClass('can-scroll-right');
		});
	});

	it('should emit all items per page when All is selected', async () => {
		const { emitted, findAllByRole } = renderComponent({
			props: { items, headers, itemsLength: 106, showAll: true },
		});

		const selectInput = await findAllByRole('combobox');
		await userEvent.click(selectInput[0]);

		const options = await getRenderedOptions();
		const allOption = Array.from(options).find((option) => option.textContent === 'All');
		await userEvent.click(allOption!);

		expect(emitted('update:options').at(-1)).toStrictEqual([
			expect.objectContaining({ itemsPerPage: PAGINATION_ALL_ITEMS_PER_PAGE }),
		]);
	});

	describe('selection across pages', () => {
		const pageIds = items.map((item) => item.id);
		const otherPageIds = Array.from({ length: 7 }, (_, index) => `other-${index + 1}`);

		// A page of 3 rows out of 10, with the select column. Each test gives the props it varies.
		const renderTable = (props: Record<string, unknown> = {}) =>
			render(N8nDataTableServer<Item>, {
				props: { items, headers, itemsLength: 10, showSelect: true, selection: [], ...props },
			});

		it('names each row checkbox with the row label', () => {
			renderTable({ rowLabel: (item: Item) => item.firstName });

			expect(
				screen.getByRole('checkbox', { name: 'Select all rows on this page' }),
			).toBeInTheDocument();
			for (const item of items) {
				expect(
					screen.getByRole('checkbox', { name: `Select ${item.firstName}` }),
				).toBeInTheDocument();
			}
		});

		it('names the header checkbox for all rows when the table has no other pages', async () => {
			const { rerender } = renderTable({ itemsLength: 3 });

			expect(screen.getByRole('checkbox', { name: 'Select all rows' })).toBeInTheDocument();

			await rerender({ itemsLength: 10 });
			expect(
				screen.getByRole('checkbox', { name: 'Select all rows on this page' }),
			).toBeInTheDocument();
		});

		it('names each row checkbox with a generic label when the screen gives no row label', () => {
			renderTable();

			expect(screen.getAllByRole('checkbox', { name: 'Select row' })).toHaveLength(3);
		});

		it('shows and toggles only the rows of the current page with the header checkbox', async () => {
			const { emitted, rerender } = renderTable({ selection: ['other-1'] });
			const header = screen.getByRole('checkbox', { name: 'Select all rows on this page' });

			// A row selected on another page does not make this page look partly selected.
			expect(header).toHaveAttribute('aria-checked', 'false');

			await userEvent.click(header);
			expect(emitted('update:selection').at(-1)).toEqual([['other-1', ...pageIds]]);

			await rerender({ selection: ['other-1', ...pageIds] });
			expect(header).toHaveAttribute('aria-checked', 'true');

			await userEvent.click(header);
			expect(emitted('update:selection').at(-1)).toEqual([['other-1']]);
		});

		it('shows the state of the new page when the screen shows other rows', async () => {
			const { rerender } = renderTable({ selection: pageIds, selectAllCount: 10 });
			const header = () => screen.getByRole('checkbox', { name: 'Select all rows on this page' });
			expect(header()).toHaveAttribute('aria-checked', 'true');
			expect(screen.getByTestId('data-table-select-all')).toBeInTheDocument();

			await rerender({ items: Array.from({ length: 3 }, itemFactory) });

			expect(header()).toHaveAttribute('aria-checked', 'false');
			expect(screen.queryByTestId('data-table-select-all')).not.toBeInTheDocument();
		});

		it('keeps the selected items of other pages in return-object mode', async () => {
			const otherPageItem = itemFactory();
			const { container, emitted } = renderTable({
				returnObject: true,
				selection: [otherPageItem],
			});

			await userEvent.click(container.querySelectorAll('tbody [role="checkbox"]')[0]);

			expect(emitted('update:selection').at(-1)).toEqual([[otherPageItem, items[0]]]);
		});

		it.each([
			{ case: 'no row is selected', selection: [], itemsLength: 10, selectAllCount: 10 },
			{
				case: 'part of the page is selected',
				selection: [pageIds[0]],
				itemsLength: 10,
				selectAllCount: 10,
			},
			{ case: 'the page holds every row', selection: pageIds, itemsLength: 3, selectAllCount: 3 },
			{
				case: 'the screen gives no count',
				selection: pageIds,
				itemsLength: 10,
				selectAllCount: undefined,
			},
		])('hides the select-all row when $case', ({ selection, itemsLength, selectAllCount }) => {
			renderTable({ selection, itemsLength, selectAllCount });

			expect(screen.queryByTestId('data-table-select-all')).not.toBeInTheDocument();
		});

		it('offers to select every row when the whole page is selected', async () => {
			const { emitted } = renderTable({ selection: pageIds, selectAllCount: 10 });

			expect(screen.getByTestId('data-table-select-all')).toHaveTextContent(
				'All 3 rows on this page are selected.',
			);

			await userEvent.click(screen.getByRole('button', { name: 'Select all 10 rows' }));
			expect(emitted('selectAll')).toHaveLength(1);
		});

		// Screen readers often skip a live region that the page adds together with its text.
		it('announces each select-all message in a live region that is in the page before it', async () => {
			const { rerender } = renderTable({ selectAllCount: 10 });
			const status = screen.getByRole('status');
			expect(status).toHaveTextContent(/^$/);

			await rerender({ selection: pageIds });
			expect(screen.getByRole('status')).toBe(status);
			expect(status.textContent?.trim()).toBe('All 3 rows on this page are selected.');

			await rerender({ selection: [...pageIds, ...otherPageIds] });
			expect(status.textContent?.trim()).toBe('All 10 rows are selected.');
		});

		it('adds no live region when the screen does not turn on the select-all row', () => {
			renderTable({ selection: pageIds });

			expect(screen.queryByRole('status')).not.toBeInTheDocument();
		});

		it('counts only the rows that can be selected on the page', () => {
			renderTable({
				itemSelectable: (item: Item) => item.id !== items[2].id,
				selection: pageIds.slice(0, 2),
				selectAllCount: 8,
			});

			expect(screen.getByTestId('data-table-select-all')).toHaveTextContent(
				'All 2 rows on this page are selected.',
			);
		});

		it('uses the item noun of the screen, in the singular for one row', () => {
			renderTable({
				items: items.slice(0, 1),
				selection: [pageIds[0]],
				selectAllCount: 5,
				itemNoun: { one: 'node', other: 'nodes' },
			});

			expect(screen.getByTestId('data-table-select-all')).toHaveTextContent(
				'1 node on this page is selected.',
			);
			expect(screen.getByRole('button', { name: 'Select all 5 nodes' })).toBeInTheDocument();
		});

		it('offers to clear the selection when every row is selected', async () => {
			const { emitted } = renderTable({
				selection: [...pageIds, ...otherPageIds],
				selectAllCount: 10,
			});

			expect(screen.getByTestId('data-table-select-all')).toHaveTextContent(
				'All 10 rows are selected.',
			);

			await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
			expect(emitted('update:selection').at(-1)).toEqual([[]]);
			// The row and its button go away, so the focus moves to the header checkbox.
			await waitFor(() =>
				expect(
					screen.getByRole('checkbox', { name: 'Select all rows on this page' }),
				).toHaveFocus(),
			);
		});

		it('marks each action of the select-all row for analytics with the name that the screen gives', async () => {
			const { rerender } = renderTable({
				selection: pageIds,
				selectAllCount: 10,
				selectAllDataAttr: 'people-select-all',
			});
			const action = screen.getByTestId('data-table-select-all-action');
			expect(action).toHaveAttribute('data-attr', 'people-select-all');

			await rerender({ selection: [...pageIds, ...otherPageIds] });

			expect(action).toHaveTextContent('Clear selection');
			expect(action).toHaveAttribute('data-attr', 'people-select-all-clear');
		});

		it('gives the select-all action no analytics name when the screen gives none', async () => {
			const { rerender } = renderTable({ selection: pageIds, selectAllCount: 10 });
			const action = screen.getByTestId('data-table-select-all-action');
			expect(action).not.toHaveAttribute('data-attr');

			await rerender({ selection: [...pageIds, ...otherPageIds] });

			expect(action).toHaveTextContent('Clear selection');
			expect(action).not.toHaveAttribute('data-attr');
		});

		it('uses the all-selected state of the screen when it gives one', () => {
			// Two selected rows are hidden by a search, so the count alone would say that all are selected.
			renderTable({
				selection: [...pageIds, ...otherPageIds],
				selectAllCount: 10,
				allSelected: false,
			});

			expect(screen.getByTestId('data-table-select-all')).toHaveTextContent(
				'All 3 rows on this page are selected.',
			);
			expect(screen.getByRole('button', { name: 'Select all 10 rows' })).toBeInTheDocument();
		});

		it('does not emit click:row when the user clicks in the select column', async () => {
			const { container, emitted } = renderTable();

			await userEvent.click(container.querySelectorAll('tbody td.cell-select')[0]);
			await userEvent.click(container.querySelectorAll('tbody [role="checkbox"]')[1]);
			expect(emitted('click:row')).toBeUndefined();

			await userEvent.click(screen.getByText(items[0].firstName));
			expect(emitted('click:row')).toHaveLength(1);
		});

		it('disables the header checkbox when no row on the page can be selected', () => {
			renderTable({ itemSelectable: false });

			expect(screen.getByTestId('data-table-select-page')).toBeDisabled();
		});

		it('disables the checkbox of a row that cannot be selected', () => {
			renderTable({
				rowLabel: (item: Item) => item.firstName,
				itemSelectable: (item: Item) => item.id !== items[0].id,
			});

			expect(screen.getByRole('checkbox', { name: `Select ${items[0].firstName}` })).toBeDisabled();
			expect(screen.getByRole('checkbox', { name: `Select ${items[1].firstName}` })).toBeEnabled();
		});

		it('hides the checkbox of a row that cannot be selected when the screen asks for it', async () => {
			const { emitted } = renderTable({
				rowLabel: (item: Item) => item.firstName,
				itemSelectable: (item: Item) => item.id !== items[0].id,
				unselectableCheckbox: 'hidden',
			});

			expect(
				screen.queryByRole('checkbox', { name: `Select ${items[0].firstName}` }),
			).not.toBeInTheDocument();
			expect(screen.getByRole('checkbox', { name: `Select ${items[1].firstName}` })).toBeEnabled();

			// The header checkbox selects only the rows that can be selected.
			await userEvent.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
			expect(emitted('update:selection').at(-1)).toEqual([[items[1].id, items[2].id]]);
		});

		it('acts on the row for a click in a select cell that has no checkbox', async () => {
			const { container, emitted } = renderTable({
				itemSelectable: (item: Item) => item.id !== items[0].id,
				unselectableCheckbox: 'hidden',
			});
			const selectCells = container.querySelectorAll('tbody td.cell-select');

			await userEvent.click(selectCells[0]);
			expect(emitted('click:row')).toHaveLength(1);

			await userEvent.click(selectCells[1]);
			expect(emitted('click:row')).toHaveLength(1);
		});

		describe('focusPageCheckbox', () => {
			const mountTable = (props: Record<string, unknown> = {}) =>
				mount(N8nDataTableServer<Item>, {
					props: { items, headers, itemsLength: 10, showSelect: true, selection: [], ...props },
					attachTo: document.body,
				});

			it('moves the focus to the header checkbox', () => {
				const wrapper = mountTable();

				expect(wrapper.vm.focusPageCheckbox()).toBe(true);
				expect(screen.getByTestId('data-table-select-page')).toHaveFocus();
				wrapper.unmount();
			});

			it('returns false and keeps the focus when the header checkbox is disabled', () => {
				const wrapper = mountTable({ itemSelectable: false });
				const outside = document.createElement('button');
				document.body.appendChild(outside);
				outside.focus();

				expect(wrapper.vm.focusPageCheckbox()).toBe(false);
				expect(outside).toHaveFocus();
				wrapper.unmount();
				outside.remove();
			});

			it('returns false when the table has no select column', () => {
				const wrapper = mountTable({ showSelect: false });

				expect(wrapper.vm.focusPageCheckbox()).toBe(false);
				wrapper.unmount();
			});
		});
	});
});
