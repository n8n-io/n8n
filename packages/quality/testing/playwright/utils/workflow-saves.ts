import { expect, type Page, type Request } from '@playwright/test';

const SAVE_PATH = /\/rest\/workflows(\/[^/]+)?$/;

type EditorRoot = Element & {
	__vue_app__?: {
		config: { globalProperties: { $pinia?: { _s: Map<string, Record<string, unknown>> } } };
	};
};

function isWorkflowSave(request: Request) {
	return (
		['POST', 'PATCH'].includes(request.method()) && SAVE_PATH.test(new URL(request.url()).pathname)
	);
}

/** Runs in the browser. The editor does not show this state, so read it from the stores. */
export function hasNoUnsavedEdits() {
	const root = document.querySelector<EditorRoot>('#app');
	const stores = root?.__vue_app__?.config.globalProperties.$pinia?._s;
	const saveStore = stores?.get('workflowSave');
	return (
		stores?.get('ui')?.stateIsDirty === false &&
		saveStore?.autoSaveState === 'idle' &&
		saveStore.pendingSave === null
	);
}

/** Records the workflow saves of a page, so that a test can wait for one that is already complete. */
export class WorkflowSaves {
	private hasNewSave = false;

	constructor(private readonly page: Pick<Page, 'on' | 'evaluate'>) {
		page.on('requestfinished', (request) => {
			if (isWorkflowSave(request)) this.hasNewSave = true;
		});
	}

	/** Waits until the edits since the last call are saved. */
	async waitForLatest(timeout = 10_000) {
		await expect(async () => {
			expect(this.hasNewSave, 'A save is complete').toBe(true);
			expect(await this.page.evaluate(hasNoUnsavedEdits), 'No edit is unsaved').toBe(true);
		}).toPass({ timeout, intervals: [100] });
		this.hasNewSave = false;
	}
}
