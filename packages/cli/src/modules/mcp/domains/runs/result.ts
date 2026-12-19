import type { IExecutionResponse } from '@n8n/db';
import { Container } from '@n8n/di';
import { sleep } from '@n8n/utils/sleep';
import {
	isTerminalExecutionStatus,
	redactExecutionError,
	replaceCircularReferences,
} from 'n8n-workflow';

import type { RunInput } from './index';
import type { Call } from '../../operation';

import {
	getExecutionRedaction,
	loadExecutionForViewer,
} from '@/executions/execution-viewer-reader';
import { ExecutionService } from '@/executions/execution.service';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

function summarize(execution: IExecutionResponse) {
	const { status, data } = execution;
	const result = data.resultData;
	const lastNodeExecuted = result.lastNodeExecuted;
	const last = lastNodeExecuted ? result.runData[lastNodeExecuted]?.at(-1) : undefined;
	const redactedError = result.redactedError ?? last?.redactedError;
	if (getExecutionRedaction(execution)) return { status, redacted: true, error: redactedError };
	const error = result.error ?? last?.error;
	if (error || redactedError) {
		return {
			status,
			lastNodeExecuted,
			error: redactedError ?? (error && redactExecutionError(error)),
		};
	}
	if (status !== 'success') return { status, lastNodeExecuted };

	// Keep the receipt even when the last node produces more than a tool response can hold.
	const output = [];
	let remaining = 128 * 1024;
	for (const branch of last?.data?.main ?? []) {
		for (const { json } of branch ?? []) {
			const item = replaceCircularReferences(json);
			remaining -= Buffer.byteLength(JSON.stringify(item)) + 1;
			if (remaining < 0 || output.length >= 100) {
				return { status, lastNodeExecuted, output, truncated: true };
			}
			output.push(item);
		}
	}
	return { status, lastNodeExecuted, output };
}

export async function readResult(
	{ scopes, user, signal }: Call,
	{ workflowId, waitMs }: RunInput,
	executionId: string,
) {
	const receipt = { executionId, status: 'started' };
	if (!scopes.includes('execution:read')) return receipt;
	const finder = Container.get(WorkflowFinderService);
	const executions = Container.get(ExecutionService);
	const canRead = async () =>
		await finder.findWorkflowHeadForUser(workflowId, user, ['execution:read']);
	if (!(await canRead())) return receipt;
	const deadline = Date.now() + waitMs;
	for (;;) {
		signal.throwIfAborted();
		const current = await executions.findOneAcrossEngines(executionId, [workflowId], {
			includeData: false,
		});
		const status = current?.status;
		if (status !== 'new' && status !== 'running') {
			if (!(await canRead())) return receipt;
			if (status && !isTerminalExecutionStatus(status)) return { executionId, status };
			// A manual run may be visible only to its starter after it leaves the execution list.
			const execution = await loadExecutionForViewer(executionId, user);
			if (execution?.workflowId === workflowId) return { executionId, ...summarize(execution) };
			return { executionId, status: status ?? 'unknown' };
		}
		const remaining = deadline - Date.now();
		if (remaining <= 0) return { executionId, status };
		await sleep(Math.min(remaining, 400), signal);
	}
}
