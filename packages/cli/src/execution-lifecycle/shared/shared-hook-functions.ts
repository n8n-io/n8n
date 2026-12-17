import { Logger } from '@n8n/backend-common';
import {
	ExecutionLedger,
	toEndedFactsFromRun,
	type ExecutionLedgerEndedFacts,
} from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import type { IExecutionDb, UpdateExecutionConditions } from '@n8n/db';
import { isDatabaseConnectionError } from '@n8n/db';
import { Container } from '@n8n/di';
import pick from 'lodash/pick';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sleep } from '@n8n/utils/sleep';
import {
	type ExecutionStatus,
	type IRun,
	type IWorkflowBase,
	type WorkflowExecutionSource,
} from 'n8n-workflow';

import {
	ExecutionPersistence,
	type ExecutionOutcomeSaveResult,
} from '@/executions/execution-persistence';
import { readOwnerProjectId } from '@/executions/owner-project-for-ledger';
import type { UpdateExecutionPayload } from '@/interfaces';
import { ExecutionMetadataService } from '@/services/execution-metadata.service';
import { isWorkflowIdValid } from '@/utils';

// While the save retries, the run keeps its concurrency slot and its data, and a webhook that
// responds on the last node keeps waiting.
const DATABASE_RETRY_WINDOW_MS = 30 * Time.seconds.toMilliseconds;

/** The deadline of one retry window. Share it between writes, so they wait one window in total. */
export function databaseRetryDeadline() {
	return Date.now() + DATABASE_RETRY_WINDOW_MS;
}

export async function retryWhileDatabaseUnreachable<T>(
	executionId: string,
	write: () => Promise<T>,
	giveUpAt = databaseRetryDeadline(),
): Promise<T> {
	const logger = Container.get(Logger);

	for (let attempt = 1; ; attempt++) {
		try {
			return await write();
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

			const delayMs = Math.min(Time.seconds.toMilliseconds * 2 ** (attempt - 1), remainingMs);
			logger.warn(
				`Could not save execution ${executionId} because the database is unreachable, retrying in ${delayMs}ms`,
				{ executionId, attempt, error: ensureError(error) },
			);
			await sleep(delayMs);
		}
	}
}

/** The `ended` facts of a run whose save may end it, or undefined when the ledger is off. */
export async function ledgerEndedFactsForRun({
	executionId,
	workflow,
	run,
	source,
}: {
	executionId: string;
	workflow: IWorkflowBase;
	run: IRun;
	source?: WorkflowExecutionSource;
}): Promise<ExecutionLedgerEndedFacts | undefined> {
	if (!Container.get(ExecutionLedger).isEnabled) return undefined;

	const facts = toEndedFactsFromRun({ executionId, workflow, run, source });
	if (!facts) return undefined;

	return { ...facts, projectId: await readOwnerProjectId(facts.workflowId) };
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
	ledgerEnded?: ExecutionLedgerEndedFacts;
	retryDeadline?: number;
}): Promise<ExecutionOutcomeSaveResult> {
	const logger = Container.get(Logger);
	const { executionId, workflowId, executionData, conditions, ledgerEnded, retryDeadline } =
		parameters;
	// Leave log message before flatten as that operation increased memory usage a lot and the chance of a crash is highest here
	logger.debug(`Save execution data to database for execution ID ${executionId}`, {
		executionId,
		workflowId,
		// oxlint-disable-next-line typescript/no-deprecated
		finished: executionData.finished,
		stoppedAt: executionData.stoppedAt,
	});

	const executionPersistence = Container.get(ExecutionPersistence);
	const result = await retryWhileDatabaseUnreachable(
		executionId,
		async () =>
			ledgerEnded
				? await executionPersistence.saveExecutionOutcome(executionId, executionData, conditions, {
						ledgerEnded,
					})
				: await executionPersistence.saveExecutionOutcome(executionId, executionData, conditions),
		retryDeadline,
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
