import { mockInstance } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { BinaryDataConfig, BinaryDataService } from 'n8n-core';
import { mock } from 'vitest-mock-extended';
import { createRunExecutionData } from 'n8n-workflow';
import type { INode, IRun, IRunExecutionData } from 'n8n-workflow';

import { DatabaseManager } from '@/binary-data/database.manager';
import {
	assignDatabaseFilesToExecution,
	moveTriggerFilesToExecution,
	restoreBinaryDataId,
} from '@/execution-lifecycle/restore-binary-data-id';

function toIRun(item?: object) {
	return {
		data: {
			resultData: {
				runData: {
					myNode: [
						{
							data: {
								main: [[item]],
							},
						},
					],
				},
			},
		},
	} as unknown as IRun;
}

function getDataId(run: IRun, kind: 'binary' | 'json') {
	// @ts-expect-error The type doesn't have the correct structure
	return Object.values(run.data.resultData.runData.myNode[0].data.main[0][0][kind])[0].id;
}

const binaryDataService = mockInstance(BinaryDataService);
const databaseManager = mockInstance(DatabaseManager);

for (const mode of ['filesystem', 's3'] as const) {
	describe(`on ${mode} mode`, () => {
		beforeAll(() => {
			Container.get(BinaryDataConfig).mode = mode;
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		it('should restore if binary data ID is missing execution ID', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const binaryDataFileUuid = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';

			const incorrectFileId = `workflows/${workflowId}/executions/temp/binary_data/${binaryDataFileUuid}`;

			const run = toIRun({
				binary: {
					data: { id: `s3:${incorrectFileId}` },
				},
			});

			await restoreBinaryDataId(run, executionId, 'webhook');

			const correctFileId = incorrectFileId.replace('temp', executionId);
			const correctBinaryDataId = `s3:${correctFileId}`;

			expect(binaryDataService.rename).toHaveBeenCalledWith(incorrectFileId, correctFileId);
			expect(getDataId(run, 'binary')).toBe(correctBinaryDataId);
		});

		it('should restore a file under the temporary path in `trigger` mode', async () => {
			const executionId = '999';
			const incorrectFileId = 'workflows/6HYhhKmJch2cYxGj/executions/temp/binary_data/a5c3f1ed';
			const run = toIRun({ binary: { data: { id: `${mode}:${incorrectFileId}` } } });

			await restoreBinaryDataId(run, executionId, 'trigger');

			const correctFileId = incorrectFileId.replace('temp', executionId);
			expect(binaryDataService.rename).toHaveBeenCalledWith(incorrectFileId, correctFileId);
			expect(getDataId(run, 'binary')).toBe(`${mode}:${correctFileId}`);
		});

		it.each(['integrated', 'internal', 'manual', 'retry'] as const)(
			'should leave a file under the temporary path in `%s` mode',
			async (executionMode) => {
				const binaryDataId = `${mode}:workflows/6HYhhKmJch2cYxGj/executions/temp/binary_data/a5c3f1ed`;
				const run = toIRun({ binary: { data: { id: binaryDataId } } });

				await restoreBinaryDataId(run, '999', executionMode);

				expect(binaryDataService.rename).not.toHaveBeenCalled();
				expect(getDataId(run, 'binary')).toBe(binaryDataId);
			},
		);

		it('should restore if binary data ID in a given form-data name is missing execution ID', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const binaryDataFileUuid = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';

			const incorrectFileId = `workflows/${workflowId}/executions/temp/binary_data/${binaryDataFileUuid}`;

			const run = toIRun({
				binary: {
					formDataName: { id: `s3:${incorrectFileId}` },
				},
			});

			await restoreBinaryDataId(run, executionId, 'webhook');

			const correctFileId = incorrectFileId.replace('temp', executionId);
			const correctBinaryDataId = `s3:${correctFileId}`;

			expect(binaryDataService.rename).toHaveBeenCalledWith(incorrectFileId, correctFileId);
			expect(getDataId(run, 'binary')).toBe(correctBinaryDataId);
		});

		it('should do nothing if binary data ID is not missing execution ID', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const binaryDataFileUuid = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';

			const fileId = `workflows/${workflowId}/executions/${executionId}/binary_data/${binaryDataFileUuid}`;

			const binaryDataId = `s3:${fileId}`;

			const run = toIRun({
				binary: {
					data: {
						id: binaryDataId,
					},
				},
			});

			await restoreBinaryDataId(run, executionId, 'webhook');

			expect(binaryDataService.rename).not.toHaveBeenCalled();
			expect(getDataId(run, 'binary')).toBe(binaryDataId);
		});

		it('should do nothing if no binary data ID', async () => {
			const executionId = '999';
			const dataId = '123';

			const run = toIRun({
				json: {
					data: { id: dataId },
				},
			});

			await restoreBinaryDataId(run, executionId, 'webhook');

			expect(binaryDataService.rename).not.toHaveBeenCalled();
			expect(getDataId(run, 'json')).toBe(dataId);
		});

		it('should do nothing on itemless case', async () => {
			const executionId = '999';

			const promise = restoreBinaryDataId(toIRun(), executionId, 'webhook');

			await expect(promise).resolves.not.toThrow();

			expect(binaryDataService.rename).not.toHaveBeenCalled();
		});

		it('should do nothing if data is undefined', async () => {
			const executionId = '999';

			const run = toIRun({
				json: {
					data: undefined,
				},
			});

			const promise = restoreBinaryDataId(run, executionId, 'webhook');

			await expect(promise).resolves.not.toThrow();

			expect(binaryDataService.rename).not.toHaveBeenCalled();
		});

		it('should ignore error thrown on renaming', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const binaryDataFileUuid = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';

			const incorrectFileId = `workflows/${workflowId}/executions/temp/binary_data/${binaryDataFileUuid}`;

			const run = toIRun({
				binary: {
					data: { id: `s3:${incorrectFileId}` },
				},
			});

			binaryDataService.rename.mockRejectedValueOnce(new Error('ENOENT'));

			const promise = restoreBinaryDataId(run, executionId, 'webhook');

			await expect(promise).resolves.not.toThrow();

			expect(binaryDataService.rename).toHaveBeenCalled();
		});

		it('should restore all binary fields in a single item', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const uuid1 = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';
			const uuid2 = 'b6d4e2fe-0e6a-5266-cd79-ab481c4d62g7';

			const incorrectFileId1 = `workflows/${workflowId}/executions/temp/binary_data/${uuid1}`;
			const incorrectFileId2 = `workflows/${workflowId}/executions/temp/binary_data/${uuid2}`;

			const run = toIRun({
				binary: {
					field1: { id: `s3:${incorrectFileId1}` },
					field2: { id: `s3:${incorrectFileId2}` },
				},
			});

			await restoreBinaryDataId(run, executionId, 'webhook');

			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId1,
				incorrectFileId1.replace('temp', executionId),
			);
			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId2,
				incorrectFileId2.replace('temp', executionId),
			);
		});

		it('should restore binary fields across multiple items', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const uuid1 = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';
			const uuid2 = 'b6d4e2fe-0e6a-5266-cd79-ab481c4d62g7';

			const incorrectFileId1 = `workflows/${workflowId}/executions/temp/binary_data/${uuid1}`;
			const incorrectFileId2 = `workflows/${workflowId}/executions/temp/binary_data/${uuid2}`;

			const run = {
				data: {
					resultData: {
						runData: {
							myNode: [
								{
									data: {
										main: [
											[
												{ binary: { data: { id: `s3:${incorrectFileId1}` } } },
												{ binary: { data: { id: `s3:${incorrectFileId2}` } } },
											],
										],
									},
								},
							],
						},
					},
				},
			} as unknown as IRun;

			await restoreBinaryDataId(run, executionId, 'webhook');

			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId1,
				incorrectFileId1.replace('temp', executionId),
			);
			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId2,
				incorrectFileId2.replace('temp', executionId),
			);
		});

		it('should restore binary fields across multiple node runs', async () => {
			const workflowId = '6HYhhKmJch2cYxGj';
			const executionId = '999';
			const uuid1 = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';
			const uuid2 = 'b6d4e2fe-0e6a-5266-cd79-ab481c4d62g7';

			const incorrectFileId1 = `workflows/${workflowId}/executions/temp/binary_data/${uuid1}`;
			const incorrectFileId2 = `workflows/${workflowId}/executions/temp/binary_data/${uuid2}`;

			const run = {
				data: {
					resultData: {
						runData: {
							myNode: [
								{ data: { main: [[{ binary: { data: { id: `s3:${incorrectFileId1}` } } }]] } },
								{ data: { main: [[{ binary: { data: { id: `s3:${incorrectFileId2}` } } }]] } },
							],
						},
					},
				},
			} as unknown as IRun;

			await restoreBinaryDataId(run, executionId, 'webhook');

			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId1,
				incorrectFileId1.replace('temp', executionId),
			);
			expect(binaryDataService.rename).toHaveBeenCalledWith(
				incorrectFileId2,
				incorrectFileId2.replace('temp', executionId),
			);
		});
	});
}

