import { expect, type Locator } from '@playwright/test';

import { BasePage } from './BasePage';
import { ROUTES } from '../config/constants';
import { resolveFromRoot } from '../utils/path-helper';
import { WorkflowSaves } from '../utils/workflow-saves';
import { ConvertToSubworkflowModal } from './components/ConvertToSubworkflowModal';
import { CredentialModal } from './components/CredentialModal';
import { FocusPanel } from './components/FocusPanel';
import { LogsPanel } from './components/LogsPanel';
import { ManualChatModal } from './components/ManualChatModal';
import { MessageBox } from './components/messageBoxLocators';
import { NodeCreator } from './components/NodeCreator';
import { SaveChangesModal } from './components/SaveChangesModal';
import { StickyComponent } from './components/StickyComponent';
import { TagsManagerModal } from './components/TagsManagerModal';

export class CanvasPage extends BasePage {
	async goto() {
		await this.page.goto(ROUTES.NEW_WORKFLOW_PAGE);
	}

	private readonly workflowSaves = new WorkflowSaves(this.page);
	readonly sticky = new StickyComponent(this.page);
	readonly logsPanel = new LogsPanel(this.page.getByTestId('logs-panel'));
	readonly manualChat = new ManualChatModal(this.page.getByTestId('canvas-chat'));
	readonly focusPanel = new FocusPanel(this.page.getByTestId('focus-panel'));
	readonly credentialModal = CredentialModal.fromPage(this.page);
	readonly nodeCreator = new NodeCreator(this.page);
	readonly saveChangesModal = new SaveChangesModal(this.page.locator('.el-overlay'));
	readonly tagsManagerModal = new TagsManagerModal(
		this.page.getByRole('dialog').filter({ hasText: 'Manage tags' }),
	);
	readonly convertToSubworkflowModal = new ConvertToSubworkflowModal(
		this.page.getByRole('dialog').filter({ hasText: 'Convert' }),
	);

	nodeCreatorItemByName(text: string): Locator {
		return this.page.getByTestId('node-creator-item-name').getByText(text, { exact: true });
	}

	nodeCreatorSubItem(subItemText: string): Locator {
		return this.page.getByTestId('node-creator-item-name').getByText(subItemText, { exact: true });
	}

	getNodeCreatorHeader(text?: string) {
		const header = this.page.getByTestId('nodes-list-header');
		return text ? header.filter({ hasText: text }) : header.first();
	}

	nodeByName(nodeName: string): Locator {
		return this.page.locator(`[data-test-id="canvas-node"][data-node-name="${nodeName}"]`);
	}

	/** Focuses the element of a node, as keyboard navigation does. */
	async focusNode(nodeName: string): Promise<void> {
		const node = this.nodeByName(nodeName).locator('xpath=..');
		await node.focus();
		await expect(node).toBeFocused();
	}

	nodeOverflowButton(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('overflow-node-button');
	}

	nodeIssuesBadge(nodeName: string) {
		return this.nodeByName(nodeName).getByTestId('node-issues');
	}

	nodeRestrictedBadge(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('node-restricted');
	}

	nodeToolbar(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('canvas-node-toolbar');
	}

	nodeDeleteButton(nodeName: string): Locator {
		return this.nodeToolbar(nodeName).getByTestId('delete-node-button');
	}

	nodeDisableButton(nodeName: string): Locator {
		return this.nodeToolbar(nodeName).getByTestId('disable-node-button');
	}

	async clickCanvasPlusButton(): Promise<void> {
		await this.clickByTestId('canvas-plus-button');
	}

	getCanvasNodes() {
		return this.page.getByTestId('canvas-node');
	}

	getChoicePrompt(): Locator {
		return this.page.getByTestId('canvas-choice-prompt');
	}

	async clickNodeCreatorPlusButton(): Promise<void> {
		await this.clickByTestId('node-creator-plus-button');
	}

	async fillNodeCreatorSearchBar(text: string): Promise<void> {
		await this.nodeCreatorSearchBar().fill(text);
	}

	async clickNodeCreatorItemName(text: string): Promise<void> {
		await this.nodeCreatorItemByName(text).click();
	}

	async clickAddToWorkflowButton(): Promise<void> {
		await this.page.getByText('Add to workflow').click();
	}

	/**
	 * Add a node to the canvas with flexible options
	 * @param nodeName - The name of the node to search for and add
	 * @param options - Configuration options for node addition
	 * @param options.closeNDV - Whether to close the NDV after adding (default: false, keeps open)
	 * @param options.action - Specific action to select (Actions tab is default)
	 * @param options.trigger - Specific trigger to select (will switch to Triggers)
	 * @example
	 * // Basic node addition
	 * await canvas.addNode('Code');
	 *
	 * // Add with specific action
	 * await canvas.addNode('Linear', { action: 'Create an issue' });
	 *
	 * // Add with trigger
	 * await canvas.addNode('Jira', { trigger: 'On issue created' });
	 *
	 * // Add and explicitly close with back button
	 * await canvas.addNode('Code', { closeNDV: true });
	 */
	async addNode(
		nodeName: string,
		options?: {
			closeNDV?: boolean;
			action?: string;
			trigger?: string;
			fromNode?: string;
		},
	): Promise<void> {
		if (options?.fromNode) {
			await this.clickNodePlusEndpoint(options.fromNode);
		} else {
			// Always start with canvas plus button
			await this.clickNodeCreatorPlusButton();
		}

		// Search for and select the node, works on exact name match only
		await this.fillNodeCreatorSearchBar(nodeName);
		await this.clickNodeCreatorItemName(nodeName);

		if (options?.action) {
			// Check if Actions category is collapsed and expand if needed
			const actionsCategory = this.page
				.getByTestId('node-creator-category-item')
				.getByText('Actions');
			if ((await actionsCategory.getAttribute('data-category-collapsed')) === 'true') {
				await actionsCategory.click();
			}
			await this.nodeCreatorSubItem(options.action).click();
		} else if (options?.trigger) {
			// Check if Triggers category is collapsed and expand if needed
			const triggersCategory = this.page
				.getByTestId('node-creator-category-item')
				.getByText('Triggers');
			if ((await triggersCategory.getAttribute('data-category-collapsed')) === 'true') {
				await triggersCategory.click();
			}
			await this.nodeCreatorSubItem(options.trigger).click();
		}
		if (options?.closeNDV) {
			await this.page.getByTestId('ndv-close-button').click();
		}
	}

