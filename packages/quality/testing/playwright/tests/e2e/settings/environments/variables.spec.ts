import { customAlphabet } from 'nanoid';

import { test, expect } from '../../../../fixtures/base';

const generateValidId = customAlphabet(
	'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_',
	8,
);

test.describe(
	'Variables',
	{
		annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }],
	},
	() => {
		// These tests are serial since it's at an instance level and they interact with the same variables
		test.describe.configure({ mode: 'serial' });
		test.describe('unlicensed', () => {
			test('should show the unlicensed action box when the feature is disabled', async ({
				n8n,
			}) => {
				await n8n.api.disableFeature('variables');
				await n8n.navigate.toVariables();
				await expect(n8n.variables.getUnavailableResourcesList()).toBeVisible();
				await expect(n8n.variables.getResourcesList()).toBeHidden();
			});
		});

		test.describe('licensed', () => {
			test.beforeEach(async ({ n8n }) => {
				await n8n.api.enableFeature('variables');
				await n8n.api.variables.deleteAllVariables();
				await n8n.navigate.toVariables();
			});

			test('should create, search, edit and delete variables', async ({ n8n }) => {
				const uniqueId = generateValidId();
				const key1 = `SEARCH_VAR_${uniqueId}`;
				const key2 = `SEARCH_VAR_NEW_${uniqueId}`;
				const key3 = `SEARCH_EXAMPLE_${uniqueId}`;
				const rows = n8n.variables.getVariablesRows();
				const row = (key: string) => n8n.variables.getVariableRow(key);

				await test.step('should create a new variable using empty state', async () => {
					await n8n.variables.createVariableFromEmptyState(key1, 'value_1');
					await expect(row(key1)).toBeVisible();
					await expect(row(key1)).toContainText('value_1');
					await expect(rows).toHaveCount(1);
				});

				await test.step('should create multiple variables', async () => {
					await n8n.variables.createVariable(key2, 'value_2');
					await expect(rows).toHaveCount(2);
					await n8n.variables.createVariable(key3, 'value_3');
					await expect(rows).toHaveCount(3);

					await expect(row(key1)).toContainText('value_1');
					await expect(row(key2)).toContainText('value_2');
					await expect(row(key3)).toContainText('value_3');
				});

				await test.step('should get validation errors and cancel variable creation', async () => {
					// The key has a character that is not valid
					await n8n.variables.createVariable(`INVALID_${uniqueId}$`, 'test_value', {
						shouldSave: false,
					});
					await expect(n8n.variables.variableModal.getSaveButton()).toBeDisabled();
					await n8n.variables.variableModal.close();
					await expect(rows).toHaveCount(3);
				});

				await test.step('should search for a variable', async () => {
					const search = async (text: string) => {
						await n8n.variables.getSearchBar().fill(text);
						await n8n.variables.getSearchBar().press('Enter');
						await expect(n8n.page).toHaveURL(new RegExp(`search=${text}(&|$)`));
					};

					await search('NEW_');
					await expect(rows).toHaveCount(1);
					await expect(row(key2)).toBeVisible();

					await search('SEARCH_VAR_');
					await expect(rows).toHaveCount(2);
					await expect(row(key1)).toBeVisible();
					await expect(row(key2)).toBeVisible();

					await search(`NonExistent_${uniqueId}`);
					await expect(rows).toHaveCount(0);
					await expect(n8n.variables.getNoVariablesFoundMessage()).toBeVisible();

					await search('SEARCH_');
					await expect(rows).toHaveCount(3);
				});

				await test.step('should edit a variable', async () => {
					await n8n.variables.editVariable(key1, 'updated_value', { shouldSave: true });
					await expect(row(key1)).toBeVisible();
					await expect(row(key1)).toContainText('updated_value');
				});

				await test.step('should delete a variable', async () => {
					await n8n.variables.deleteVariable(key1);
					await expect(row(key1)).toBeHidden();
					await expect(rows).toHaveCount(2);
				});
			});

			test('should let a member create a variable in their personal space', async ({ n8n }) => {
				const memberN8n = await n8n.start.withNewUser();
				const memberProject = await memberN8n.api.projects.getMyPersonalProject();
				await memberN8n.navigate.toVariables(memberProject.id);

				const key = `PERSONAL_VAR_${generateValidId()}`;
				await memberN8n.variables.createVariableFromEmptyState(key, 'personal_value');
				await expect(memberN8n.variables.getVariableRow(key)).toBeVisible();
				await memberN8n.page.reload();

				await expect(memberN8n.variables.getVariableRow(key)).toContainText('personal_value');
			});
		});
	},
);
