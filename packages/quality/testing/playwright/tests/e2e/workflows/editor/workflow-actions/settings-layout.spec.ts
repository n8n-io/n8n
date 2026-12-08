import type { Locator } from '@playwright/test';
import { nanoid } from 'nanoid';
import type { INode } from 'n8n-workflow';

import { test, expect } from '../../../../../fixtures/base';
import type { n8nPage } from '../../../../../pages/n8nPage';

// The dialog is 920px wide here, so each row has a label column and a control column.
const WIDE_VIEWPORT = { width: 1440, height: 900 };
// Below a 640px viewport the dialog takes the viewport width, and its content is narrower
// than 600px. Then each label goes above its control.
const NARROW_VIEWPORT = { width: 400, height: 800 };

// Boxes are measured in CSS pixels, and borders can round by a pixel.
const TOLERANCE = 2;

test.use({ viewport: WIDE_VIEWPORT });

type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
	await expect(locator).toBeVisible();
	const box = await locator.boundingBox();
	if (!box) throw new Error('The element has no box');
	return box;
}

const centerY = (box: Box) => box.y + box.height / 2;

async function expectBeside(label: Locator, control: Locator) {
	const labelBox = await boxOf(label);
	const controlBox = await boxOf(control);
	expect(controlBox.x).toBeGreaterThanOrEqual(labelBox.x + labelBox.width);
	expect(Math.abs(centerY(controlBox) - centerY(labelBox))).toBeLessThanOrEqual(TOLERANCE);
}

async function expectAbove(label: Locator, control: Locator) {
	const labelBox = await boxOf(label);
	const controlBox = await boxOf(control);
	expect(controlBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height);
	expect(Math.abs(controlBox.x - labelBox.x)).toBeLessThanOrEqual(TOLERANCE);
}