	async deleteNodeByName(nodeName: string): Promise<void> {
		await this.nodeDeleteButton(nodeName).click();
	}

	/** Waits until the edits before this call are saved. The save can end before the call. */
	async waitForWorkflowSaved(): Promise<void> {
		await this.workflowSaves.waitForLatest();
	}

	/**
	 * Waits for the next save. Call it before the edit. Use `waitForWorkflowSaved` after an edit.
	 * @param options - Configuration options for waiting for save workflow completion.
	 * @param options.timeout - Timeout in milliseconds. Defaults to 5000ms: the 1500ms
	 * autosave debounce plus round-trip headroom, since CI runs one n8n instance for
	 * as many workers as there are cores.
	 */
	async waitForSaveWorkflowCompleted({ timeout = 5000 }: { timeout?: number } = {}) {
		return await this.page.waitForResponse(
			(response) =>
				response.url().includes('/rest/workflows') &&
				(response.request().method() === 'POST' || response.request().method() === 'PATCH'),
			{ timeout },
		);
	}

	getExecuteWorkflowButton(triggerNodeName?: string): Locator {
		const testId = triggerNodeName
			? `execute-workflow-button-${triggerNodeName}`
			: 'execute-workflow-button';
		return this.page.getByTestId(testId);
	}

	async clickExecuteWorkflowButton(triggerNodeName?: string): Promise<void> {
		if (triggerNodeName) {
			await this.nodeByName(triggerNodeName).hover();
		}
		await this.getExecuteWorkflowButton(triggerNodeName).click();
	}

