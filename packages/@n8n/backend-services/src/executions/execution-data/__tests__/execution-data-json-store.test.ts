/* eslint-disable @typescript-eslint/unbound-method */
/* eslint-disable n8n-local-rules/no-uncaught-json-parse */

import { type ErrorReporter, type FsByteStoreService, shouldReportError } from 'n8n-core';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import { CorruptedExecutionDataError } from '../corrupted-execution-data.error';
import { ExecutionDataJsonStore } from '../execution-data-json-store';
import { ExecutionDataWriteError } from '../execution-data-write.error';
import { createExecutionRef } from '../types';
import { executionId, payload, ref, workflowId } from './mocks';

let fsByteStore: ReturnType<typeof mock<FsByteStoreService>>;
let errorReporter: ReturnType<typeof mock<ErrorReporter>>;
let store: ExecutionDataJsonStore;

beforeEach(() => {
	fsByteStore = mock<FsByteStoreService>();
	errorReporter = mock<ErrorReporter>();
	store = new ExecutionDataJsonStore(fsByteStore, errorReporter);
});

it('should serve `fs` out of the box, and `s3`/`az` only once registered at startup', () => {
	expect(store.hasLocation('fs')).toBe(true);
	expect(store.hasLocation('s3')).toBe(false);
	expect(store.hasLocation('az')).toBe(false);
});

it('should write the version-1 bundle at the stable execution-data key', async () => {
	await store.write(ref, payload, 'fs');
	expect(fsByteStore.write).toHaveBeenCalledWith(
		`workflows/${workflowId}/executions/${executionId}/execution_data/bundle.json`,
		expect.any(Buffer),
		{ mimeType: 'application/json' },
	);
	const [_, body] = fsByteStore.write.mock.calls[0];
	expect(JSON.parse((body as Buffer).toString('utf-8'))).toEqual({ ...payload, version: 1 });
});

describe('hasBundleFolder', () => {
	let storagePath: string;

	beforeEach(async () => {
		storagePath = await mkdtemp(path.join(tmpdir(), 'execution-data-'));
		fsByteStore.getAbsolutePath.mockImplementation((key) => path.join(storagePath, key));
	});

	afterEach(async () => {
		await rm(storagePath, { recursive: true, force: true });
	});

	it('should tell if the folder of the bundle is still on disk', async () => {
		const kept = createExecutionRef(workflowId, 'kept');
		const gone = createExecutionRef(workflowId, 'gone');
		await mkdir(
			path.join(storagePath, 'workflows', workflowId, 'executions', 'kept', 'execution_data'),
			{
				recursive: true,
			},
		);
		await mkdir(path.join(storagePath, 'workflows', workflowId, 'executions', 'gone'), {
			recursive: true,
		});

		expect(await store.hasBundleFolder(kept)).toBe(true);
		expect(await store.hasBundleFolder(gone)).toBe(false);
	});
});

it('should wrap a write failure in `ExecutionDataWriteError`', async () => {
	fsByteStore.write.mockRejectedValueOnce(new Error('access denied'));
	await expect(store.write(ref, payload, 'fs')).rejects.toThrow(ExecutionDataWriteError);
});

it('should surface a corrupted bundle as `CorruptedExecutionDataError`', async () => {
	fsByteStore.read.mockResolvedValueOnce(Buffer.from('invalid json{{{', 'utf-8'));
	await expect(store.read(ref, 'fs')).rejects.toThrow(CorruptedExecutionDataError);
});

it('should report each corrupt bundle once with a fixed diagnostic and keep valid bundles', async () => {
	const good = createExecutionRef(workflowId, 'good');
	const malformed = createExecutionRef(workflowId, 'malformed');
	const unsupported = createExecutionRef(workflowId, 'unsupported');
	fsByteStore.read
		.mockResolvedValueOnce(Buffer.from(JSON.stringify({ ...payload, version: 1 })))
		.mockResolvedValueOnce(Buffer.from('JSON_MARKER'))
		.mockResolvedValueOnce(Buffer.from('{"version":"VERSION_MARKER"}'));

	const bundles = await store.readMany([
		{ ...good, storedAt: 'fs' },
		{ ...malformed, storedAt: 'fs' },
		{ ...unsupported, storedAt: 'fs' },
	]);

	expect(bundles).toEqual(new Map([['good', { ...payload, version: 1 }]]));
	expect(errorReporter.error).toHaveBeenCalledTimes(2);
	for (const entry of [malformed, unsupported]) {
		expect(errorReporter.error).toHaveBeenCalledWith(
			expect.objectContaining({ extra: expect.objectContaining(entry) }),
		);
	}
	for (const [reported] of errorReporter.error.mock.calls) {
		expect(reported).toBeInstanceOf(CorruptedExecutionDataError);
		expect(reported).toMatchObject({
			message: 'Found corrupted execution data',
			cause: expect.any(Error),
		});
		expect(shouldReportError(reported)).toBe(true);
		let error = reported;
		while (error instanceof Error) {
			expect(error.message).not.toContain('MARKER');
			expect(error.stack).not.toContain('MARKER');
			error = error.cause;
		}
		expect(error).toBeUndefined();
	}
});

it('should propagate a reportable storage 500 without treating it as corruption', async () => {
	const failure = Object.assign(new Error('Storage request failed'), { statusCode: 500 });
	fsByteStore.read.mockRejectedValueOnce(failure);

	await expect(store.readMany([{ ...ref, storedAt: 'fs' }])).rejects.toBe(failure);
	expect(shouldReportError(failure)).toBe(true);
	expect(errorReporter.error).not.toHaveBeenCalled();
});
