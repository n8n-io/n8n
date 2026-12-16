import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { BinaryData } from 'n8n-core';
<<<<<<< HEAD
import { BinaryDataConfig, BinaryDataService, TEMP_EXECUTION_ID } from 'n8n-core';
import type { IBinaryData, IRun, WorkflowExecuteMode } from 'n8n-workflow';
=======
import { BinaryDataService, TEMP_EXECUTION_ID } from 'n8n-core';
import type {
	IBinaryData,
	INodeExecutionData,
	IRun,
	IRunExecutionData,
	WorkflowExecuteMode,
} from 'n8n-workflow';
>>>>>>> bddbca1be (fix(core): Keep trigger files readable to a sub-workflow not awaited (#47736))

import { DatabaseManager } from '@/binary-data/database.manager';

/**
 * Whenever the execution ID is not available to the binary data service at the
 * time of writing a binary data file, its name is missing the execution ID.
 * This function restores the ID in the file name and run data reference.
 *
 * This happens for a Webhook node or a trigger node that produces binary data,
 * when the binary data manager is set to persist this binary data.
 *
 * ```txt
 * filesystem-v2:workflows/123/executions/temp/binary_data/69055-83c4-4493-876a-9092c4708b9b ->
 * filesystem-v2:workflows/123/executions/390/binary_data/69055-83c4-4493-876a-9092c4708b9b
 *
 * s3:workflows/123/executions/temp/binary_data/69055-83c4-4493-876a-9092c4708b9b ->
 * s3:workflows/123/executions/390/binary_data/69055-83c4-4493-876a-9092c4708b9b
 * ```
 */
type RenameEntry = {
	binaryDataRefs: IBinaryData[];
	mode: BinaryData.StoredMode;
	fileId: string;
	correctFileId: string;
};

type Outputs = Array<Array<INodeExecutionData | null | undefined> | null | undefined>;

function runDataOutputs(data: IRunExecutionData): Outputs[] {
	return Object.values(data.resultData.runData)
		.flatMap((nodeRuns) => nodeRuns ?? [])
		.map((nodeRun) => nodeRun.data?.main ?? []);
}

function stackOutputs(data: IRunExecutionData): Outputs[] {
	return (data.executionData?.nodeExecutionStack ?? []).map(
		(executeData) => executeData.data?.main ?? [],
	);
}

function collectRenameEntries(outputsList: Outputs[], executionId: string): RenameEntry[] {
	const entriesByFileId = new Map<string, RenameEntry>();

	for (const outputs of outputsList) {
		for (const items of outputs) {
			for (const item of items ?? []) {
				for (const binaryData of Object.values(item?.binary ?? {})) {
					const binaryDataId: unknown = binaryData?.id;
					if (typeof binaryDataId !== 'string') continue;

					const [mode, fileId] = binaryDataId.split(':') as [
						BinaryData.StoredMode,
						string | undefined,
					];
					if (!fileId?.includes(`/${TEMP_EXECUTION_ID}/`)) continue;

					const existing = entriesByFileId.get(fileId);
					if (existing) {
						existing.binaryDataRefs.push(binaryData);
					} else {
						entriesByFileId.set(fileId, {
							binaryDataRefs: [binaryData],
							mode,
							fileId,
							correctFileId: fileId.replace(`/${TEMP_EXECUTION_ID}/`, `/${executionId}/`),
						});
					}
				}
			}
		}
	}

	return [...entriesByFileId.values()];
}

function applyMove(
	{ binaryDataRefs, mode, fileId, correctFileId }: RenameEntry,
	grantedIds: string[] | undefined,
) {
	const newId = `${mode}:${correctFileId}`;
	for (const binaryData of binaryDataRefs) binaryData.id = newId;

	// In place: the webhook handler can hold this array.
	const oldId = `${mode}:${fileId}`;
	grantedIds?.forEach((id, index) => {
		if (id === oldId) grantedIds[index] = newId;
	});
}

const DATABASE_ID_PREFIX = 'database:';

function collectDatabaseFileIds(run: IRun): string[] {
	const fileIds = Object.values(run.data.resultData.runData)
		.flatMap((nodeRuns) => nodeRuns ?? [])
		.flatMap((nodeRun) => nodeRun.data?.main ?? [])
		.flatMap((outputs) => outputs ?? [])
		.flatMap((item) => Object.values(item?.binary ?? {}))
		.flatMap((binaryData) =>
			binaryData?.id?.startsWith(DATABASE_ID_PREFIX)
				? [binaryData.id.slice(DATABASE_ID_PREFIX.length)]
				: [],
		);

	return [...new Set(fileIds)];
}

export async function assignDatabaseFilesToExecution(run: IRun, executionId: string) {
	try {
		const fileIds = collectDatabaseFileIds(run);

		if (fileIds.length > 0) {
			await Container.get(DatabaseManager).assignToExecution(fileIds, executionId);
		}
	} catch (error) {
		Container.get(Logger).error('Failed to assign binary data files to the execution', {
			executionId,
			error,
		});
	}
}

/**
 * True for a mode whose first node stores its files before the execution exists.
 * In another mode, a file under the temporary path can belong to another execution.
 */
const storesFilesBeforeItsExecution = (mode: WorkflowExecuteMode) =>
	mode === 'webhook' || mode === 'trigger';

<<<<<<< HEAD
const keepsBinaryDataInMemory = () => Container.get(BinaryDataConfig).mode === 'default';
=======
/**
 * Moves the files that a webhook or trigger stored under the temporary path to
 * the path of the execution.
 * A file whose move fails keeps its temporary id.
 *
 * @returns `true` when at least one file moved.
 */
export async function moveTriggerFilesToExecution(
	data: IRunExecutionData,
	executionId: string,
	workflowExecutionMode: WorkflowExecuteMode,
): Promise<boolean> {
	if (!storesFilesBeforeItsExecution(workflowExecutionMode)) return false;

	const entries = collectRenameEntries(
		[...stackOutputs(data), ...runDataOutputs(data)],
		executionId,
	);
	if (entries.length === 0) return false;

	const binaryDataService = Container.get(BinaryDataService);
	const moves = await Promise.allSettled(
		entries.map(async (entry) => {
			await binaryDataService.rename(entry.fileId, entry.correctFileId);
			applyMove(entry, data.binaryDataAccess);
		}),
	);

	const failed = moves.filter((move) => move.status === 'rejected');
	if (failed.length > 0) {
		Container.get(Logger).error('Failed to move trigger files to the execution', {
			executionId,
			errors: failed.map((move) => move.reason as unknown),
		});
	}

	return failed.length < moves.length;
}
>>>>>>> bddbca1be (fix(core): Keep trigger files readable to a sub-workflow not awaited (#47736))

export async function restoreBinaryDataId(
	run: IRun,
	executionId: string,
	workflowExecutionMode: WorkflowExecuteMode,
) {
	if (!storesFilesBeforeItsExecution(workflowExecutionMode) || keepsBinaryDataInMemory()) {
		return;
	}

	try {
		const entries = collectRenameEntries(runDataOutputs(run.data), executionId);

		await Promise.all(
			entries.map(
				async ({ fileId, correctFileId }) =>
					await Container.get(BinaryDataService).rename(fileId, correctFileId),
			),
		);

		for (const { binaryDataRefs, mode, correctFileId } of entries) {
			for (const binaryData of binaryDataRefs) {
				binaryData.id = `${mode}:${correctFileId}`;
			}
		}
	} catch (e) {
		const error = e instanceof Error ? e : new Error(`${e}`);
		const logger = Container.get(Logger);

		if (typeof error.message === 'string' && error.message.includes('ENOENT')) {
			logger.warn('Failed to restore binary data ID - No such file or dir', {
				executionId,
				error,
			});
			return;
		}

		logger.error('Failed to restore binary data ID - Unknown error', { executionId, error });
	}
}
