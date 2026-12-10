import type {
	ExecutionSelfHealingStatusBatchResponse,
	WorkflowSelfHealingStatusBatchResponse,
} from '@n8n/api-types';
import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

export async function getWorkflowSelfHealingStatuses(
	context: IRestApiContext,
	workflowIds: string[],
): Promise<WorkflowSelfHealingStatusBatchResponse> {
	return await makeRestApiRequest<WorkflowSelfHealingStatusBatchResponse>(
		context,
		'POST',
		'/self-healing/workflows/status',
		{ workflowIds },
	);
}

export async function getExecutionSelfHealingStatuses(
	context: IRestApiContext,
	executionIds: string[],
): Promise<ExecutionSelfHealingStatusBatchResponse> {
	return await makeRestApiRequest<ExecutionSelfHealingStatusBatchResponse>(
		context,
		'POST',
		'/self-healing/executions/status',
		{ executionIds },
	);
}
