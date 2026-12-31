import { test, expect } from '../../../../../fixtures/base';

const RESIZE_DISTANCE = 120;

test.describe(
	'Canvas Actions',
	{
		annotation: [{ type: 'owner', description: 'Knowledge' }],
	},
	() => {
		test('should add, resize and open the color picker of sticky notes', async ({ n8n }) => {
			const stickies = n8n.canvas.sticky.getStickies();
			const firstSticky = stickies.first();
			await n8n.start.fromBlankCanvas();

			await test.step('adds sticky to canvas with default text and position', async () => {
				await expect(n8n.canvas.sticky.getAddButton()).toBeVisible();
				await n8n.canvas.sticky.addSticky();

				await expect(firstSticky).toHaveCSS('height', '160px');
				await expect(firstSticky).toHaveCSS('width', '240px');
				await expect(firstSticky).toHaveText('I’m a note\nDouble click to edit me. Guide\n');
				await expect(n8n.canvas.sticky.getDefaultStickyGuideLink()).toHaveAttribute('href');
			});

			await test.step('should resize a sticky note', async () => {
				const box = await n8n.canvas.sticky.getBottomRightResizeHandle(firstSticky).boundingBox();
				const x = box!.x + box!.width / 2;
				const y = box!.y + box!.height / 2;

				await n8n.page.mouse.move(x, y);
				await n8n.page.mouse.down();
				await n8n.page.mouse.move(x + RESIZE_DISTANCE, y + RESIZE_DISTANCE, { steps: 10 });
				await n8n.page.mouse.up();

				await expect(firstSticky).not.toHaveCSS('width', '240px');
				await expect(firstSticky).not.toHaveCSS('height', '160px');
			});

			await test.step('adds stickies from the context menu and with the shortcut', async () => {
				await n8n.canvas.deselectAll();
				await n8n.canvas.sticky.addFromContextMenu(n8n.canvas.canvasPane());
				await expect(stickies).toHaveCount(2);
				await n8n.page.keyboard.press('Shift+s');
				await expect(stickies).toHaveCount(3);

				await n8n.page.keyboard.press('ControlOrMeta+Shift+s');
				await expect(stickies).toHaveCount(3);
			});

			await test.step('opens the color picker from the right-click context menu', async () => {
				await n8n.canvas.sticky.openColorPickerFromContextMenu(firstSticky);

				// The popover is opened as the context menu closes; it must survive the
				// menu's focus restoration rather than being dismissed immediately.
				await expect(n8n.canvas.sticky.getColorOptions().first()).toBeVisible();
			});
		});
	},
);
