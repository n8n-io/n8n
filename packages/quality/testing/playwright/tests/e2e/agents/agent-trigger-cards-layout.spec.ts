import type { Locator } from '@playwright/test';
import { nanoid } from 'nanoid';

import { expect, test } from '../../../fixtures/base';

test.use({
	capability: {
		env: {
			N8N_ENABLED_MODULES: 'agents',
			TEST_ISOLATION: 'agent-trigger-cards-layout',
		},
	},
});

async function getRenderedLineCount(locator: Locator): Promise<number> {
	return await locator.evaluate((element) => {
		const range = document.createRange();
		range.selectNodeContents(element);
		const lineTops: number[] = [];
		for (const rect of Array.from(range.getClientRects())) {
			if (rect.width === 0 || rect.height === 0) continue;
			if (!lineTops.some((top) => Math.abs(top - rect.top) < 1)) {
				lineTops.push(rect.top);
			}
		}
		return lineTops.length;
	});
}

async function expectNoTextClipping(locator: Locator): Promise<void> {
	const overflow = await locator.evaluate((element) => ({
		scrollWidth: element.scrollWidth,
		clientWidth: element.clientWidth,
		scrollHeight: element.scrollHeight,
		clientHeight: element.clientHeight,
	}));
	expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
	expect(overflow.scrollHeight).toBeLessThanOrEqual(overflow.clientHeight + 1);
}

test.describe(
	'Agent Add trigger dialog card layout',
	{ annotation: [{ type: 'owner', description: 'Agent' }] },
	() => {
		// AGENT-1859: "Needs" notes must start at the same vertical position across cards in the same row.
		test('aligns Needs notes across Slack and Telegram trigger cards in the same row', async ({
			n8n,
			api,
		}) => {
			const project = await api.projects.getMyPersonalProject();
			const { id: agentId } = await api.agents.create(project.id, `Trigger layout ${nanoid(6)}`);

			await n8n.start.fromHome();
			await n8n.agentBuilder.goto(project.id, agentId);
			await n8n.agentBuilder.openAddTriggerModal();

			const slackCard = n8n.agentBuilder.getTriggerCard('Slack');
			const telegramCard = n8n.agentBuilder.getTriggerCard('Telegram');
			const slackDescription = n8n.agentBuilder.getTriggerCardDescription('Slack');
			const telegramDescription = n8n.agentBuilder.getTriggerCardDescription('Telegram');
			const slackRequirement = n8n.agentBuilder.getTriggerCardRequirement('Slack');
			const telegramRequirement = n8n.agentBuilder.getTriggerCardRequirement('Telegram');

			await expect(slackDescription).toBeVisible();
			await expect(telegramDescription).toBeVisible();
			await expect(slackRequirement).toBeVisible();
			await expect(telegramRequirement).toBeVisible();
			await n8n.page.evaluate(async () => {
				await document.fonts.ready;
			});

			const [
				slackCardBox,
				telegramCardBox,
				slackDescriptionBox,
				telegramDescriptionBox,
				slackRequirementBox,
				telegramRequirementBox,
			] = await Promise.all([
				slackCard.boundingBox(),
				telegramCard.boundingBox(),
				slackDescription.boundingBox(),
				telegramDescription.boundingBox(),
				slackRequirement.boundingBox(),
				telegramRequirement.boundingBox(),
			]);

			expect(slackCardBox).not.toBeNull();
			expect(telegramCardBox).not.toBeNull();
			expect(slackDescriptionBox).not.toBeNull();
			expect(telegramDescriptionBox).not.toBeNull();
			expect(slackRequirementBox).not.toBeNull();
			expect(telegramRequirementBox).not.toBeNull();

			// Slack and Telegram sit in the same row with 2-line and 1-line descriptions.
			expect(Math.abs(slackCardBox!.y - telegramCardBox!.y)).toBeLessThanOrEqual(1);
			expect(slackCardBox!.x).not.toBe(telegramCardBox!.x);
			expect(await getRenderedLineCount(slackDescription)).toBe(2);
			expect(await getRenderedLineCount(telegramDescription)).toBe(1);

			// Descriptions and Needs notes remain unclipped inside their cards.
			await expectNoTextClipping(slackDescription);
			await expectNoTextClipping(telegramDescription);
			await expectNoTextClipping(slackRequirement);
			await expectNoTextClipping(telegramRequirement);
			expect(slackRequirementBox!.y).toBeGreaterThanOrEqual(
				slackDescriptionBox!.y + slackDescriptionBox!.height - 1,
			);
			expect(telegramRequirementBox!.y).toBeGreaterThanOrEqual(
				telegramDescriptionBox!.y + telegramDescriptionBox!.height - 1,
			);
			expect(slackRequirementBox!.y + slackRequirementBox!.height).toBeLessThanOrEqual(
				slackCardBox!.y + slackCardBox!.height + 1,
			);
			expect(telegramRequirementBox!.y + telegramRequirementBox!.height).toBeLessThanOrEqual(
				telegramCardBox!.y + telegramCardBox!.height + 1,
			);

			// Both Needs notes must start at the same vertical position.
			expect(
				Math.abs(slackRequirementBox!.y - telegramRequirementBox!.y),
				'Slack and Telegram Needs notes should start at the same vertical position',
			).toBeLessThanOrEqual(1);
		});
	},
);
