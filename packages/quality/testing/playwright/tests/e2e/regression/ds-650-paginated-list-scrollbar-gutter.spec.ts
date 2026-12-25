import type { Locator } from '@playwright/test';
import { nanoid } from 'nanoid';

import { test, expect } from '../../../fixtures/base';

interface ListScrollMetrics {
	scrollHeight: number;
	clientHeight: number;
	gutterWidth: number;
	leftInset: number;
	rightInset: number;
}

/**
 * Measures vertical overflow state, reserved scrollbar gutter width,
 * and left/right card insets inside the paginated list scroll container.
 */
async function getListScrollMetrics(listItems: Locator, card: Locator): Promise<ListScrollMetrics> {
	const [containerMetrics, cardRect] = await Promise.all([
		listItems.evaluate((element) => {
			if (!(element instanceof HTMLElement)) {
				throw new Error('Expected paginated list items container to be an HTMLElement');
			}
			const style = getComputedStyle(element);
			const rect = element.getBoundingClientRect();
			const borderHorizontal =
				parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
			return {
				scrollHeight: element.scrollHeight,
				clientHeight: element.clientHeight,
				gutterWidth: element.offsetWidth - element.clientWidth - borderHorizontal,
				left: rect.left,
				right: rect.right,
			};
		}),
		card.evaluate((element) => {
			const rect = element.getBoundingClientRect();
			return { left: rect.left, right: rect.right };
		}),
	]);

	return {
		scrollHeight: containerMetrics.scrollHeight,
		clientHeight: containerMetrics.clientHeight,
		gutterWidth: containerMetrics.gutterWidth,
		leftInset: cardRect.left - containerMetrics.left,
		rightInset: containerMetrics.right - cardRect.right,
	};
}

/**
 * Verifies that a non-overflowing paginated list does not apply `scrollbar-gutter: stable`,
 * reserves zero horizontal scrollbar gutter width, and does not indent cards on the right.
 */
async function expectNoScrollbarGutterWhenNotOverflowing(listItems: Locator, card: Locator) {
	await expect
		.poll(async () => {
			const metrics = await getListScrollMetrics(listItems, card);
			return metrics.scrollHeight <= metrics.clientHeight;
		})
		.toBe(true);

	await expect
		.soft(listItems, 'Non-overflowing paginated list should not apply scrollbar-gutter: stable')
		.toHaveCSS('scrollbar-gutter', 'auto');

	const metrics = await getListScrollMetrics(listItems, card);
	expect
		.soft(
			metrics.gutterWidth,
			'Non-overflowing paginated list must not reserve horizontal scrollbar gutter space',
		)
		.toBe(0);
	expect
		.soft(
			Math.abs(metrics.rightInset - metrics.leftInset),
			`Workflow card must not be indented on the right when not overflowing (leftInset=${metrics.leftInset}px, rightInset=${metrics.rightInset}px, gutterWidth=${metrics.gutterWidth}px)`,
		)
		.toBeLessThanOrEqual(1);
}