	async openNode(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).dblclick();
	}

	/**
	 * Reads the test form URL (`/form-test/<id>`) shown in the open Form Trigger
	 * NDV. Open the node first (e.g. via {@link openNode}).
	 */
	async getTestFormUrl(): Promise<string> {
		const locator = this.page.getByText(/form-test\/[a-f0-9-]+/);
		await expect(locator).toHaveText(/form-test\/[a-f0-9-]+/);
		return (await locator.textContent()) ?? '';
	}

	getRenamePrompt(): Locator {
		return this.page.locator('.rename-prompt');
	}

	getRenameInput(): Locator {
		return this.getRenamePrompt().locator('input');
	}

	/**
	 * Get the names of all pinned nodes on the canvas.
	 * @returns An array of node names.
	 */
	async getPinnedNodeNames(): Promise<string[]> {
		const pinnedNodesLocator = this.page
			.getByTestId('canvas-node')
			.filter({ has: this.page.getByTestId('canvas-node-status-pinned') });

		const names: string[] = [];
		const count = await pinnedNodesLocator.count();

		for (let i = 0; i < count; i++) {
			const node = pinnedNodesLocator.nth(i);
			const name = await node.getAttribute('data-node-name');
			if (name) {
				names.push(name);
			}
		}

		return names;
	}

	async clickExecutionsTab(): Promise<void> {
		await this.page.getByRole('radio', { name: 'Executions' }).click();
	}

	async clickEditorTab(): Promise<void> {
		await this.page.getByRole('radio', { name: 'Editor' }).click();
	}

	async setWorkflowName(name: string): Promise<void> {
		// A folder page already shows an inline edit for the folder name.
		// A page-level preview click renames that folder.
		// The workflow name input then stays hidden.
		const nameField = this.page.getByTestId('workflow-name-input');
		const input = nameField.getByTestId('inline-edit-input');
		// A workflow id change cancels edit mode. Open the field again until the input stays visible.
		await expect(async () => {
			if (!(await input.isVisible())) {
				await nameField.getByTestId('inline-edit-preview').click({ timeout: 2_000 });
			}
			await expect(input).toBeVisible({ timeout: 1_000 });
		}).toPass({ timeout: 20_000 });
		await input.fill(name);
	}

	async saveNewWorkflow(name = 'Test Workflow'): Promise<void> {
		// Wait for the editor to initialize so autosave can observe the name change.
		await this.waitForCanvasReady();
		const saved = this.waitForSaveWorkflowCompleted();
		await this.setWorkflowName(name);
		await this.page
			.getByTestId('workflow-name-input')
			.getByTestId('inline-edit-input')
			.press('Enter');
		await saved;
	}

	/**
	 * Import a workflow from a fixture file
	 * @param fixtureKey - The key of the fixture file to import
	 * @param workflowName - The name of the workflow to import
	 * Naming the file causes the workflow to save so we don't need to click save
	 */
	async importWorkflow(fixtureKey: string, workflowName: string) {
		await this.clickByTestId('workflow-menu');

		const [fileChooser] = await Promise.all([
			this.page.waitForEvent('filechooser'),
			this.clickByTestId('workflow-menu-item-import-from-file'),
		]);
		await fileChooser.setFiles(resolveFromRoot('workflows', fixtureKey));

		await this.clickByTestId('inline-edit-preview');
		await this.fillByTestId('inline-edit-input', workflowName);
		await this.page.getByTestId('inline-edit-input').press('Enter');
	}

	// Import workflow actions
	async clickWorkflowMenu(): Promise<void> {
		await this.clickByTestId('workflow-menu');
	}

	async publishWorkflow(): Promise<void> {
		const responsePromise = this.page.waitForResponse(
			(response) =>
				response.url().includes('/rest/workflows/') &&
				response.url().includes('/activate') &&
				response.request().method() === 'POST',
		);

		await this.getOpenPublishModalButton().click();
		await this.getPublishButton().click();

		await responsePromise;
	}

	async openUnpublishModal(): Promise<void> {
		await this.clickByTestId('version-menu-button');
		await this.clickByTestId('version-menu-item-unpublish');
	}

	async openShareModal(): Promise<void> {
		await this.clickByTestId('workflow-menu');
		await this.clickByTestId('workflow-menu-item-share');
	}

	async clickZoomToFitButton(): Promise<void> {
		await this.clickByTestId('zoom-to-fit');
	}

	/**
	 * Get node issues for a specific node
	 */
	getNodeIssuesByName(nodeName: string) {
		return this.nodeByName(nodeName).getByTestId('node-issues');
	}

	async openDescriptionAndTagsModal(): Promise<void> {
		await this.clickByTestId('workflow-menu');
		await this.clickByTestId('workflow-menu-item-edit-description');
		await this.getWorkflowTagsDropdown().waitFor();
	}

	async clickCreateTagButton(): Promise<void> {
		await this.openDescriptionAndTagsModal();
		await this.openTagsDropdownInModal();
	}

	async openTagsDropdownInModal(): Promise<void> {
		await this.getWorkflowTagsDropdown().click();
	}

	async saveDescriptionAndTagsModal(): Promise<void> {
		const responsePromise = this.waitForSaveWorkflowCompleted();
		await this.clickByTestId('workflow-description-save-button');
		await responsePromise;
	}

	getTagPills(): Locator {
		return this.page.getByTestId('workflow-tags-dropdown').locator('.el-tag:not(.count-container)');
	}

	getWorkflowTagsDropdown(): Locator {
		return this.page.getByTestId('workflow-tags-dropdown');
	}

	getTagCloseButton(): Locator {
		return this.getWorkflowTagsDropdown().locator('.el-tag__close');
	}

	async typeInTagInput(text: string): Promise<void> {
		const input = this.page.getByTestId('workflow-tags-dropdown').locator('input').first();
		await input.fill(text);
		// Enter creates the tag only after the select highlights the create option
		await expect(this.getTagDropdownItems().filter({ hasText: text })).toContainClass('hover');
	}

	async openTagManagerModal(): Promise<void> {
		await this.clickCreateTagButton();
		await this.page.locator('.manage-tags').click();
	}

	async pressEnterToCreateTag(): Promise<void> {
		const responsePromise = this.waitForRestResponse('/rest/tags', 'POST');
		await this.page.keyboard.press('Enter');
		await responsePromise;
	}

	// Tag dropdown getters
	getVisibleDropdown(): Locator {
		return this.page.locator('.el-select-dropdown:visible');
	}

	getTagDropdownItems(): Locator {
		return this.getVisibleDropdown().locator('li');
	}

	getTagItemsInDropdown(): Locator {
		return this.getVisibleDropdown().locator('[data-test-id="tag"].tag');
	}

	getTagItemInDropdownByName(name: string): Locator {
		return this.getVisibleDropdown().locator(`[data-test-id="tag"].tag:has-text("${name}")`);
	}

	getSelectedTagItems(): Locator {
		return this.getVisibleDropdown().locator('[data-test-id="tag"].tag.selected');
	}

	getOpenPublishModalButton(): Locator {
		return this.page.getByTestId('workflow-open-publish-modal-button');
	}

	getPublishButton(): Locator {
		return this.page.getByTestId('workflow-publish-button');
	}

	getPublishedIndicator(): Locator {
		return this.page.getByRole('button', { name: 'Published' });
	}

	getLoadingMask(): Locator {
		return this.page.locator('.el-loading-mask');
	}

	getNodeViewLoader(): Locator {
		return this.page.getByTestId('node-view-loader');
	}

	getWorkflowIdFromUrl(): string {
		const url = new URL(this.page.url());
		const workflowId = url.pathname.split('/workflow/')[1]?.split('/')[0];
		if (!workflowId) throw new Error('Workflow ID not found in URL');
		return workflowId;
	}

	/**
	 * Get the "Set up template" button that appears when credential setup is incomplete
	 * @returns Locator for the setup workflow credentials button
	 */
	getSetupWorkflowCredentialsButton(): Locator {
		return this.page.getByRole('button', { name: 'Set up template' });
	}

	// Production Checklist methods
	getProductionChecklistMenuItem(): Locator {
		return this.page.getByTestId('workflow-menu-item-production-checklist');
	}

	async openProductionChecklist(): Promise<void> {
		await this.clickByTestId('workflow-menu');
		await this.getProductionChecklistMenuItem().click();
	}

	getProductionChecklistPopover(): Locator {
		return this.page.locator('[data-reka-popper-content-wrapper=""]').filter({ hasText: /./ });
	}

	getProductionChecklistActionItem(text?: string): Locator {
		const items = this.page.getByTestId('suggested-action-item');
		if (text) {
			return items.getByText(text);
		}
		return items;
	}

	async closeProductionChecklist(): Promise<void> {
		await this.clickByTestId('suggested-actions-close');
	}

	getProductionChecklistIgnoreAllButton(): Locator {
		return this.page.getByTestId('suggested-action-ignore-all');
	}

	async clickProductionChecklistIgnoreAll(): Promise<void> {
		await this.getProductionChecklistIgnoreAllButton().click();
	}

	async ignoreProductionChecklistAction(index = 0): Promise<void> {
		await this.getProductionChecklistActionItem().nth(index).getByTitle('Ignore').click();
	}

	/** Records whether the checklist shows at any time from the next page load on, also if it closes again. */
	async trackProductionChecklistOpens(): Promise<void> {
		await this.page.addInitScript(() => {
			const state = window as Window & { productionChecklistOpened?: boolean };
			state.productionChecklistOpened = false;
			new MutationObserver(() => {
				if (document.querySelector('[data-test-id="suggested-action-item"]')) {
					state.productionChecklistOpened = true;
				}
			}).observe(document, { childList: true, subtree: true });
		});
	}

	async wasProductionChecklistOpened(): Promise<boolean> {
		return await this.page.evaluate(
			() =>
				(window as Window & { productionChecklistOpened?: boolean }).productionChecklistOpened ===
				true,
		);
	}

	async waitForPublicationStatusResponse(): Promise<void> {
		await this.page.waitForResponse(
			(response) =>
				response.url().includes('/publication-status') && response.request().method() === 'GET',
		);
	}

	/** Reads the checklist's "first activated" date for a workflow from browser storage. */
	async getChecklistFirstActivatedAt(workflowId: string): Promise<number | undefined> {
		return await this.page.evaluate(
			async (id) =>
				await new Promise<number | undefined>((resolve) => {
					const request = indexedDB.open('n8n-local');
					request.onerror = () => resolve(undefined);
					request.onsuccess = () => {
						const db = request.result;
						try {
							const get = db.transaction('workflows', 'readonly').objectStore('workflows').get(id);
							get.onsuccess = () => {
								db.close();
								const value = (get.result as { value?: string } | undefined)?.value;
								resolve(
									value
										? (JSON.parse(value) as { firstActivatedAt?: number }).firstActivatedAt
										: undefined,
								);
							};
							get.onerror = () => {
								db.close();
								resolve(undefined);
							};
						} catch {
							db.close();
							resolve(undefined);
						}
					};
				}),
			workflowId,
		);
	}

	async confirmIgnoreAllForAllWorkflows(): Promise<void> {
		const messageBox = new MessageBox(this.page);
		await expect(messageBox.root).toBeVisible();
		await messageBox.buttonByText(/ignore for all workflows/i).click();
	}

	getErrorActionItem(): Locator {
		return this.getProductionChecklistActionItem('Set up error notifications');
	}

	getTimeSavedActionItem(): Locator {
		return this.getProductionChecklistActionItem('Track time saved');
	}

	getEvaluationsActionItem(): Locator {
		return this.getProductionChecklistActionItem('Test reliability of AI steps');
	}

	async duplicateNode(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).click({ button: 'right' });
		await this.clickContextMenuAction('duplicate');
	}

	nodeConnections(): Locator {
		return this.page.locator('[data-test-id="edge"]');
	}

	canvasNodePlusEndpointByName(nodeName: string): Locator {
		return this.page
			.locator(
				`[data-test-id="canvas-node-output-handle"][data-node-name="${nodeName}"] [data-test-id="canvas-handle-plus"]`,
			)
			.first();
	}

	nodeCreatorSearchBar(): Locator {
		return this.page.getByTestId('node-creator-search-bar');
	}

	nodeCreatorNodeItems(): Locator {
		return this.page.getByTestId('node-creator-item-name');
	}

	nodeCreatorNodeItem(name: string): Locator {
		return this.nodeCreatorNodeItems().getByText(name, { exact: true });
	}

	nodeCreatorActionItems(): Locator {
		return this.page.getByTestId('node-creator-action-item');
	}

	nodeCreatorCategoryItems(): Locator {
		return this.page.getByTestId('node-creator-category-item');
	}

	getFirstAction(): Locator {
		return this.page.locator('[data-keyboard-nav-type="action"]').first();
	}

	selectedNodes(): Locator {
		return this.page
			.locator('[data-test-id="canvas-node"]')
			.locator('xpath=..')
			.locator('.selected');
	}

	disabledNodes(): Locator {
		return this.page.locator('[data-canvas-node-render-type][class*="disabled"]');
	}

	nodeExecuteButton(nodeName: string): Locator {
		return this.nodeToolbar(nodeName).getByTestId('execute-node-button');
	}

	getArchivedTag(): Locator {
		return this.page.getByTestId('workflow-archived-tag');
	}

	getNodeCreatorPlusButton(): Locator {
		return this.page.getByTestId('node-creator-plus-button');
	}

	canvasPane(): Locator {
		return this.page.getByTestId('canvas-wrapper');
	}

	canvasBody(): Locator {
		return this.page.getByTestId('canvas');
	}

	getMinimap(): Locator {
		return this.page.getByTestId('canvas-minimap');
	}

	getBackgroundPatternDots(): Locator {
		return this.page.locator('.vue-flow__background pattern circle');
	}

	toggleFocusPanelButton(): Locator {
		return this.page.getByTestId('toggle-focus-panel-button');
	}

	stopExecutionButton(): Locator {
		return this.page.getByTestId('stop-execution-button');
	}

	// Actions

	/**
	 * Wait for the workflow canvas to finish loading and become interactive.
	 *
	 * While the editor loads, `LoadingView` renders a full-screen overlay
	 * (`node-view-loader`) on top of the canvas. The canvas controls (e.g.
	 * zoom-to-fit) are already in the DOM and report as stable, but the overlay
	 * intercepts pointer events, so clicking before it clears hangs until the
	 * action times out. Always wait for the canvas to be ready before
	 * interacting with it after a navigation.
	 */
	async waitForCanvasReady(): Promise<void> {
		await expect(this.canvasPane()).toBeVisible({ timeout: 30_000 });
		await expect(this.getNodeViewLoader()).toBeHidden();
		await expect(this.getLoadingMask()).toBeHidden();
	}

	async waitForBlankCanvasReady(): Promise<void> {
		await this.waitForCanvasReady();
		// A blank canvas shows the AI choice prompt when AI Builder is enabled,
		// otherwise the default add-first-step button. Accept either so this works
		// in both environments.
		await expect(this.getChoicePrompt().or(this.getCanvasPlusButton())).toBeVisible();
	}

	async addInitialNodeToCanvas(nodeName: string): Promise<void> {
		await this.clickCanvasPlusButton();
		await this.fillNodeCreatorSearchBar(nodeName);
		await this.clickNodeCreatorItemName(nodeName);
	}

	async clickNodePlusEndpoint(nodeName: string): Promise<void> {
		await this.canvasNodePlusEndpointByName(nodeName).click();
	}

	async executeNode(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).hover();
		const button = this.nodeExecuteButton(nodeName);
		await expect(button).toBeVisible();
		await button.click();
	}

	async selectAll(): Promise<void> {
		// Establish proper selection context first
		await this.getCanvasNodes().first().click();
		await this.page.keyboard.press('ControlOrMeta+a');
	}

	async copyNodes(): Promise<void> {
		await this.page.keyboard.press('ControlOrMeta+c');
	}

	async deselectAll(): Promise<void> {
		await this.canvasPane().click({ position: { x: 10, y: 10 } });
	}

	// Connection helpers
	connectionBetweenNodes(sourceNodeName: string, targetNodeName: string): Locator {
		return this.page.locator(
			`[data-test-id="edge"][data-source-node-name="${sourceNodeName}"][data-target-node-name="${targetNodeName}"]`,
		);
	}

	connectionToolbarBetweenNodes(sourceNodeName: string, targetNodeName: string): Locator {
		return this.page.locator(
			`[data-test-id="edge-label"][data-source-node-name="${sourceNodeName}"][data-target-node-name="${targetNodeName}"] [data-test-id="canvas-edge-toolbar"]`,
		);
	}

	getAddConnectionButtonBetweenNodes(sourceNodeName: string, targetNodeName: string): Locator {
		return this.connectionToolbarBetweenNodes(sourceNodeName, targetNodeName).getByTestId(
			'add-connection-button',
		);
	}

	// Canvas action helpers
	async addNodeBetweenNodes(
		sourceNodeName: string,
		targetNodeName: string,
		newNodeName: string,
	): Promise<void> {
		const specificConnection = this.connectionBetweenNodes(sourceNodeName, targetNodeName);
		// eslint-disable-next-line playwright/no-force-option
		await specificConnection.hover({ force: true });

		const addNodeButton = this.connectionToolbarBetweenNodes(
			sourceNodeName,
			targetNodeName,
		).getByTestId('add-connection-button');

		await addNodeButton.click();
		await this.fillNodeCreatorSearchBar(newNodeName);
		await this.clickNodeCreatorItemName(newNodeName);
		await this.page.keyboard.press('Escape');
	}

	async deleteConnectionBetweenNodes(
		sourceNodeName: string,
		targetNodeName: string,
	): Promise<void> {
		const specificConnection = this.connectionBetweenNodes(sourceNodeName, targetNodeName);
		// eslint-disable-next-line playwright/no-force-option
		await specificConnection.hover({ force: true });

		const deleteButton = this.connectionToolbarBetweenNodes(
			sourceNodeName,
			targetNodeName,
		).getByTestId('delete-connection-button');

		await deleteButton.click();
	}

	async navigateNodesWithArrows(direction: 'left' | 'right' | 'up' | 'down'): Promise<void> {
		const keyMap = {
			left: 'ArrowLeft',
			right: 'ArrowRight',
			up: 'ArrowUp',
			down: 'ArrowDown',
		};
		await this.canvasPane().focus();
		await this.page.keyboard.press(keyMap[direction]);
	}

	async extendSelectionWithArrows(direction: 'left' | 'right' | 'up' | 'down'): Promise<void> {
		const keyMap = {
			left: 'Shift+ArrowLeft',
			right: 'Shift+ArrowRight',
			up: 'Shift+ArrowUp',
			down: 'Shift+ArrowDown',
		};
		await this.canvasPane().focus();
		await this.page.keyboard.press(keyMap[direction]);
	}

	async openNewWorkflow() {
		await this.page.goto(ROUTES.NEW_WORKFLOW_PAGE);
	}

	getRagCalloutTip(): Locator {
		return this.page.getByText('Tip: Get a feel for vector stores in n8n with our');
	}

	getRagTemplateLink(): Locator {
		return this.page.getByText('RAG starter template');
	}

	async clickRagTemplateLink(): Promise<void> {
		await this.getRagTemplateLink().click();
	}

	async rightClickNode(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).click({ button: 'right' });
	}

	async rightClickCanvas(): Promise<void> {
		await this.canvasBody().click({ button: 'right' });
	}

	getNodeMenuItem(itemId: string): Locator {
		return this.page.getByTestId(`canvas-node-menu-item-${itemId}`);
	}

	getContextMenuItem(itemId: string): Locator {
		return this.page.getByTestId(`context-menu-item-${itemId}`);
	}

	async clickContextMenuAction(actionId: string): Promise<void> {
		await this.getContextMenuItem(actionId).click();
	}

	async executeNodeFromContextMenu(nodeName: string): Promise<void> {
		await this.rightClickNode(nodeName);
		await this.clickContextMenuAction('execute');
	}

	clearExecutionDataButton(): Locator {
		return this.page.getByTestId('clear-execution-data-button');
	}

	async clearExecutionData(): Promise<void> {
		await this.clearExecutionDataButton().click();
	}

	getManualChatModal(): Locator {
		return this.manualChat.get();
	}

	getManualChatInput(): Locator {
		return this.manualChat.getInput();
	}

	getManualChatMessages(): Locator {
		return this.manualChat.getMessages();
	}

	getManualChatLatestBotMessage(): Locator {
		return this.manualChat.getLatestBotMessage();
	}

	getWaitingNodes(): Locator {
		return this.page.locator('[data-test-id="canvas-node"].waiting');
	}

	/**
	 * Get all currently selected nodes on the canvas
	 */
	getSelectedNodes() {
		return this.page.locator('[data-test-id="canvas-node"].selected');
	}

	// Disable node via context menu
	async disableNodeFromContextMenu(nodeName: string): Promise<void> {
		await this.rightClickNode(nodeName);
		await this.page
			.getByTestId('context-menu')
			.getByTestId('context-menu-item-toggle_activation')
			.click();
	}

	/**
	 * Toggle node enabled/disabled state using keyboard shortcut
	 * @param nodeName - The name of the node to toggle
	 */
	async toggleNodeEnabled(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).click();
		await this.page.keyboard.press('d');
	}

	// Chat open/close buttons (manual chat)
	async clickManualChatButton(): Promise<void> {
		await this.page.getByTestId('workflow-chat-button').click();
		await this.getManualChatModal().waitFor({ state: 'visible' });
	}

	async closeManualChatModal(): Promise<void> {
		// Same toggle button closes the chat
		await this.page.getByTestId('workflow-chat-button').click();
	}

	getOpenChatButton(): Locator {
		return this.page.getByRole('button', { name: 'Open chat' });
	}

	getHideChatButton(): Locator {
		return this.page.getByRole('button', { name: 'Hide chat' });
	}

	getChatPanel(): Locator {
		return this.manualChat.get();
	}

	getNodeInputHandleByType(nodeName: string, endpointType: string): Locator {
		return this.page.locator(
			`[data-test-id="canvas-node-input-handle"][data-connection-type="${endpointType}"][data-node-name="${nodeName}"]`,
		);
	}

	// Input plus endpoints (to add supplemental nodes to parent inputs)
	getInputPlusEndpointByType(nodeName: string, endpointType: string) {
		return this.getNodeInputHandleByType(nodeName, endpointType)
			.getByTestId('canvas-handle-plus')
			.first();
	}

	// Generic supplemental node addition, then wrappers for specific types
	async addSupplementalNodeToParent(
		childNodeName: string,
		endpointType:
			| 'main'
			| 'ai_chain'
			| 'ai_document'
			| 'ai_embedding'
			| 'ai_languageModel'
			| 'ai_memory'
			| 'ai_outputParser'
			| 'ai_tool'
			| 'ai_retriever'
			| 'ai_textSplitter'
			| 'ai_vectorRetriever'
			| 'ai_vectorStore',
		parentNodeName: string,
		{
			closeNDV = false,
			exactMatch = false,
			subcategory,
			exactSubcategory = false,
		}: {
			closeNDV?: boolean;
			exactMatch?: boolean;
			subcategory?: string;
			exactSubcategory?: boolean;
		} = {},
	): Promise<void> {
		await this.getInputPlusEndpointByType(parentNodeName, endpointType).click();

		if (subcategory) {
			await this.nodeCreator.navigateToSubcategory(subcategory, { exact: exactSubcategory });

			if (await this.nodeCreatorSearchBar().isVisible()) {
				await this.fillNodeCreatorSearchBar(childNodeName);
			}
		}

		if (exactMatch) {
			await this.nodeCreatorNodeItems().getByText(childNodeName, { exact: true }).click();
		} else {
			await this.nodeCreatorNodeItems().filter({ hasText: childNodeName }).first().click();
		}

		if (closeNDV) {
			await this.page.keyboard.press('Escape');
		}
	}

	async openExecutions() {
		await this.page.getByTestId('radio-button-executions').click();
	}

	getZoomInButton(): Locator {
		return this.page.getByTestId('zoom-in-button');
	}

	async clickZoomInButton(): Promise<void> {
		await this.clickByTestId('zoom-in-button');
	}

	async clickZoomOutButton(): Promise<void> {
		await this.clickByTestId('zoom-out-button');
	}

	/**
	 * Get the current zoom level of the canvas
	 * @returns The current zoom/scale factor as a number
	 */
	async getCanvasZoomLevel(): Promise<number> {
		return await this.page.evaluate(() => {
			const canvasViewport = document.querySelector('.vue-flow__viewport');
			if (canvasViewport) {
				const transform = window.getComputedStyle(canvasViewport).transform;
				if (transform && transform !== 'none') {
					const matrix = transform.match(/matrix\(([^)]+)\)/);
					if (matrix) {
						const values = matrix[1].split(',').map((v) => v.trim());
						return parseFloat(values[0]); // First value is scaleX
					}
				}
			}

			// Fallback: return default zoom level
			return 1.0;
		});
	}

	/**
	 * Wait for the canvas viewport transform (zoom/pan) to stop changing.
	 * After a route change the editor runs an animated fit-to-view. Sparse
	 * expect.poll sampling can catch two equal values in the pre-animation window
	 * and report "settled" before the animation starts; this checks every frame
	 * inside the page so it can't miss the in-flight transition.
	 */
	async waitForCanvasZoomSettled(stableFrames = 5): Promise<void> {
		await this.page.waitForFunction(
			(needed) => {
				const el = document.querySelector('.vue-flow__viewport');
				if (!el) return false;
				const transform = getComputedStyle(el).transform;
				const w = window as unknown as { n8nZoomSettle?: { last: string; count: number } };
				const state = (w.n8nZoomSettle ??= { last: '', count: 0 });
				if (transform === state.last) {
					state.count += 1;
				} else {
					state.last = transform;
					state.count = 0;
				}
				if (state.count >= needed) {
					delete w.n8nZoomSettle;
					return true;
				}
				return false;
			},
			stableFrames,
			{ polling: 'raf', timeout: 10_000 },
		);
	}

	waitingForTriggerEvent() {
		return this.getExecuteWorkflowButton().getByText('Waiting for trigger event');
	}

	getNodeSuccessStatusIndicator(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('canvas-node-status-success');
	}

	getNodeWarningStatusIndicator(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('canvas-node-status-warning');
	}

	getNodePinnedStatusIndicator(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('canvas-node-status-pinned');
	}

	getNodeDeprecatedStatusIndicator(nodeName: string): Locator {
		return this.nodeByName(nodeName).getByTestId('canvas-node-status-deprecated');
	}

	getNodeRunningStatusIndicator(nodeName: string): Locator {
		return this.page.locator(
			`[data-test-id="canvas-node"][data-node-name="${nodeName}"].running, [data-test-id="canvas-node"][data-node-name="${nodeName}"].waiting`,
		);
	}

	getSuccessEdges(): Locator {
		return this.page.locator('[data-edge-status="success"]');
	}

	getAllNodeSuccessIndicators(): Locator {
		return this.page.getByTestId('canvas-node-status-success');
	}

	/**
	 * Nodes that show either a success OR a pinned indicator after execution.
	 * The two test IDs are mutually exclusive in `CanvasNodeStatusIcons` (pinned
	 * wins), so the combined count equals "nodes traversed during execution".
	 */
	getAllNodeExecutedIndicators(): Locator {
		return this.page.locator(
			'[data-test-id="canvas-node-status-success"], [data-test-id="canvas-node-status-pinned"]',
		);
	}

	getCanvasHandlePlusWrapperByName(nodeName: string): Locator {
		return this.page
			.locator(
				`[data-test-id="canvas-node-output-handle"][data-node-name="${nodeName}"] [data-test-id="canvas-handle-plus-wrapper"]`,
			)
			.first();
	}

	stopExecutionWaitingForWebhookButton(): Locator {
		return this.page.getByTestId('stop-execution-waiting-for-webhook-button');
	}

	getExecuteWorkflowButtonSpinner(): Locator {
		return this.getExecuteWorkflowButton().locator('.n8n-spinner');
	}

	getCanvasPlusButton(): Locator {
		return this.page.getByTestId('canvas-plus-button');
	}

	async hitUndo(): Promise<void> {
		await this.page.keyboard.press('ControlOrMeta+z');
		// Wait for canvas to redraw after undo
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await this.page.waitForTimeout(100);
	}

	async hitRedo(): Promise<void> {
		await this.page.keyboard.press('ControlOrMeta+Shift+z');
		// Wait for canvas to redraw after redo
		// eslint-disable-next-line playwright/no-wait-for-timeout
		await this.page.waitForTimeout(100);
	}

	async hitExecuteWorkflow(): Promise<void> {
		await this.page.keyboard.press('ControlOrMeta+Enter');
	}

	async getNodePosition(nodeName: string): Promise<{ x: number; y: number }> {
		const { x, y } = await this.getNodeBoundingBox(nodeName);
		return { x, y };
	}

	async getNodeBoundingBox(
		nodeName: string,
	): Promise<{ x: number; y: number; width: number; height: number }> {
		const boundingBox = await this.nodeByName(nodeName).boundingBox();
		if (!boundingBox) throw new Error(`Node ${nodeName} not found or not visible`);
		return boundingBox;
	}

	async dragNodeToRelativePosition(
		nodeName: string,
		deltaX: number,
		deltaY: number,
	): Promise<void> {
		const node = this.nodeByName(nodeName);
		const currentBox = await node.boundingBox();
		if (!currentBox) throw new Error(`Node ${nodeName} not found`);

		// Calculate center of node for drag start
		const startX = currentBox.x + currentBox.width / 2;
		const startY = currentBox.y + currentBox.height / 2;

		// Use mouse events for precise control
		await this.page.mouse.move(startX, startY);
		await this.page.mouse.down();
		await this.page.mouse.move(startX + deltaX, startY + deltaY, { steps: 10 });
		await this.page.mouse.up();
	}

	async deleteNodeFromContextMenu(nodeName: string): Promise<void> {
		await this.nodeByName(nodeName).click({ button: 'right' });
		await this.clickContextMenuAction('delete');
	}

	async hitDeleteAllNodes(): Promise<void> {
		await this.selectAll();
		await this.page.keyboard.press('Backspace');
	}

	getNodeInputHandles(nodeName: string): Locator {
		return this.page.locator(
			`[data-test-id="canvas-node-input-handle"][data-node-name="${nodeName}"]`,
		);
	}

	getNodeOutputHandle(nodeName: string, outputIndex = 0): Locator {
		return this.page.locator(
			`[data-test-id="canvas-node-output-handle"][data-node-name="${nodeName}"][data-index="${outputIndex}"]`,
		);
	}

	getNodeInputHandle(nodeName: string, inputIndex = 0): Locator {
		return this.page.locator(
			`[data-test-id="canvas-node-input-handle"][data-node-name="${nodeName}"][data-index="${inputIndex}"]`,
		);
	}

	async connectNodesByDrag(
		sourceNode: string,
		targetNode: string,
		sourceIndex = 0,
		targetIndex = 0,
	): Promise<void> {
		const outputHandle = this.getNodeOutputHandle(sourceNode, sourceIndex);
		const inputHandle = this.getNodeInputHandle(targetNode, targetIndex);
		await outputHandle.dragTo(inputHandle);
	}

	/**
	 * Drop a node onto the canvas using Playwright's `locator.drop()` API.
	 *
	 * Dispatches a synthetic drop with a real DataTransfer carrying the
	 * `nodesAndConnections` payload that `NodeView.onDragAndDrop` consumes.
	 * Skips the NodeCreator dragstart path entirely, so tests that only care
	 * about the resulting canvas state stay fast and deterministic.
	 */
	async dropNodeOnCanvas(
		nodeType: string,
		position: { x: number; y: number } = { x: 400, y: 400 },
	): Promise<void> {
		const payload = JSON.stringify({
			nodes: [{ type: nodeType, openDetail: false }],
			connections: [],
		});
		await this.canvasPane()
			.locator('.vue-flow')
			.drop({ data: { nodesAndConnections: payload } }, { position });
	}

	getConnectionLabelBetweenNodes(sourceNode: string, targetNode: string): Locator {
		return this.page.locator(
			`[data-test-id="edge-label"][data-source-node-name="${sourceNode}"][data-target-node-name="${targetNode}"]`,
		);
	}

	getWorkflowName(): Locator {
		return this.page.getByTestId('workflow-name-input');
	}

	getTidyUpButton(): Locator {
		return this.page.getByTestId('tidy-up-button');
	}

	async clickTidyUpButton(): Promise<void> {
		await this.getTidyUpButton().click();
	}

	async duplicateSelectedNodes(): Promise<void> {
		await this.page.keyboard.press('ControlOrMeta+d');
	}

	async nudgeSelectedNodes(
		direction: 'left' | 'right' | 'up' | 'down',
		repeats = 1,
	): Promise<void> {
		const keyMap = {
			left: 'ArrowLeft',
			right: 'ArrowRight',
			up: 'ArrowUp',
			down: 'ArrowDown',
		};
		for (let press = 0; press < repeats; press++) {
			await this.page.keyboard.press(keyMap[direction]);
		}
	}

	async panBy(deltaX: number, deltaY: number): Promise<void> {
		const pane = this.canvasPane();
		const box = await pane.boundingBox();
		if (!box) throw new Error('Canvas pane not visible');
		const startX = box.x + box.width / 2;
		const startY = box.y + box.height / 2;
		await this.page.mouse.move(startX, startY);
		await this.page.mouse.down({ button: 'middle' });
		await this.page.mouse.move(startX + deltaX, startY + deltaY, { steps: 20 });
		await this.page.mouse.up({ button: 'middle' });
	}

	// Workflow History methods
	getWorkflowHistoryCloseButton(): Locator {
		return this.page.getByTestId('workflow-history-close-button');
	}

	async openWorkflowHistory(): Promise<void> {
		await this.clickByTestId('workflow-menu');
		await this.clickByTestId('workflow-menu-item-version-history');
		await this.page.waitForURL(/\/history(?:\/|$)/);
		await expect(this.getWorkflowHistoryCloseButton()).toBeVisible();
		// The history list loads asynchronously. Wait for it to settle so a later
		// close click is not dropped by the re-render when loading finishes.
		await expect(this.page.getByTestId('workflow-history-list-item').first()).toBeVisible();
	}

	async closeWorkflowHistory(): Promise<void> {
		await this.getWorkflowHistoryCloseButton().click();
		// Don't wait on the URL here (as openWorkflowHistory does): this close is a
		// client-side route change and waitForURL races the SPA router. Wait on the
		// editor UI instead.
		await expect(this.getWorkflowHistoryCloseButton()).toBeHidden();
		await expect(this.page.getByTestId('workflow-menu')).toBeVisible();
	}

	// Canvas node groups (selection toolbar + group overlay)
	readonly selectionToolbar = {
		root: () => this.page.getByTestId('canvas-selection-toolbar'),
		groupButton: () => this.page.getByTestId('canvas-selection-toolbar-group'),
		extractSubWorkflowButton: () => this.page.getByTestId('canvas-selection-toolbar-extract'),
	};

	getNodeGroupHeader(title: string): Locator {
		return this.getNodeGroupByTitle(title).getByTestId('canvas-node-group-header');
	}

	groupUngroupButton(title: string): Locator {
		return this.getNodeGroupByTitle(title).getByTestId('canvas-node-group-ungroup');
	}

	getNodeGroups(): Locator {
		return this.page.getByTestId('canvas-node-group');
	}

	getNodeGroupByTitle(title: string): Locator {
		return this.getNodeGroups().filter({
			has: this.page.getByTestId('canvas-node-group-title').getByText(title, { exact: true }),
		});
	}

	getNodeGroupTitle(title: string): Locator {
		return this.getNodeGroupByTitle(title).getByTestId('canvas-node-group-title');
	}

	async getNodeGroupBoundingBox(
		title: string,
	): Promise<{ x: number; y: number; width: number; height: number }> {
		const box = await this.getNodeGroupByTitle(title).boundingBox();
		if (!box) throw new Error(`Node group with title "${title}" not found or not visible`);
		return box;
	}

	async dragNodeGroupFromTitleBar(title: string, deltaX: number, deltaY: number): Promise<void> {
		const header = await this.getNodeGroupHeader(title).boundingBox();
		const name = await this.getNodeGroupTitle(title).boundingBox();
		if (!header || !name) throw new Error(`Node group "${title}" not found or not visible`);

		// Grab the empty draggable space between the name and the header's right edge
		const startX = (name.x + name.width + header.x + header.width) / 2;
		const startY = header.y + header.height / 2;

		await this.page.mouse.move(startX, startY);
		await this.page.mouse.down();
		await this.page.mouse.move(startX + deltaX, startY + deltaY, { steps: 10 });
		await this.page.mouse.up();
	}

	async editNodeGroupTitle(oldTitle: string, newTitle: string, commit: 'enter' | 'blur' = 'enter') {
		const group = await this.lockNodeGroupByTitle(oldTitle);
		// Scope to the title: an expanded group also renders a description inline edit.
		const title = group.getByTestId('canvas-node-group-title');
		await title.getByTestId('inline-edit-preview').click();
		const input = title.getByTestId('inline-edit-input');
		await input.fill(newTitle);
		if (commit === 'enter') {
			await input.press('Enter');
		} else {
			await this.canvasPane().click({ position: { x: 5, y: 5 } });
		}
	}

	async cancelNodeGroupTitleEdit(title: string) {
		const group = await this.lockNodeGroupByTitle(title);
		const titleEl = group.getByTestId('canvas-node-group-title');
		await titleEl.getByTestId('inline-edit-preview').click();
		const input = titleEl.getByTestId('inline-edit-input');
		await input.fill('temporary');
		await input.press('Escape');
	}

	// Resolve a node group to a locator keyed by data-group-id so it stays
	// stable even when the title text changes during edit mode.
	private async lockNodeGroupByTitle(title: string): Promise<Locator> {
		const groupId = await this.getNodeGroupByTitle(title).getAttribute('data-group-id');
		if (!groupId) throw new Error(`Node group with title "${title}" not found`);
		return this.page.locator(`[data-test-id="canvas-node-group"][data-group-id="${groupId}"]`);
	}

	groupToggleButton(title: string): Locator {
		return this.getNodeGroupByTitle(title).getByTestId('canvas-node-group-toggle');
	}

	getNodeGroupFrame(title: string): Locator {
		return this.getNodeGroupByTitle(title).getByTestId('canvas-node-group-frame');
	}

	async getNodeGroupFrameBoundingBox(
		title: string,
	): Promise<{ x: number; y: number; width: number; height: number }> {
		const box = await this.getNodeGroupFrame(title).boundingBox();
		if (!box) throw new Error(`Node group frame for "${title}" not found or not visible`);
		return box;
	}

	async toggleNodeGroup(title: string) {
		await this.groupToggleButton(title).click();
	}

	async selectNodes(nodeNames: string[]): Promise<void> {
		if (nodeNames.length === 0) return;
		await this.nodeByName(nodeNames[0]).click();
		for (const name of nodeNames.slice(1)) {
			await this.nodeByName(name).click({ modifiers: ['ControlOrMeta'] });
		}
	}
}