const manualTrigger = (): INode => ({
	id: nanoid(),
	name: 'Manual Trigger',
	type: 'n8n-nodes-base.manualTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

async function openSettings(n8n: n8nPage, settings: Record<string, unknown> = {}) {
	const workflow = await n8n.api.workflows.createWorkflow({
		name: `Settings layout ${nanoid()}`,
		nodes: [manualTrigger()],
		connections: {},
		settings: {
			executionOrder: 'v1',
			callerPolicy: 'workflowsFromAList',
			executionTimeout: 3600,
			timeSavedMode: 'fixed',
			...settings,
		},
	});
	await n8n.start.fromExistingWorkflow(workflow.id);
	await n8n.workflowSettingsModal.open();
}

test.describe(
	'Workflow Settings: layout',
	{
		annotation: [{ type: 'owner', description: 'Context' }],
	},
	() => {
		test('shows each label next to its control in a wide dialog', async ({ n8n }) => {
			await openSettings(n8n);
			const modal = n8n.workflowSettingsModal;

			await expectBeside(modal.getSettingLabel('Timezone'), modal.getTimezoneField());
			await expectBeside(
				modal.getSettingLabel('IDs of workflows that can call this one'),
				modal.getCallerIdsInput(),
			);
			await expectBeside(modal.getSettingLabel('Timeout after'), modal.getTimeoutHoursInput());

			// The three timeout fields share one line.
			const hours = await boxOf(modal.getTimeoutHoursInput());
			const seconds = await boxOf(modal.getTimeoutSecondsInput());
			expect(Math.abs(seconds.y - hours.y)).toBeLessThanOrEqual(TOLERANCE);

			// A row with no label puts its content in the control column.
			const timeSavedInput = await boxOf(modal.getTimeSavedInput());
			const timeSavedMode = await boxOf(modal.getTimeSavedModeField());
			expect(Math.abs(timeSavedInput.x - timeSavedMode.x)).toBeLessThanOrEqual(TOLERANCE);
		});

		test('puts each label above its control in a narrow dialog', async ({ n8n }) => {
			await openSettings(n8n);
			const modal = n8n.workflowSettingsModal;
			await n8n.page.setViewportSize(NARROW_VIEWPORT);

			await expectAbove(modal.getSettingLabel('Timezone'), modal.getTimezoneField());
			await expectAbove(modal.getSettingLabel('Timeout workflow'), modal.getTimeoutSwitch());

			// A row with no label puts its content below the label of the row above, not in a half column.
			const timeSavedLabel = await boxOf(modal.getSettingLabel('Estimated time saved'));
			const timeSavedInput = await boxOf(modal.getTimeSavedInput());
			expect(Math.abs(timeSavedInput.x - timeSavedLabel.x)).toBeLessThanOrEqual(TOLERANCE);

			// The settings fit the dialog width.
			const overflow = await modal
				.getModal()
				.evaluate((body) => body.scrollWidth - body.clientWidth);
			expect(overflow).toBeLessThanOrEqual(0);
		});

		test('keeps room for the value in each timeout field in a narrow dialog', async ({ n8n }) => {
			await openSettings(n8n);
			const modal = n8n.workflowSettingsModal;
			await n8n.page.setViewportSize(NARROW_VIEWPORT);

			await modal.setTimeout({ hours: 120, minutes: 59, seconds: 59 });

			for (const input of [
				modal.getTimeoutHoursInput(),
				modal.getTimeoutMinutesInput(),
				modal.getTimeoutSecondsInput(),
			]) {
				// The input shows its whole value, so the user can read what they typed.
				const hiddenWidth = await input.evaluate(
					(element) => element.scrollWidth - element.clientWidth,
				);
				expect(hiddenWidth).toBeLessThanOrEqual(0);
				expect((await boxOf(input)).width).toBeGreaterThanOrEqual(32);
			}
		});

		test('returns to the label and control columns when the dialog gets wide again', async ({
			n8n,
		}) => {
			await openSettings(n8n);
			const modal = n8n.workflowSettingsModal;

			await n8n.page.setViewportSize(NARROW_VIEWPORT);
			await expectAbove(modal.getSettingLabel('Timezone'), modal.getTimezoneField());

			await n8n.page.setViewportSize(WIDE_VIEWPORT);
			await expectBeside(modal.getSettingLabel('Timezone'), modal.getTimezoneField());
		});

		test.describe('custom span attributes', () => {
			test.beforeEach(async ({ n8n, setupRequirements }) => {
				const activeModules = await n8n.api.getActiveModules();
				await setupRequirements({
					config: {
						features: { 'otel:customSpanAttributes': true },
						settings: { activeModules: [...activeModules, 'otel'] },
						moduleSettings: { otel: { enabled: true } },
					},
				});
			});

			test('keeps the label centered on the Configure button when the tags have an error', async ({
				n8n,
			}) => {
				// The API refuses tags with one key twice, but a workflow saved before that check can hold
				// them. The editor then shows an error below the button.
				await n8n.page.route(/\/rest\/workflows\/[^/?]+$/, async (route) => {
					if (route.request().method() !== 'GET') return await route.fallback();
					const response = await route.fetch();
					const body = (await response.json()) as { data: { settings?: object } };
					body.data.settings = {
						...body.data.settings,
						customTelemetryTags: [
							{ key: 'team', value: 'a' },
							{ key: 'team', value: 'b' },
						],
					};
					await route.fulfill({ response, json: body });
				});
				await openSettings(n8n);
				const modal = n8n.workflowSettingsModal;
				const label = modal.getSettingLabel('Custom span attributes');
				const button = modal.getCustomSpanAttributesConfigureButton();
				const error = modal.getCustomSpanAttributesError();

				await expectBeside(label, button);
				const buttonBox = await boxOf(button);
				const errorBox = await boxOf(error);
				expect(errorBox.y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);
				expect(Math.abs(errorBox.x - buttonBox.x)).toBeLessThanOrEqual(TOLERANCE);

				await n8n.page.setViewportSize(NARROW_VIEWPORT);
				await expectAbove(label, button);
				const narrowButtonBox = await boxOf(button);
				const narrowErrorBox = await boxOf(error);
				expect(narrowErrorBox.y).toBeGreaterThanOrEqual(narrowButtonBox.y + narrowButtonBox.height);
			});
		});
	},
);
