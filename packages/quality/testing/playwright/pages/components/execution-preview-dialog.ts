import type { Locator, Page } from '@playwright/test';

export class ExecutionPreviewDialog {
	constructor(private readonly page: Page) {}

	get container(): Locator {
		return this.page.getByTestId('execution-preview-dialog');
	}

	getNodeByName(nodeName: string): Locator {
		return this.container.locator(`[data-test-id="canvas-node"][data-node-name="${nodeName}"]`);
	}
}