describe('moveTriggerFilesToExecution', () => {
	const executionId = '999';
	const movedFileId = 'workflows/1/executions/temp/binary_data/a5c3f1ed';
	const failedFileId = 'workflows/1/executions/temp/binary_data/b6d4e2fe';

	afterEach(() => {
		vi.clearAllMocks();
	});

	const toRunExecutionData = (id: string) =>
		createRunExecutionData({
			executionData: {
				nodeExecutionStack: [
					{
						node: mock<INode>(),
						data: { main: [[{ json: {}, binary: { data: { id, data: '', mimeType: '' } } }]] },
						source: null,
					},
				],
			},
			resultData: { runData: {} },
			binaryDataAccess: [id],
		});

	const stackBinaryId = (data: IRunExecutionData) =>
		data.executionData!.nodeExecutionStack[0].data.main[0]![0].binary!.data.id;

	it('should move a file on the execution stack and rewrite its id and its grant', async () => {
		const data = toRunExecutionData(`s3:${movedFileId}`);
		const grants = data.binaryDataAccess;

		await expect(moveTriggerFilesToExecution(data, executionId, 'webhook')).resolves.toBe(true);

		const newId = `s3:${movedFileId.replace('temp', executionId)}`;
		expect(binaryDataService.rename).toHaveBeenCalledWith(
			movedFileId,
			movedFileId.replace('temp', executionId),
		);
		expect(stackBinaryId(data)).toBe(newId);
		expect(data.binaryDataAccess).toBe(grants);
		expect(grants).toEqual([newId]);
	});

	it('should keep the temporary id of a file whose move fails', async () => {
		const data = toRunExecutionData(`s3:${failedFileId}`);
		binaryDataService.rename.mockRejectedValueOnce(new Error('connection lost'));

		await expect(moveTriggerFilesToExecution(data, executionId, 'trigger')).resolves.toBe(false);

		expect(binaryDataService.rename).toHaveBeenCalled();
		expect(stackBinaryId(data)).toBe(`s3:${failedFileId}`);
		expect(data.binaryDataAccess).toEqual([`s3:${failedFileId}`]);
	});

	it('should move the other files when the move of one file fails', async () => {
		const data = createRunExecutionData({
			executionData: {
				nodeExecutionStack: [
					{
						node: mock<INode>(),
						data: {
							main: [
								[
									{
										json: {},
										binary: {
											failed: { id: `s3:${failedFileId}`, data: '', mimeType: '' },
											moved: { id: `s3:${movedFileId}`, data: '', mimeType: '' },
										},
									},
								],
							],
						},
						source: null,
					},
				],
			},
			resultData: { runData: {} },
			binaryDataAccess: [`s3:${failedFileId}`, `s3:${movedFileId}`],
		});
		binaryDataService.rename.mockRejectedValueOnce(new Error('connection lost'));

		await expect(moveTriggerFilesToExecution(data, executionId, 'webhook')).resolves.toBe(true);

		const newId = `s3:${movedFileId.replace('temp', executionId)}`;
		const binary = data.executionData!.nodeExecutionStack[0].data.main[0]![0].binary!;
		expect(binaryDataService.rename).toHaveBeenCalledTimes(2);
		expect(binary.failed.id).toBe(`s3:${failedFileId}`);
		expect(binary.moved.id).toBe(newId);
		expect(data.binaryDataAccess).toEqual([`s3:${failedFileId}`, newId]);
	});

	it.each([
		{ problem: 'has no mode prefix', id: 'abc' },
		// A Code node can return any value as a binary id.
		{ problem: 'is not a string', id: 123 as unknown as string },
	])('should skip a binary id that $problem', async ({ id }) => {
		const data = createRunExecutionData({
			resultData: {
				runData: {
					myNode: [
						{
							startTime: 1,
							executionIndex: 0,
							executionTime: 1,
							source: [],
							data: {
								main: [[{ json: {}, binary: { x: { id, data: '', mimeType: '' } } }]],
							},
						},
					],
				},
			},
		});

		await expect(moveTriggerFilesToExecution(data, executionId, 'webhook')).resolves.toBe(false);

		expect(binaryDataService.rename).not.toHaveBeenCalled();
	});

	it.each(['integrated', 'manual', 'retry'] as const)(
		'should leave a file under the temporary path in `%s` mode',
		async (executionMode) => {
			const data = toRunExecutionData(`s3:${movedFileId}`);

			await expect(moveTriggerFilesToExecution(data, executionId, executionMode)).resolves.toBe(
				false,
			);

			expect(binaryDataService.rename).not.toHaveBeenCalled();
			expect(stackBinaryId(data)).toBe(`s3:${movedFileId}`);
		},
	);
});

