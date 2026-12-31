import type { Page } from '@playwright/test';

import { test, expect } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';

// With this flag on, the editor loads node types only through the data worker.
const DATA_WORKER_STORAGE = {
	N8N_EXPERIMENT_OVERRIDES: JSON.stringify({ '163_frontend_data_worker': true }),
};

// The requests for node types data that the main thread must never send with the flag on.
const NODE_TYPES_REQUEST = /types\/(nodes|node-versions)\.json|\/rest\/node-types/;
const TYPES_LOAD_ERROR_TITLE = 'Init Problem';
// The data worker's database lock, followed by the build scope.
const DATABASE_LOCK_PREFIX = 'n8n-data-db@';

declare global {
	interface Window {
		mainThreadRequests?: string[];
		nodeTypesChangedCount?: number;
	}
}

/** Records the URLs that the main thread requests. Init scripts don't run in workers. */
async function recordMainThreadRequests(page: Page) {
	await page.addInitScript(() => {
		window.mainThreadRequests = [];
		const open = XMLHttpRequest.prototype.open;
		XMLHttpRequest.prototype.open = function (
			this: XMLHttpRequest,
			...args: Parameters<XMLHttpRequest['open']>
		) {
			window.mainThreadRequests?.push(String(args[1]));
			return open.apply(this, args);
		} as XMLHttpRequest['open'];
		const pageFetch = window.fetch;
		window.fetch = async (input, init) => {
			window.mainThreadRequests?.push(input instanceof Request ? input.url : String(input));
			return await pageFetch.call(window, input, init);
		};
	});
}

/** Counts the change notices that the data worker sends to every tab. */
async function countNodeTypesChanges(page: Page) {
	await page.addInitScript(() => {
		window.nodeTypesChangedCount = 0;
		new BroadcastChannel('n8n-data-worker').onmessage = (event: MessageEvent) => {
			if (event.data?.type === 'nodeTypesChanged') {
				window.nodeTypesChangedCount = (window.nodeTypesChangedCount ?? 0) + 1;
			}
		};
	});
}

async function openEditorInNewTab(n8n: n8nPage): Promise<n8nPage> {
	const tab = await n8n.start.newTab();
	await tab.start.fromBlankCanvas();
	return tab;
}

async function addCodeNodeAndOpenNdv(n8n: n8nPage) {
	await n8n.canvas.addNode('Code', { action: 'Code in JavaScript' });
	await expect(n8n.ndv.container).toBeVisible();
	await expect(n8n.ndv.getParameterInput('mode')).toBeVisible();
}

test.describe(
	'Node types through the data worker',
	{
		annotation: [{ type: 'owner', description: 'NODES' }],
	},
	() => {
		test.beforeEach(async ({ setupRequirements }) => {
			await setupRequirements({ storage: DATA_WORKER_STORAGE });
		});

		test('should load node types with no node types request on the main thread', async ({
			n8n,
		}) => {
			await recordMainThreadRequests(n8n.page);
			await n8n.start.fromBlankCanvas();

			await addCodeNodeAndOpenNdv(n8n);

			const requests = await n8n.page.evaluate(() => window.mainThreadRequests ?? []);
			expect(requests.length).toBeGreaterThan(0);
			expect(requests.filter((url) => NODE_TYPES_REQUEST.test(url))).toEqual([]);
		});

		for (const [name, endTab] of [
			['crashes', async (page: Page) => await crashTab(page)],
			['closes', async (page: Page) => await page.close()],
		] as const) {
			test(`should load node types in a new tab after the tab that owns the database ${name}`, async ({
				n8n,
			}) => {
				await n8n.start.fromBlankCanvas();
				await expect
					.poll(async () => await databaseLocks(n8n.page))
					.toEqual({ held: 1, pending: 0 });
				// This tab's data worker waits for the database lock, and becomes its owner.
				await openEditorInNewTab(n8n);

				await endTab(n8n.page);
				const newTab = await openEditorInNewTab(n8n);

				await addCodeNodeAndOpenNdv(newTab);
				await expect(
					newTab.notifications.getNotificationByTitle(TYPES_LOAD_ERROR_TITLE),
				).toHaveCount(0);
				// The waiting tab took over: one worker holds the database lock, and the new tab's waits.
				expect(await databaseLocks(newTab.page)).toEqual({ held: 1, pending: 1 });
			});
		}

		test('should not change the stored node types when another tab loads an unchanged file', async ({
			n8n,
		}) => {
			await countNodeTypesChanges(n8n.page);
			await n8n.start.fromBlankCanvas();
			await addCodeNodeAndOpenNdv(n8n);
			// The first sync of this tab writes the node types, and its notice can arrive after the NDV opens.
			await expect
				.poll(async () => await n8n.page.evaluate(() => window.nodeTypesChangedCount ?? 0))
				.toBeGreaterThanOrEqual(1);
			const countBefore = await n8n.page.evaluate(() => window.nodeTypesChangedCount ?? 0);

			const otherTab = await openEditorInNewTab(n8n);
			await addCodeNodeAndOpenNdv(otherTab);

			expect(await n8n.page.evaluate(() => window.nodeTypesChangedCount ?? 0)).toBe(countBefore);
		});
	},
);

/** How many data workers hold the database lock, and how many wait for it. */
async function databaseLocks(page: Page) {
	return await page.evaluate(async (prefix) => {
		const { held = [], pending = [] } = await navigator.locks.query();
		const isDatabaseLock = (lock: LockInfo) => lock.name?.startsWith(prefix) === true;
		return {
			held: held.filter(isDatabaseLock).length,
			pending: pending.filter(isDatabaseLock).length,
		};
	}, DATABASE_LOCK_PREFIX);
}

/** Crashes the renderer of the page, as when a tab dies without unload events. */
async function crashTab(page: Page) {
	const session = await page.context().newCDPSession(page);
	const crashed = page.waitForEvent('crash');
	// The page dies before the call can answer.
	void session.send('Page.crash').catch(() => {});
	await crashed;
}
