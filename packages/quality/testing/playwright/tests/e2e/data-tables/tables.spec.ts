import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';

test.describe(
	'Data Table list view',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('Should correctly render project data tables in project and everything in overview', async ({
			n8n,
			api,
		}) => {
			const createProjectWithTable = async () => {
				const { id: projectId } = await api.projects.createProject();
				const { name } = await api.dataTables.create(projectId, {
					name: `Data Table ${nanoid(8)}`,
					columns: [],
				});
				return { projectId, name };
			};
			const tables = [await createProjectWithTable(), await createProjectWithTable()];

			// Each project only renders its own data table
			for (const { projectId, name } of tables) {
				await n8n.navigate.toDatatables(projectId);
				await expect(n8n.dataTable.getDataTableCardByName(name)).toBeVisible();
				await expect(n8n.dataTable.getDataTableCards()).toHaveCount(1);
			}

			await n8n.navigate.toDatatables();
			for (const { name } of tables) {
				await expect(n8n.dataTable.getDataTableCardByName(name)).toBeVisible();
			}
		});

		test('Should create data tables from Overview and from a project', async ({ n8n, api }) => {
			await test.step('Should create data table in personal project when created from Overview', async () => {
				const tableName = `Data Table ${nanoid(8)}`;
				await n8n.navigate.toDatatables();
				await n8n.dataTable.clickAddDataTableAction();
				await expect(n8n.dataTable.getNewDataTableModal()).toBeVisible();

				await n8n.dataTableComposer.createNewDataTable(tableName);

				await expect(n8n.dataTableDetails.getPageWrapper()).toBeVisible();
				await expect(n8n.dataTableDetails.getDataTableProjectBreadcrumb()).toHaveText('Personal');
				await expect(n8n.dataTableDetails.getDataTableBreadcrumb()).toContainText(tableName);
			});

			const { id: projectId } = await api.projects.createProject();
			const firstTableName = `Data Table ${nanoid(8)}`;
			const secondTableName = `Data Table ${nanoid(8)}`;

			await test.step('Should create data table from workflows tab', async () => {
				await n8n.navigate.toProject(projectId);
				await n8n.dataTable.clickAddDataTableAction(false);
				await n8n.dataTableComposer.createNewDataTable(firstTableName);

				await n8n.navigate.toDatatables(projectId);
				await expect(n8n.dataTable.getDataTableCardByName(firstTableName)).toBeVisible();
			});

			await test.step('Should create project data table from header dropdown', async () => {
				await n8n.dataTable.clickAddDataTableAction();
				await n8n.dataTableComposer.createNewDataTable(secondTableName);

				await n8n.navigate.toDatatables(projectId);
				await expect(n8n.dataTable.getDataTableCardByName(secondTableName)).toBeVisible();
				await expect(n8n.dataTable.getDataTableCards()).toHaveCount(2);
			});
		});

		test('Should create data table from project empty state and delete it from card actions', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject();
			const tableName = `Data Table ${nanoid(8)}`;
			const card = n8n.dataTable.getDataTableCardByName(tableName);

			await n8n.navigate.toDatatables(projectId);
			await n8n.dataTable.clickEmptyStateButton();
			await n8n.dataTableComposer.createNewDataTable(tableName);
			await n8n.navigate.toDatatables(projectId);
			await expect(card).toBeVisible();

			await n8n.dataTable.clickDataTableCardActionsButton(tableName);
			await n8n.dataTable.getDataTableCardAction('delete').click();
			await expect(n8n.dataTable.getDeleteDataTableModal()).toBeVisible();
			await n8n.dataTable.clickDeleteDataTableConfirmButton();

			await expect(card).toBeHidden();
		});

		test('Should paginate data table list correctly', async ({ n8n, api }) => {
			const TOTAL_DATA_TABLES = 11;
			const PAGE_SIZE = 10;

			const { id: projectId } = await api.projects.createProject();
			for (let i = 0; i < TOTAL_DATA_TABLES; i++) {
				await api.dataTables.create(projectId, { name: `Data Table ${i + 1}`, columns: [] });
			}

			await n8n.navigate.toDatatables(projectId);
			await expect(n8n.dataTable.getDataTableCards()).toHaveCount(TOTAL_DATA_TABLES);

			await n8n.dataTable.selectDataTablePageSize(PAGE_SIZE.toString());
			await expect(n8n.dataTable.getDataTableCards()).toHaveCount(PAGE_SIZE);

			await n8n.dataTable.getPaginationNextButton().click();
			await expect(n8n.dataTable.getDataTableCards()).toHaveCount(TOTAL_DATA_TABLES - PAGE_SIZE);
		});
	},
);