// DS-650: ResourcesListLayout sets `scrollbar-gutter: stable` unconditionally on `.listItems`,
// which reserves empty scrollbar space on the right and indents cards even when the list does not
// overflow vertically. Apply `scrollbar-gutter: stable` only when `.listItems` overflows.
test.describe(
	'DS-650: Paginated resources list dynamic scrollbar-gutter',
	{
		annotation: [
			{ type: 'owner', description: 'Knowledge' },
			{ type: 'issue', description: 'DS-650' },
		],
	},
	() => {
		test('applies scrollbar-gutter: stable when the paginated workflows list overflows vertically', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject(`DS-650 Overflow ${nanoid(6)}`);
			const workflowNames = Array.from(
				{ length: 15 },
				(_, index) => `Overflow WF ${index + 1} ${nanoid(4)}`,
			);
			await Promise.all(
				workflowNames.map(async (name) => await api.workflows.createInProject(projectId, { name })),
			);

			await n8n.navigate.toWorkflows(projectId);

			const firstCard = n8n.workflows.cards.getWorkflow(workflowNames[0]);
			const listItems = n8n.workflows.getPaginatedListItems();
			await expect(firstCard).toBeVisible();
			await expect(listItems).toBeVisible();

			await expect
				.poll(async () => {
					const metrics = await getListScrollMetrics(listItems, firstCard);
					return metrics.scrollHeight > metrics.clientHeight;
				})
				.toBe(true);

			await expect(listItems).toHaveCSS('scrollbar-gutter', 'stable');
		});

		test('does not apply scrollbar-gutter or indent cards when the paginated workflows list does not overflow', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject(`DS-650 Short ${nanoid(6)}`);
			const workflowNames = Array.from(
				{ length: 3 },
				(_, index) => `Short WF ${index + 1} ${nanoid(4)}`,
			);
			await Promise.all(
				workflowNames.map(async (name) => await api.workflows.createInProject(projectId, { name })),
			);

			await n8n.navigate.toWorkflows(projectId);

			const firstCard = n8n.workflows.cards.getWorkflow(workflowNames[0]);
			const listItems = n8n.workflows.getPaginatedListItems();
			await expect(firstCard).toBeVisible();
			await expect(listItems).toBeVisible();

			await expectNoScrollbarGutterWhenNotOverflowing(listItems, firstCard);
		});

		test('removes scrollbar-gutter dynamically when filtering an overflowing list down to non-overflowing items', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject(`DS-650 Dynamic ${nanoid(6)}`);
			const targetName = `Unique Target ${nanoid(6)}`;
			const otherNames = Array.from(
				{ length: 14 },
				(_, index) => `Bulk Item ${index + 1} ${nanoid(4)}`,
			);
			await Promise.all([
				api.workflows.createInProject(projectId, { name: targetName }),
				...otherNames.map(async (name) => await api.workflows.createInProject(projectId, { name })),
			]);

			await n8n.navigate.toWorkflows(projectId);

			const targetCard = n8n.workflows.cards.getWorkflow(targetName);
			const otherCard = n8n.workflows.cards.getWorkflow(otherNames[0]);
			const listItems = n8n.workflows.getPaginatedListItems();
			await expect(targetCard).toBeVisible();
			await expect(otherCard).toBeVisible();

			// Initially overflowing: scrollbar-gutter should be active.
			await expect
				.poll(async () => {
					const metrics = await getListScrollMetrics(listItems, targetCard);
					return metrics.scrollHeight > metrics.clientHeight;
				})
				.toBe(true);
			await expect(listItems).toHaveCSS('scrollbar-gutter', 'stable');

			// Filter down to a single workflow so the list no longer overflows.
			await n8n.workflows.search(targetName);
			await expect(otherCard).toBeHidden();
			await expect(targetCard).toBeVisible();

			await expectNoScrollbarGutterWhenNotOverflowing(listItems, targetCard);
		});

		test('toggles scrollbar-gutter dynamically when viewport height changes overflow state', async ({
			n8n,
			api,
		}) => {
			const { id: projectId } = await api.projects.createProject(`DS-650 Resize ${nanoid(6)}`);
			const workflowNames = Array.from(
				{ length: 5 },
				(_, index) => `Resize WF ${index + 1} ${nanoid(4)}`,
			);
			await Promise.all(
				workflowNames.map(async (name) => await api.workflows.createInProject(projectId, { name })),
			);

			await n8n.navigate.toWorkflows(projectId);

			const firstCard = n8n.workflows.cards.getWorkflow(workflowNames[0]);
			const listItems = n8n.workflows.getPaginatedListItems();
			await expect(firstCard).toBeVisible();

			// Confirm the 5 cards initially fit at the default viewport height before shrinking.
			await expect
				.poll(async () => {
					const metrics = await getListScrollMetrics(listItems, firstCard);
					return metrics.scrollHeight <= metrics.clientHeight;
				})
				.toBe(true);

			// Shrink viewport so the 5 cards overflow vertically and activate scrollbar-gutter.
			await n8n.page.setViewportSize({ width: 1536, height: 460 });
			await expect
				.poll(async () => {
					const metrics = await getListScrollMetrics(listItems, firstCard);
					return metrics.scrollHeight > metrics.clientHeight;
				})
				.toBe(true);
			await expect(listItems).toHaveCSS('scrollbar-gutter', 'stable');

			// Expand viewport so all 5 cards fit without overflow and release the gutter.
			await n8n.page.setViewportSize({ width: 1536, height: 960 });

			await expectNoScrollbarGutterWhenNotOverflowing(listItems, firstCard);
		});
	},
);
