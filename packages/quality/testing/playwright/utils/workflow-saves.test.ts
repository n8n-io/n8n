import type { Page, Request } from '@playwright/test';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { WorkflowSaves } from './workflow-saves';

const request = (method: string, path: string) =>
	({ method: () => method, url: () => `http://localhost${path}` }) as Request;

describe('WorkflowSaves', () => {
	const evaluate = vi.fn<() => Promise<boolean>>();
	let page: EventEmitter;
	let saves: WorkflowSaves;

	beforeEach(() => {
		evaluate.mockReset().mockResolvedValue(true);
		page = Object.assign(new EventEmitter(), { evaluate });
		saves = new WorkflowSaves(page as unknown as Pick<Page, 'on' | 'evaluate'>);
	});

	const finishSave = () => page.emit('requestfinished', request('PATCH', '/rest/workflows/1'));

	test('accepts a save that ended before the call', async () => {
		finishSave();
		await saves.waitForLatest();
	});

	test('waits for a save that ends after the call', async () => {
		const waiting = saves.waitForLatest();
		page.emit('requestfinished', request('POST', '/rest/workflows'));
		await waiting;
	});

	test('waits for an edit that a complete save does not contain', async () => {
		evaluate.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		finishSave();
		await saves.waitForLatest();
		expect(evaluate).toHaveBeenCalledTimes(3);
	});

	test('does not accept the same save again', async () => {
		finishSave();
		await saves.waitForLatest();
		await expect(saves.waitForLatest(300)).rejects.toThrow('A save is complete');
	});

	test('ignores a run of the workflow', async () => {
		page.emit('requestfinished', request('POST', '/rest/workflows/1/run'));
		await expect(saves.waitForLatest(300)).rejects.toThrow('A save is complete');
	});
});
