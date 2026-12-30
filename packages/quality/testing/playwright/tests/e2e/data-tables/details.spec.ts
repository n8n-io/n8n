import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';
import type { DataTableColumnDefinition } from '../../../services/data-table-api-helper';

test.describe(
	'Data Table details view',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		const COLUMN_NAMES = {
			name: 'name',
			age: 'age',
			active: 'active',
			birthday: 'birthday',
		} as const;

		const generateTestData = () => [
			{
				name: `User ${nanoid(8)}`,
				age: '30',
				active: 'true',
				birthday: '2024-01-15',
			},
			{
				name: `User ${nanoid(8)}`,
				age: '25',
				active: 'false',
				birthday: '2024-06-20',
			},
			{
				name: `User ${nanoid(8)}`,
				age: '45',
				active: 'true',
				birthday: '2024-12-10',
			},
		];

		const ALL_COLUMNS: DataTableColumnDefinition[] = [
			{ name: COLUMN_NAMES.name, type: 'string' },
			{ name: COLUMN_NAMES.age, type: 'number' },
			{ name: COLUMN_NAMES.active, type: 'boolean' },
			{ name: COLUMN_NAMES.birthday, type: 'date' },
		];

		const openTable = async (
			n8n: n8nPage,
			columns: DataTableColumnDefinition[] = [],
			rows: Array<Record<string, unknown>> = [],
		) => {
			const { id: projectId } = await n8n.api.projects.getMyPersonalProject();
			const table = await n8n.api.dataTables.create(projectId, {
				name: `Data Table ${nanoid(8)}`,
				columns,
			});
			if (rows.length > 0) await n8n.api.dataTables.insertRows(projectId, table.id, rows);

			await n8n.dataTableDetails.goto(projectId, table.id);
			await expect(n8n.dataTableDetails.getPageWrapper()).toBeVisible();
			await expect(n8n.dataTableDetails.getVisibleColumns()).toHaveCount(3 + columns.length);
			await expect(n8n.dataTableDetails.getDataRows()).toHaveCount(rows.length);
		};

		const fillRowData = async (
			n8n: n8nPage,
			rowIndex: number,
			columnIds: {
				nameColumn: string;
				ageColumn: string;
				activeColumn: string;
				birthdayColumn: string;
			},
			data: { name: string; age: string; active: string; birthday: string },
			skipFirstDoubleClick: boolean = false,
		) => {
			await n8n.dataTableDetails.setCellValue(rowIndex, columnIds.nameColumn, data.name, 'string', {
				skipDoubleClick: skipFirstDoubleClick,
			});
			await n8n.dataTableDetails.setCellValue(rowIndex, columnIds.ageColumn, data.age, 'number');
			await n8n.dataTableDetails.setCellValue(
				rowIndex,
				columnIds.activeColumn,
				data.active,
				'boolean',
			);
			await n8n.dataTableDetails.setCellValue(
				rowIndex,
				columnIds.birthdayColumn,
				data.birthday,
				'date',
			);
		};

		test('Should build and clear a table in the grid', async ({ n8n }) => {
			const { dataTableDetails } = n8n;
			await openTable(n8n);

			const expectDefaultColumns = async () => {
				await expect(dataTableDetails.getVisibleColumns()).toHaveCount(3);
				await expect(dataTableDetails.getColumnHeaderByName('id')).toBeVisible();
				await expect(dataTableDetails.getColumnHeaderByName('createdAt')).toBeVisible();
				await expect(dataTableDetails.getColumnHeaderByName('updatedAt')).toBeVisible();
			};

			await test.step('Should display empty state with default columns', async () => {
				await expect(dataTableDetails.getNoRowsMessage()).toBeVisible();
				await expectDefaultColumns();
			});

			await test.step('Should add columns from the header and the table buttons', async () => {
				await dataTableDetails.addColumn(COLUMN_NAMES.name, 'string', 'table');
				await dataTableDetails.addColumn(COLUMN_NAMES.age, 'number', 'header');
				await dataTableDetails.addColumn(COLUMN_NAMES.active, 'boolean', 'table');
				await dataTableDetails.addColumn(COLUMN_NAMES.birthday, 'date', 'header');

				await expect(dataTableDetails.getVisibleColumns()).toHaveCount(7);
				for (const name of Object.values(COLUMN_NAMES)) {
					await expect(dataTableDetails.getColumnHeaderByName(name)).toBeVisible();
				}
			});

			await test.step('Should add rows from the header and the table buttons', async () => {
				const columnIds = {
					nameColumn: await dataTableDetails.getColumnIdByName(COLUMN_NAMES.name),
					ageColumn: await dataTableDetails.getColumnIdByName(COLUMN_NAMES.age),
					activeColumn: await dataTableDetails.getColumnIdByName(COLUMN_NAMES.active),
					birthdayColumn: await dataTableDetails.getColumnIdByName(COLUMN_NAMES.birthday),
				};
				const testData = generateTestData();

				await dataTableDetails.addRow();
				await expect(dataTableDetails.getNoRowsMessage()).toBeHidden();
				await fillRowData(n8n, 0, columnIds, testData[0], true);

				await dataTableDetails.addRowFromTable();
				await fillRowData(n8n, 1, columnIds, testData[1], true);

				await dataTableDetails.addRowFromTable();
				await fillRowData(n8n, 2, columnIds, testData[2], true);

				for (const [rowIndex, row] of testData.entries()) {
					await expect(dataTableDetails.getCell(rowIndex, columnIds.nameColumn)).toContainText(
						row.name,
					);
					await expect(dataTableDetails.getCell(rowIndex, columnIds.ageColumn)).toContainText(
						row.age,
					);
					await expect(dataTableDetails.getCell(rowIndex, columnIds.birthdayColumn)).toContainText(
						row.birthday,
					);
				}
				// A cell that never got a value shows no checkbox, so check only the active rows
				await expect(dataTableDetails.getCellCheckbox(0, columnIds.activeColumn)).toBeChecked();
				await expect(dataTableDetails.getCellCheckbox(2, columnIds.activeColumn)).toBeChecked();
			});

			await test.step('Should delete all columns and keep the rows', async () => {
				let columnCount = 7;
				for (const name of Object.values(COLUMN_NAMES)) {
					await dataTableDetails.deleteColumn(name);
					await expect(dataTableDetails.getVisibleColumns()).toHaveCount(--columnCount);
				}

				await expectDefaultColumns();
				await expect(dataTableDetails.getDataRows()).toHaveCount(3);
			});
		});

		test('Should draw the grid without clipped buttons or two-color dividers', async ({ n8n }) => {
			await openTable(n8n, ALL_COLUMNS.slice(0, 2), [{ name: 'User', age: 30 }]);

			await test.step('Should draw each header column divider in a single color', async () => {
				const nameHeaderCell = n8n.dataTableDetails.getColumnHeaderCellByName(COLUMN_NAMES.name);
				await expect(nameHeaderCell).toBeVisible();

				// AG Grid draws the divider on the right of a header cell with `::after`.
				// The resize handle of a resizable column sits on top of that divider.
				const colors = await nameHeaderCell.evaluate((cell) => {
					const resizeHandle = cell.querySelector('.ag-header-cell-resize');
					return {
						divider: getComputedStyle(cell, '::after').borderRightColor,
						resizeHandle: resizeHandle
							? getComputedStyle(resizeHandle, '::after').backgroundColor
							: null,
					};
				});

				expect(colors.resizeHandle).not.toBeNull();
				// A visible resize handle must use the divider color, or the divider shows two shades.
				expect([colors.divider, 'rgba(0, 0, 0, 0)']).toContain(colors.resizeHandle);
			});

			await test.step('Should show the full add-row button hover state inside the grid cell', async () => {
				const addRowButton = n8n.dataTableDetails.getAddRowTableButton();
				await addRowButton.hover();

				// The hover background fills the button box. Measure how much of that box
				// the ancestors that clip their overflow cut off.
				const clippedPx = await addRowButton.evaluate((button) => {
					const box = button.getBoundingClientRect();
					const visible = { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
					const grid = button.closest('[data-test-id="data-table-grid"]');
					let ancestor = button.parentElement;
					while (ancestor && ancestor !== grid) {
						const style = getComputedStyle(ancestor);
						const clipsX = style.overflowX !== 'visible';
						const clipsY = style.overflowY !== 'visible';
						if (clipsX || clipsY) {
							const clip = ancestor.getBoundingClientRect();
							if (clipsX) {
								visible.left = Math.max(visible.left, clip.left);
								visible.right = Math.min(visible.right, clip.right);
							}
							if (clipsY) {
								visible.top = Math.max(visible.top, clip.top);
								visible.bottom = Math.min(visible.bottom, clip.bottom);
							}
						}
						ancestor = ancestor.parentElement;
					}
					return {
						left: Math.round(visible.left - box.left),
						right: Math.round(box.right - visible.right),
						top: Math.round(visible.top - box.top),
						bottom: Math.round(box.bottom - visible.bottom),
					};
				});

				expect(clippedPx).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
			});
		});

		test('Should automatically move to second page when adding 21st row', async ({ n8n }) => {
			await openTable(n8n, ALL_COLUMNS.slice(0, 1));

			// No wait between the clicks: a burst of inserts once failed with transaction lock errors
			for (let i = 0; i < 20; i++) await n8n.dataTableDetails.addRow();
			await expect(n8n.dataTableDetails.getDataRows()).toHaveCount(20);
			await expect(n8n.notifications.getErrorNotifications()).toHaveCount(0);

			await n8n.dataTableDetails.addRow();

			await expect(n8n.dataTableDetails.getDataRows()).toHaveCount(1);
		});

		test('Should select, clear the selection and delete rows', async ({ n8n }) => {
			const { dataTableDetails } = n8n;
			const names = ['Row 1', 'Row 2', 'Row 3', 'Row 4', 'Row 5'];
			await openTable(
				n8n,
				ALL_COLUMNS.slice(0, 1),
				names.map((name) => ({ name })),
			);
			const nameColumn = await dataTableDetails.getColumnIdByName(COLUMN_NAMES.name);
			const selectedItemsInfo = dataTableDetails.getSelectedItemsInfo();

			await test.step('Should clear selection', async () => {
				await dataTableDetails.selectRow(0);
				await dataTableDetails.selectRow(1);
				await dataTableDetails.selectRow(2);
				await expect(selectedItemsInfo).toContainText('3');

				await dataTableDetails.clearSelection();

				await expect(selectedItemsInfo).toBeHidden();
				await expect(dataTableDetails.getDataRows()).toHaveCount(5);
			});

			await test.step('Should select and delete rows', async () => {
				await dataTableDetails.selectRow(1);
				await dataTableDetails.selectRow(3);
				await expect(selectedItemsInfo).toContainText('2');

				await dataTableDetails.deleteSelectedRows();

				await expect(dataTableDetails.getDataRows()).toHaveCount(3);
				await expect(selectedItemsInfo).toBeHidden();
				for (const [rowIndex, name] of ['Row 1', 'Row 3', 'Row 5'].entries()) {
					await expect(dataTableDetails.getCell(rowIndex, nameColumn)).toContainText(name);
				}
			});
		});

		test('Should filter correctly using column filters', async ({ n8n }) => {
			const localDate = (day: number) => new Date(2024, 0, day, 0, 0, 0, 0).toISOString();
			const rowsData = [
				{ name: 'User 1', age: 20, active: true, birthday: localDate(1) },
				{ name: 'User 2', age: 21, active: true, birthday: localDate(2) },
				{ name: 'User 3', age: 22, active: true, birthday: localDate(3) },
				{ name: 'User 4', age: 23, active: true, birthday: localDate(4) },
				{ name: 'User 5', age: 24, active: true, birthday: localDate(5) },
				{ name: 'User 6', age: 25, active: false, birthday: localDate(6) },
				{ name: 'User 7', age: 20, active: false, birthday: localDate(7) },
				{ name: 'User 8', age: 21, active: false, birthday: localDate(8) },
				{ name: 'User 9', age: 22, active: false, birthday: localDate(9) },
				{ name: 'User 10', age: 23, active: false, birthday: localDate(10) },
				{ name: 'User 11', age: 24, active: true, birthday: localDate(11) },
				{ name: 'User 12', age: 25, active: true, birthday: localDate(12) },
				{ name: 'User 13', age: 20, active: true, birthday: localDate(13) },
				{ name: 'User 14', age: 21, active: false, birthday: localDate(14) },
				{ name: 'User 15', age: 22, active: false, birthday: localDate(15) },
			];

			await openTable(n8n, ALL_COLUMNS, rowsData);

			const nameColumn = await n8n.dataTableDetails.getColumnIdByName(COLUMN_NAMES.name);
			const firstPageNames = rowsData.slice(0, 10).map((row) => row.name);

			const expectVisibleRowNames = async (expectedNames: string[]) => {
				await expect(n8n.dataTableDetails.getDataRows()).toHaveCount(expectedNames.length);
				for (const [rowIndex, expectedName] of expectedNames.entries()) {
					await expect(n8n.dataTableDetails.getCell(rowIndex, nameColumn)).toHaveText(expectedName);
				}
			};

			await n8n.dataTableDetails.setPageSize('10');
			await expectVisibleRowNames(firstPageNames);

			await n8n.dataTableDetails.setTextFilter(COLUMN_NAMES.name, 'User 1');
			await expectVisibleRowNames([
				'User 1',
				'User 10',
				'User 11',
				'User 12',
				'User 13',
				'User 14',
				'User 15',
			]);
			await n8n.dataTableDetails.clearColumnFilter(COLUMN_NAMES.name);
			await expectVisibleRowNames(firstPageNames);

			await n8n.dataTableDetails.setNumberFilter(COLUMN_NAMES.age, '22', 'greaterThan');
			await expectVisibleRowNames(['User 4', 'User 5', 'User 6', 'User 10', 'User 11', 'User 12']);
			await n8n.dataTableDetails.clearColumnFilter(COLUMN_NAMES.age);
			await expectVisibleRowNames(firstPageNames);

			await n8n.dataTableDetails.setBooleanFilter(COLUMN_NAMES.active, true);
			await expectVisibleRowNames([
				'User 1',
				'User 2',
				'User 3',
				'User 4',
				'User 5',
				'User 11',
				'User 12',
				'User 13',
			]);
			await n8n.dataTableDetails.clearColumnFilter(COLUMN_NAMES.active);
			await expectVisibleRowNames(firstPageNames);

			await n8n.dataTableDetails.setDateFilter(COLUMN_NAMES.birthday, '2024-01-10', 'greaterThan');
			await expectVisibleRowNames(['User 11', 'User 12', 'User 13', 'User 14', 'User 15']);
			await n8n.dataTableDetails.clearColumnFilter(COLUMN_NAMES.birthday);
			await expectVisibleRowNames(firstPageNames);

			await n8n.dataTableDetails.setBooleanFilter(COLUMN_NAMES.active, true);
			await n8n.dataTableDetails.setNumberFilter(COLUMN_NAMES.age, '22', 'greaterThan');
			await expectVisibleRowNames(['User 4', 'User 5', 'User 11', 'User 12']);
		});

		test('Should reorder columns using drag and drop', async ({ n8n }) => {
			await openTable(n8n, [...ALL_COLUMNS, { name: 'email', type: 'string' }]);

			const initialOrder = await n8n.dataTableDetails.getColumnOrder();
			expect(initialOrder).toContain(COLUMN_NAMES.name);
			expect(initialOrder).toContain(COLUMN_NAMES.age);
			expect(initialOrder).toContain(COLUMN_NAMES.active);
			expect(initialOrder).toContain(COLUMN_NAMES.birthday);
			expect(initialOrder).toContain('email');

			const nameIndex = initialOrder.indexOf(COLUMN_NAMES.name);
			const activeIndex = initialOrder.indexOf(COLUMN_NAMES.active);
			const emailIndex = initialOrder.indexOf('email');

			await n8n.dataTableDetails.dragColumnToPosition(COLUMN_NAMES.active, COLUMN_NAMES.name);

			const orderAfterFirstDrag = await n8n.dataTableDetails.getColumnOrder();
			const newActiveIndex = orderAfterFirstDrag.indexOf(COLUMN_NAMES.active);
			const newNameIndex = orderAfterFirstDrag.indexOf(COLUMN_NAMES.name);

			expect(newActiveIndex).toBeLessThan(newNameIndex);
			expect(activeIndex).toBeGreaterThan(nameIndex);

			await n8n.dataTableDetails.dragColumnToPosition('email', COLUMN_NAMES.age);

			const orderAfterSecondDrag = await n8n.dataTableDetails.getColumnOrder();
			const emailIndexAfter = orderAfterSecondDrag.indexOf('email');
			const ageIndexAfter = orderAfterSecondDrag.indexOf(COLUMN_NAMES.age);

			expect(emailIndexAfter).toBeLessThan(ageIndexAfter);
			expect(emailIndex).toBeGreaterThan(initialOrder.indexOf(COLUMN_NAMES.age));

			await n8n.dataTableDetails.dragColumnToPosition(COLUMN_NAMES.birthday, COLUMN_NAMES.name);

			const finalOrder = await n8n.dataTableDetails.getColumnOrder();
			const birthdayFinalIndex = finalOrder.indexOf(COLUMN_NAMES.birthday);
			const nameFinalIndex = finalOrder.indexOf(COLUMN_NAMES.name);

			expect(birthdayFinalIndex).toBeLessThan(nameFinalIndex);
		});

		test('Should search and filter rows globally', async ({ n8n }) => {
			const { dataTableDetails } = n8n;
			await openTable(n8n, ALL_COLUMNS.slice(0, 2), [
				{ name: 'Alice Johnson', age: 25 },
				{ name: 'Bob Smith', age: 30 },
				{ name: 'Charlie Brown', age: 35 },
				{ name: 'Diana Prince', age: 28 },
				{ name: 'Eve Adams', age: 32 },
				{ name: 'Frank Miller', age: 29 },
			]);
			const nameColumn = await dataTableDetails.getColumnIdByName(COLUMN_NAMES.name);
			const ageColumn = await dataTableDetails.getColumnIdByName(COLUMN_NAMES.age);

			const expectOnlyRow = async (columnId: string, text: string) => {
				await expect(dataTableDetails.getDataRows()).toHaveCount(1);
				await expect(dataTableDetails.getCell(0, columnId)).toContainText(text);
			};

			await dataTableDetails.search('Alice');
			await expectOnlyRow(nameColumn, 'Alice Johnson');

			await dataTableDetails.search('Smith');
			await expectOnlyRow(nameColumn, 'Bob Smith');

			// The search covers number columns too
			await dataTableDetails.search('30');
			await expectOnlyRow(ageColumn, '30');

			await dataTableDetails.search('a');
			await expect(dataTableDetails.getDataRows()).toHaveCount(5);

			await dataTableDetails.clearSearch();
			await expect(dataTableDetails.getDataRows()).toHaveCount(6);

			await dataTableDetails.search('ALICE');
			await expectOnlyRow(nameColumn, 'Alice Johnson');

			await dataTableDetails.clearSearch();
			await expect(dataTableDetails.getDataRows()).toHaveCount(6);

			await test.step('Should search together with a column filter', async () => {
				await dataTableDetails.setNumberFilter(COLUMN_NAMES.age, '29', 'greaterThan');
				await dataTableDetails.search('Adams');
				await expectOnlyRow(nameColumn, 'Eve Adams');
				await dataTableDetails.clearSearch();
				await dataTableDetails.clearColumnFilter(COLUMN_NAMES.age);
			});

			await test.step('Should show new search results on a slow rows response', async () => {
				await dataTableDetails.search('Alice');
				await expectOnlyRow(nameColumn, 'Alice Johnson');

				// The delay stays below the 1 s threshold of the "Loading..." indicator.
				await n8n.page.route(
					(url) => url.pathname.endsWith('/rows') && url.searchParams.has('search'),
					async (route) => {
						await new Promise((resolve) => setTimeout(resolve, 800));
						await route.continue();
					},
				);

				await dataTableDetails.search('Smith');
				// A read with no retry: search() must return only after the grid shows the new rows.
				expect(await dataTableDetails.getCellValue(0, nameColumn, 'string')).toContain('Bob Smith');
			});
		});
	},
);
