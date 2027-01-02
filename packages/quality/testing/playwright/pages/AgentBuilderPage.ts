import type { Locator, Page } from '@playwright/test';

import { BasePage } from './BasePage';
import { ResourceLocator } from './components/ResourceLocator';

export class AgentBuilderPage extends BasePage {
	readonly toolResourceLocator = new ResourceLocator(this.getToolModal());

	constructor(page: Page) {
		super(page);
	}

	async goto(
		projectId: string,
		agentId: string,
		options?: { openPreview?: boolean },
	): Promise<void> {
		const query = options?.openPreview ? '?openPreview=true' : '';
		await this.page.goto(`/projects/${projectId}/agents/${agentId}${query}`);
	}

	async openAssistantIfClosed(): Promise<void> {
		const button = this.page.locator('[data-testid="agent-builder-instance-ai-btn"]');
		if (await button.isVisible()) await button.click();
	}

	getHeaderTestButton(): Locator {
		return this.page.locator('[data-testid="agent-header-preview-btn"]');
	}

	getTriggersTestButton(): Locator {
		return this.page.locator('[data-testid="agent-triggers-preview-chat-button"]');
	}

	getSuggestedChatTrigger(): Locator {
		return this.page
			.locator('[data-testid="agent-triggers-channel"]')
			.filter({ hasText: 'Suggested' });
	}

	async getChatTriggerTextOffset(): Promise<number> {
		return await this.getSuggestedChatTrigger().evaluate(async (row) => {
			await document.fonts.ready;
			// Measure the text itself. The row can stretch its child elements to the same height.
			const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
			const range = document.createRange();
			const centers: number[] = [];
			while (walker.nextNode()) {
				if (!walker.currentNode.textContent?.trim()) continue;
				range.selectNodeContents(walker.currentNode);
				const { y, height } = range.getBoundingClientRect();
				centers.push(y + height / 2);
			}
			return Math.max(...centers) - Math.min(...centers);
		});
	}

	async hoverTestButtonWarning(button: Locator): Promise<void> {
		await button.hover();
	}

	getPreviewWorkingWarning(): Locator {
		return this.page
			.getByTestId('tooltip-content')
			.filter({ hasText: 'Wait for the Assistant to finish working' });
	}

	getBuilderContainer(): Locator {
		return this.page.locator('[data-testid="agent-builder-container"]');
	}

	getPreviewDock(): Locator {
		return this.page.locator('[data-testid="agent-preview-dock"]');
	}

	getAssistantChat(): Locator {
		return this.page.locator('[data-testid="agent-ai-chat-panel"]');
	}

	getOpenFullAssistantButton(): Locator {
		return this.getAssistantChat().getByTestId('instance-ai-embed-open-full');
	}

	getConfiguration(): Locator {
		return this.page.locator('[data-testid="agent-builder-editor-column"]');
	}

	private getToolModal(): Locator {
		return this.page.locator('[data-testid="agent-tools-connection-modal"]');
	}

	async openToolConfig(toolName: string): Promise<void> {
		await this.getConfiguration().locator('[data-testid="agent-capabilities-add-tool"]').click();
		const modal = this.getToolModal();
		await modal.getByTestId('tools-connection-search').fill(toolName);
		await modal
			.getByTestId('tools-connection-row-main')
			.filter({ has: this.page.getByText(toolName, { exact: true }) })
			.click();
	}

	getToolParameterSelect(name: string): Locator {
		return this.getToolModal().getByTestId(`parameter-input-${name}`).getByRole('combobox');
	}

	getToolResourceOption(name: string): Locator {
		return this.toolResourceLocator.getItems().getByText(name, { exact: true });
	}

	getToolMappingField(name: string): Locator {
		return this.getToolModal()
			.getByTestId('mapping-fields-container')
			.getByText(name, { exact: true });
	}

	async getConfigurationWidthRatio(): Promise<number> {
		const layout = await this.getLayout().boundingBox();
		const configuration = await this.getConfiguration().boundingBox();
		if (!layout || !configuration) throw new Error('The builder panels are not visible');
		return configuration.width / layout.width;
	}

	getPreviewLink(name: string): Locator {
		return this.page.getByRole('link', { name, exact: true });
	}

	getComposer(mode: 'build' | 'test'): Locator {
		const panel = mode === 'build' ? this.getAssistantChat() : this.getPreviewDock();
		return panel
			.locator('[data-testid="chat-input"], [data-test-id="instance-ai-composer"]')
			.locator('textarea, [contenteditable][aria-multiline="true"]');
	}

	async getBuildDraft(): Promise<string> {
		return await this.getComposer('build').evaluate((element) =>
			element instanceof HTMLTextAreaElement ? element.value : (element.textContent ?? ''),
		);
	}

	getBuildAgentAttachment(): Locator {
		return this.getAssistantChat().getByTestId('instance-ai-handoff-context-chip');
	}

	getOpenChatButton(): Locator {
		return this.page.locator('[data-testid="agent-builder-show-chat"]');
	}

	getCloseChatButton(mode: 'build' | 'test'): Locator {
		return mode === 'build'
			? this.getAssistantChat().getByTestId('instance-ai-embed-close')
			: this.getPreviewDock().locator('[data-testid="agent-preview-close-btn"]');
	}

	getLayout(): Locator {
		return this.page.locator('[data-testid="agent-builder-layout"]');
	}

	getChatResizeHandle(): Locator {
		return this.page.locator('[data-testid="agent-ai-dock"] [data-dir="right"]');
	}

	async resizeConfiguration(width: number): Promise<void> {
		const handle = await this.getChatResizeHandle().boundingBox();
		const configuration = await this.getConfiguration().boundingBox();
		if (!handle || !configuration) throw new Error('The builder panels are not visible');

		const x = handle.x + handle.width / 2;
		const y = handle.y + handle.height / 2;
		await this.page.mouse.move(x, y);
		await this.page.mouse.down();
		await this.page.mouse.move(x + configuration.width - width, y, { steps: 10 });
		await this.page.mouse.up();
	}

	getPreviewMoreButton(): Locator {
		return this.getPreviewDock().locator('[data-testid="agent-preview-more-btn"]');
	}

	getFullWidthMenuItem(): Locator {
		return this.page.getByRole('menuitemcheckbox', { name: 'Full width' });
	}

	async getPreviewWidthDifference(): Promise<number> {
		const builderBounds = await this.getBuilderContainer().boundingBox();
		const dockBounds = await this.getPreviewDock().boundingBox();
		if (!builderBounds || !dockBounds) throw new Error('The preview layout is not visible');
		return Math.abs(builderBounds.width - dockBounds.width);
	}

	getHeader(): Locator {
		// The agents feature uses `data-testid`, not the `data-test-id` attribute
		// configured for `getByTestId`, so target the attribute directly.
		return this.page.locator('[data-testid="agent-builder-header"]');
	}

	getCollaborationBanner(): Locator {
		return this.page.getByTestId('agent-collaboration-banner');
	}

	getCollaborationTakeOverButton(): Locator {
		return this.page.getByTestId('agent-collaboration-take-over');
	}

	/** Triggers a config edit by changing the agent name, which acquires the
	 * write lock under the lazy-acquisition pattern. */
	async editAgentName(name: string): Promise<void> {
		const edit = this.page.locator('[data-testid="agent-name-inline-edit"]');
		await edit.click();
		await edit.locator('input, textarea').fill(name);
		// Blur to trigger the update event
		await edit.locator('input, textarea').press('Enter');
	}
}
