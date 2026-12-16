import type {
	INewWorkflowData,
	IWorkflowDb,
	NewWorkflowResponse,
	WorkflowListResource,
	WorkflowResource,
} from '@/Interface';
import type {
	IExecutionFlattedResponse,
	IExecutionResponse,
	IExecutionsCurrentSummaryExtended,
} from '@/features/execution/executions/executions.types';
import { DEFAULT_NEW_WORKFLOW_NAME, DEFAULT_SETTINGS } from '@/app/constants';
import { isEmpty } from '@/app/utils/typesUtils';
import type {
	CallableSubworkflowsResponse,
	ExecutionRedactionQueryDto,
	WorkflowExecutionBlockCounts,
} from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import type {
	ExecutionFilters,
	ExecutionOptions,
	ExecutionSummary,
	IDataObject,
	IWorkflowSettings,
} from 'n8n-workflow';
import { getFullApiResponse, makeRestApiRequest } from '@n8n/rest-api-client';

export async function getNewWorkflow(context: IRestApiContext, data?: IDataObject) {
	const response = await makeRestApiRequest<NewWorkflowResponse>(
		context,
		'GET',
		'/workflows/new',
		data,
	);
	return {
		name: response.name,
		settings: response.defaultSettings,
	};
}

export async function getNewWorkflowData(
	context: IRestApiContext,
	name?: string,
	projectId?: string,
	parentFolderId?: string,
): Promise<INewWorkflowData> {
	let workflowData: { name: string; settings: IWorkflowSettings } = {
		name: '',
		settings: { ...DEFAULT_SETTINGS },
	};
	try {
		const data: IDataObject = {
			name,
			projectId,
			parentFolderId,
		};

		workflowData = await getNewWorkflow(context, isEmpty(data) ? undefined : data);
	} catch (e) {
		// in case of error, default to original name
		workflowData.name = name || DEFAULT_NEW_WORKFLOW_NAME;
	}

	return workflowData;
}

export async function getWorkflow(context: IRestApiContext, id: string) {
	return await makeRestApiRequest<IWorkflowDb>(context, 'GET', `/workflows/${id}`);
}

export async function workflowExists(context: IRestApiContext, id: string) {
	return await makeRestApiRequest<{ exists: boolean }>(context, 'GET', `/workflows/${id}/exists`);
}

export type GetWorkflowsOptions = {
	take?: number;
	skip?: number;
	sortBy?: string;
	includeScopes?: boolean;
};

export async function getWorkflows(
	context: IRestApiContext,
	filter?: object,
	options?: GetWorkflowsOptions,
	select?: string[],
) {
	const { includeScopes = true, ...listOptions } = options ?? {};

	return await getFullApiResponse<IWorkflowDb[]>(context, 'GET', '/workflows', {
		...(includeScopes ? { includeScopes: true } : {}),
		...(filter ? { filter } : {}),
		...listOptions,
		...(select ? { select: JSON.stringify(select) } : {}),
	});
}

export async function getWorkflowsWithNodesIncluded(context: IRestApiContext, nodeTypes: string[]) {
	return await getFullApiResponse<WorkflowResource[]>(
		context,
		'POST',
		'/workflows/with-node-types',
		{
			nodeTypes,
		},
	);
}

export async function getWorkflowsAndFolders(
	context: IRestApiContext,
	filter?: object,
	options?: object,
	includeFolders?: boolean,
	onlySharedWithMe?: boolean,
) {
	// With the "Won't execute" filter, the list also counts the workflows of each selected cause.
	return await getFullApiResponse<
		WorkflowListResource[],
		{ executionBlockedCounts?: WorkflowExecutionBlockCounts }
	>(context, 'GET', '/workflows', {
		includeScopes: true,
		includeFolders,
		onlySharedWithMe,
		...(filter ? { filter } : {}),
		...(options ? options : {}),
	});
}

export async function getCallableSubworkflows(
	context: IRestApiContext,
	parentWorkflowId: string,
	params: { query?: string; skip: number; take: number },
) {
	return await makeRestApiRequest<CallableSubworkflowsResponse>(
		context,
		'GET',
		`/workflows/${parentWorkflowId}/callable-subworkflows`,
		params,
	);
}

export async function getActiveWorkflows(context: IRestApiContext) {
	return await makeRestApiRequest<string[]>(context, 'GET', '/active-workflows');
}

export async function getActiveExecutions(context: IRestApiContext, filter: IDataObject) {
	const output = await makeRestApiRequest<{
		results: ExecutionSummary[];
		count: number;
		estimated: boolean;
	}>(context, 'GET', '/executions', { filter });

	return output.results;
}

export async function getExecutions(
	context: IRestApiContext,
	filter?: ExecutionFilters,
	options?: ExecutionOptions,
): Promise<{ count: number; results: IExecutionsCurrentSummaryExtended[]; estimated: boolean }> {
	return await makeRestApiRequest(context, 'GET', '/executions', { filter, ...options });
}

export async function getExecutionData(
	context: IRestApiContext,
	executionId: string,
	queryParams?: ExecutionRedactionQueryDto,
) {
	return await makeRestApiRequest<IExecutionFlattedResponse | null>(
		context,
		'GET',
		`/executions/${executionId}`,
		queryParams,
	);
}

export async function getLastSuccessfulExecution(
	context: IRestApiContext,
	workflowId: string,
): Promise<IExecutionResponse | null> {
	return await makeRestApiRequest<IExecutionResponse | null>(
		context,
		'GET',
		`/workflows/${workflowId}/executions/last-successful`,
	);
}

export async function getWorkflowWriteLock(context: IRestApiContext, workflowId: string) {
	return await makeRestApiRequest<{ clientId: string; userId: string } | null>(
		context,
		'GET',
		`/workflows/${workflowId}/collaboration/write-lock`,
	);
}

export async function activateWorkflow(
	context: IRestApiContext,
	workflowId: string,
	data: { versionId: string; name?: string; description?: string },
): Promise<IWorkflowDb> {
	return await makeRestApiRequest<IWorkflowDb>(
		context,
		'POST',
		`/workflows/${workflowId}/activate`,
		data,
	);
}

export async function deactivateWorkflow(
	context: IRestApiContext,
	workflowId: string,
	expectedChecksum?: string,
): Promise<IWorkflowDb> {
	return await makeRestApiRequest<IWorkflowDb>(
		context,
		'POST',
		`/workflows/${workflowId}/deactivate`,
		{ expectedChecksum },
	);
}