describe('assignDatabaseFilesToExecution', () => {
	const executionId = '999';
	const fileId = 'a5c3f1ed-9d59-4155-bc68-9a370b3c51f6';

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should assign the file to the execution and keep the binary data ID', async () => {
		const run = toIRun({ binary: { data: { id: `database:${fileId}` } } });

		await assignDatabaseFilesToExecution(run, executionId);

		expect(databaseManager.assignToExecution).toHaveBeenCalledWith([fileId], executionId);
		expect(getDataId(run, 'binary')).toBe(`database:${fileId}`);
	});

	it('should assign a file once when several items refer to it', async () => {
		const run = toIRun({
			binary: { first: { id: `database:${fileId}` }, second: { id: `database:${fileId}` } },
		});

		await assignDatabaseFilesToExecution(run, executionId);

		expect(databaseManager.assignToExecution).toHaveBeenCalledTimes(1);
		expect(databaseManager.assignToExecution).toHaveBeenCalledWith([fileId], executionId);
	});

	it('should do nothing when the run holds no database file', async () => {
		const run = toIRun({
			binary: { data: { id: 'filesystem-v2:workflows/1/executions/temp/binary_data/123' } },
		});

		await assignDatabaseFilesToExecution(run, executionId);

		expect(databaseManager.assignToExecution).not.toHaveBeenCalled();
	});

	it('should not throw when the assignment fails', async () => {
		const run = toIRun({ binary: { data: { id: `database:${fileId}` } } });
		databaseManager.assignToExecution.mockRejectedValueOnce(new Error('connection lost'));

		await expect(assignDatabaseFilesToExecution(run, executionId)).resolves.not.toThrow();
	});

	describe('when the database is unreachable', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('should assign the file once the database is reachable again', async () => {
			const run = toIRun({ binary: { data: { id: `database:${fileId}` } } });
			databaseManager.assignToExecution.mockRejectedValueOnce(
				Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
					code: 'ECONNREFUSED',
					syscall: 'connect',
				}),
			);

			const result = assignDatabaseFilesToExecution(run, executionId);
			await vi.advanceTimersByTimeAsync(1000);
			await result;

			expect(databaseManager.assignToExecution).toHaveBeenCalledTimes(2);
			expect(databaseManager.assignToExecution).toHaveBeenLastCalledWith([fileId], executionId);
		});

		it('should stop retrying at the deadline it is given', async () => {
			const run = toIRun({ binary: { data: { id: `database:${fileId}` } } });
			const connectionRefused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
				code: 'ECONNREFUSED',
			});
			databaseManager.assignToExecution
				.mockRejectedValueOnce(connectionRefused)
				.mockRejectedValueOnce(connectionRefused);

			let settled = false;
			void assignDatabaseFilesToExecution(run, executionId, Date.now() + 1000).finally(
				() => (settled = true),
			);
			await vi.advanceTimersByTimeAsync(1000);

			expect(settled).toBe(true);
			expect(databaseManager.assignToExecution).toHaveBeenCalledTimes(2);
		});
	});
});
