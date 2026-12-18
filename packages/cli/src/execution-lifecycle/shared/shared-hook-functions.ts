import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import type { IExecutionDb, UpdateExecutionConditions } from '@n8n/db';
import { isDatabaseConnectionError } from '@n8n/db';
import { Container } from '@n8n/di';
import pick from 'lodash/pick';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sleep } from '@n8n/utils/sleep';
import { type ExecutionStatus, type IRun, type IWorkflowBase } from 'n8n-workflow';

import {
	ExecutionPersistence,
	type ExecutionOutcomeSaveResult,
} from '@/executions/execution-persistence';
import type { UpdateExecutionPayload } from '@/interfaces';
import { ExecutionMetadataService } from '@/services/execution-metadata.service';
import { isWorkflowIdValid } from '@/utils';

const DATABASE_RETRY_WINDOW_MS = 5 * Time.minutes.toMilliseconds;
const DATABASE_RETRY_MAX_DELAY_MS = 30 * Time.seconds.toMilliseconds;

export async function retryWhileDatabaseUnreachable<T>(
	executionId: string,
	write: (isRetry: boolean) => Promise<T>,
): Promise<T> {
	const logger = Container.get(Logger);
	const giveUpAt = Date.now() + DATABASE_RETRY_WINDOW_MS;

	for (let attempt = 1; ; attempt++) {
		try {
			return await write(attempt > 1);
		} catch (error) {
			if (!isDatabaseConnectionError(error)) throw error;

			const remainingMs = giveUpAt - Date.now();
			if (remainingMs <= 0) {
				logger.error(
					`Could not save execution ${executionId} because the database stayed unreachable`,
					{ executionId, attempts: attempt, error: ensureError(error) },
				);
				throw error;
			}

			const delayMs = Math.min(
				Time.seconds.toMilliseconds * 2 ** (attempt - 1),
				DATABASE_RETRY_MAX_DELAY_MS,
				remainingMs,
			);
			logger.warn(
				`Could not save execution ${executionId} because the database is unreachable, retrying in ${delayMs}ms`,
				{ executionId, attempt, error: ensureError(error) },
			);
			await sleep(delayMs);
		}
	}
}

export async function retryOutcomeWhileDatabaseUnreachable<T extends { ended: boolean }>(
	executionId: string,
	outcome: Pick<Partial<IExecutionDb>, 'status' | 'stoppedAt'>,
	write: () => Promise<T>,
): Promise<T> {
	const executionPersistence = Container.get(ExecutionPersistence);

	return await retryWhileDatabaseUnreachable(executionId, async (isRetry) => {
		const endedByEarlierAttempt =
			isRetry && (await executionPersistence.isEndedWith(executionId, outcome));
		const result = await write();
		return endedByEarlierAttempt ? { ...result, ended: true } : result;
	});
}

export function determineFinalExecutionStatus(runData: IRun): ExecutionStatus {
	const workflowHasCrashed = runData.status === 'crashed';
	const workflowWasCanceled = runData.status === 'canceled';
	const workflowHasFailed = runData.status === 'error';
	const workflowDidSucceed =
		!runData.data.resultData?.error &&
		!workflowHasCrashed &&
		!workflowWasCanceled &&
		!workflowHasFailed;
	let workflowStatusFinal: ExecutionStatus = workflowDidSucceed ? 'success' : 'error';
	if (workflowHasCrashed) workflowStatusFinal = 'crashed';
	if (workflowWasCanceled) workflowStatusFinal = 'canceled';
	if (runData.waitTill) workflowStatusFinal = 'waiting';
	return workflowStatusFinal;
}

export function prepareExecutionDataForDbUpdate(parameters: {
	runData: IRun;
	workflowData: IWorkflowBase;
	workflowStatusFinal: ExecutionStatus;
	retryOf?: string;
}) {
	const { runData, workflowData, workflowStatusFinal, retryOf } = parameters;
	// Although it is treated as IWorkflowBase here, it's being instantiated elsewhere with properties that may be sensitive
	// As a result, we should create an IWorkflowBase object with only the data we want to save in it.
	const pristineWorkflowData: IWorkflowBase = pick(workflowData, [
		'id',
		'name',
		'active',
		'activeVersionId',
		'isArchived',
		'createdAt',
		'updatedAt',
		'nodes',
		'connections',
		'settings',
		'staticData',
		'pinData',
		'nodeGroups',
	]);

	const fullExecutionData: UpdateExecutionPayload = {
		data: runData.data,
		mode: runData.mode,
		// oxlint-disable-next-line typescript/no-deprecated
		finished: runData.finished ? runData.finished : false,
		startedAt: runData.startedAt,
		stoppedAt: runData.stoppedAt,
		workflowData: pristineWorkflowData,
		waitTill: runData.waitTill,
		status: workflowStatusFinal,
		workflowId: pristineWorkflowData.id,
	};

	if (retryOf !== undefined) {
		fullExecutionData.retryOf = retryOf.toString();
	}

	const workflowId = workflowData.id;
	if (isWorkflowIdValid(workflowId)) {
		fullExecutionData.workflowId = workflowId;
	}

	return fullExecutionData;
}

export async function updateExistingExecutionMetadata(
	executionId: string,
	metadata?: Record<string, string>,
) {
	const logger = Container.get(Logger);

	try {
		if (metadata && Object.keys(metadata).length > 0) {
			await Container.get(ExecutionMetadataService).save(executionId, metadata);
		}
	} catch (e) {
		const error = ensureError(e);
		logger.error(`Failed to save metadata for execution ID ${executionId}`, { error });
	}
}

export async function saveExecutionOutcome(parameters: {
	executionId: string;
	workflowId: string;
	executionData: Partial<IExecutionDb>;
	conditions?: UpdateExecutionConditions;
}): Promise<ExecutionOutcomeSaveResult> {
	const logger = Container.get(Logger);
	const { executionId, workflowId, executionData, conditions } = parameters;
	// Leave log message before flatten as that operation increased memory usage a lot and the chance of a crash is highest here
	logger.debug(`Save execution data to database for execution ID ${executionId}`, {
		executionId,
		workflowId,
		// oxlint-disable-next-line typescript/no-deprecated
		finished: executionData.finished,
		stoppedAt: executionData.stoppedAt,
	});

	const executionPersistence = Container.get(ExecutionPersistence);
	const result = await retryOutcomeWhileDatabaseUnreachable(
		executionId,
		executionData,
		async () =>
			await executionPersistence.saveExecutionOutcome(executionId, executionData, conditions),
	);

	if (!result.updated) {
		logger.debug(
			`Skipped saving execution data for execution ID ${executionId} - update conditions not met`,
			{ executionId, workflowId },
		);
		return result;
	}

	// oxlint-disable-next-line typescript/no-deprecated
	if (executionData.finished === true && executionData.retryOf !== undefined) {
		// The save is committed, so a failed link must not hide that this write ended the run.
		try {
			await executionPersistence.updateExistingExecution(executionData.retryOf, {
				retrySuccessId: executionId,
			});
		} catch (e) {
			const error = ensureError(e);
			logger.error(
				`Failed to link execution ${executionId} to the execution it retried: ${error.message}`,
				{ executionId, retryOf: executionData.retryOf, error },
			);
		}
	}

	return result;
}
