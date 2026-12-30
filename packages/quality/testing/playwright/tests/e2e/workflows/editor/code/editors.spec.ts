import fs from 'fs';

import { test, expect } from '../../../../../fixtures/base';
import { resolveFromRoot } from '../../../../../utils/path-helper';

/** Longer than the autosave debounce, also when a run uses the normal debounce time. */
const NO_SAVE_TIMEOUT = 2_000;

test.describe(
	'Editors',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test.beforeEach(async ({ n8n }) => {
			await n8n.start.fromBlankCanvas();
			await n8n.canvas.addInitialNodeToCanvas('Manual Trigger');
		});

		test.describe('SQL Editor', () => {
			test('should save, keep and lay out the query of a Postgres node', async ({ n8n }) => {
				const sqlEditor = n8n.ndv.getParameterEditor('query');

				await n8n.canvas.addNode('Postgres', { action: 'Execute a SQL query' });
				await n8n.ndv.close();
				await n8n.canvas.waitForWorkflowSaved();

				await test.step('should not trigger dirty flag if nothing is changed', async () => {
					await n8n.canvas.openNode('Execute a SQL query');
					await expect(sqlEditor).toBeVisible();
					await n8n.ndv.close();

					await expect(
						n8n.canvas.waitForSaveWorkflowCompleted({ timeout: NO_SAVE_TIMEOUT }),
					).rejects.toThrow();
				});

				await test.step('should trigger dirty flag if query is updated', async () => {
					await n8n.canvas.openNode('Execute a SQL query');

					const saved = n8n.canvas.waitForSaveWorkflowCompleted();
					await sqlEditor.click();
					await sqlEditor.fill('SELECT * FROM `testTable`');
					await n8n.page.keyboard.press('Escape');
					await n8n.ndv.close();
					await saved;
				});

				await test.step('should preserve changes when opening-closing Postgres node', async () => {
					await n8n.canvas.openNode('Execute a SQL query');

					await sqlEditor.click();
					await sqlEditor.press('End');
					await sqlEditor.pressSequentially(' LIMIT 10');
					await n8n.page.keyboard.press('Escape');

					await n8n.ndv.close();
					await n8n.canvas.openNode('Execute a SQL query');

					await expect(sqlEditor).toContainText('SELECT * FROM `testTable` LIMIT 10');
				});

				await test.step('should not push NDV header out with a lot of code in Postgres editor', async () => {
					const dummyCode = fs.readFileSync(
						resolveFromRoot('fixtures', 'Dummy_javascript.txt'),
						'utf8',
					);

					await sqlEditor.click();
					await n8n.page.keyboard.press('ControlOrMeta+A');
					await n8n.clipboard.paste(dummyCode);

					await expect(sqlEditor).not.toContainText('testTable');
					await expect(n8n.ndv.getExecuteNodeButton()).toBeInViewport();
				});
			});

			test('should allow switching between SQL editors in connected nodes', async ({ n8n }) => {
				await n8n.canvas.addNode('Postgres', { action: 'Execute a SQL query' });

				const sqlEditor = n8n.ndv.getParameterEditor('query');
				await sqlEditor.click();
				await n8n.clipboard.paste('SELECT * FROM `firstTable`');

				await n8n.ndv.close();

				await n8n.canvas.addNode('Postgres', { action: 'Execute a SQL query' });

				await sqlEditor.click();
				await n8n.clipboard.paste('SELECT * FROM `secondTable`');

				await n8n.ndv.close();

				await n8n.canvas.openNode('Execute a SQL query');

				await n8n.ndv.clickFloatingNode('Execute a SQL query1');
				await expect(sqlEditor).toHaveText('SELECT * FROM `secondTable`');

				await n8n.ndv.clickFloatingNode('Execute a SQL query');
				await expect(sqlEditor).toHaveText('SELECT * FROM `firstTable`');
			});
		});

		test.describe('HTML Editor', () => {
			const TEST_ELEMENT_H1 = '<h1>Test</h1>';
			const TEST_ELEMENT_P = '<p>Test</p>';

			test('should save and keep the template of an HTML node', async ({ n8n }) => {
				const htmlEditor = n8n.ndv.getParameterEditor('html');

				await n8n.canvas.addNode('HTML', { action: 'Generate HTML template' });
				await n8n.ndv.close();
				await n8n.canvas.waitForWorkflowSaved();

				await test.step('should not trigger dirty flag if nothing is changed', async () => {
					await n8n.canvas.openNode('HTML');
					await expect(htmlEditor).toBeVisible();
					await n8n.ndv.close();

					await expect(
						n8n.canvas.waitForSaveWorkflowCompleted({ timeout: NO_SAVE_TIMEOUT }),
					).rejects.toThrow();
				});

				await test.step('should trigger dirty flag if query is updated', async () => {
					await n8n.canvas.openNode('HTML');

					const saved = n8n.canvas.waitForSaveWorkflowCompleted();
					await htmlEditor.click();
					await htmlEditor.press('ControlOrMeta+A');
					await htmlEditor.fill(TEST_ELEMENT_H1);
					await n8n.page.keyboard.press('Escape');
					await n8n.ndv.close();
					await saved;
				});

				await test.step('should preserve changes when opening-closing HTML node', async () => {
					await n8n.canvas.openNode('HTML');

					await htmlEditor.click();
					await htmlEditor.press('End');
					await htmlEditor.pressSequentially(TEST_ELEMENT_P);
					await n8n.page.keyboard.press('Escape');

					await n8n.ndv.close();
					await n8n.canvas.openNode('HTML');

					await expect(htmlEditor).toContainText(TEST_ELEMENT_H1);
					await expect(htmlEditor).toContainText(TEST_ELEMENT_P);
				});
			});

			test('should allow switching between HTML editors in connected nodes', async ({ n8n }) => {
				await n8n.canvas.addNode('HTML', { action: 'Generate HTML template' });

				const htmlEditor = n8n.ndv.getParameterEditor('html');
				await htmlEditor.click();
				await htmlEditor.press('ControlOrMeta+A');
				await n8n.clipboard.paste('<div>First</div>');

				await n8n.ndv.close();

				await n8n.canvas.addNode('HTML', { action: 'Generate HTML template' });

				await htmlEditor.click();
				await htmlEditor.press('ControlOrMeta+A');
				await n8n.clipboard.paste('<div>Second</div>');

				await n8n.ndv.close();

				await n8n.canvas.openNode('HTML');

				await n8n.ndv.clickFloatingNode('HTML1');
				await expect(htmlEditor).toHaveText('<div>Second</div>');

				await n8n.ndv.clickFloatingNode('HTML');
				await expect(htmlEditor).toHaveText('<div>First</div>');
			});
		});
	},
);
