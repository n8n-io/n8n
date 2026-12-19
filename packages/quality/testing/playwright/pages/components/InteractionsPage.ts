import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

import { BasePage } from '../BasePage';

export class InteractionsPage extends BasePage {
	constructor(page: Page) {
		super(page);
	}

	getMappingPreview() {
		return this.page.locator('[data-drag-preview="mapping"] > *');
	}

	async getMappingTextEnd(field: Locator, lastLine: string) {
		return await field.evaluate(async (input, text) => {
			await document.fonts.ready;
			const style = getComputedStyle(input);
			const context = document.createElement('canvas').getContext('2d')!;
			context.font = style.font;
			const rect = input.getBoundingClientRect();
			// At the bottom of a scrolled textarea, the last line ends above the padding.
			const lineCenter =
				input instanceof HTMLTextAreaElement
					? rect.bottom - parseFloat(style.paddingBottom) - parseFloat(style.lineHeight) / 2
					: rect.top + rect.height / 2;
			return {
				x: rect.left + parseFloat(style.paddingLeft) + context.measureText(text).width,
				lineCenter,
				overflow: input.scrollHeight - input.clientHeight,
			};
		}, lastLine);
	}

	async precisionDragToTarget(
		sourceLocator: Locator,
		targetLocator: Locator,
		position: 'top' | 'center' | 'bottom' | 'leading' = 'bottom',
	): Promise<void> {
		await expect(sourceLocator).toBeVisible();
		await expect(targetLocator).toBeVisible();

		const targetBox = await targetLocator.boundingBox();
		if (!targetBox) {
			throw new Error('Could not get bounding box for target element');
		}

		let dropPosition: { x: number; y: number };
		switch (position) {
			case 'top':
				dropPosition = { x: targetBox.x + targetBox.width / 2, y: targetBox.y + 2 };
				break;
			case 'leading':
				// A centered drop sits past a short expression. The editor then inserts at the end.
				dropPosition = { x: targetBox.x + 8, y: targetBox.y + 8 };
				break;
			case 'center':
				dropPosition = {
					x: targetBox.x + targetBox.width / 2,
					y: targetBox.y + targetBox.height / 2,
				};
				break;
			case 'bottom':
				dropPosition = {
					x: targetBox.x + targetBox.width / 2,
					y: targetBox.y + targetBox.height - 2,
				};
				break;
		}

		await sourceLocator.hover();
		await this.page.mouse.down();
		await this.page.mouse.move(dropPosition.x, dropPosition.y);
		await this.page.mouse.up();
	}
}
