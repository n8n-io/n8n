import type {
	AnnotationVote,
	ExecutionStatus,
	ExecutionSummary,
	WorkflowExecuteMode,
	IRunExecutionData,
	WorkflowEngineType,
} from 'n8n-workflow';
import type { IWorkflowDb } from '@/Interface';
import type { Scope } from '@n8n/permissions';
import type { ExecutionListPagination, ExecutionRunBy } from '@n8n/api-types';

export type ExecutionFilterMetadata = {
	key: string;
	value: string;
	exactMatch?: boolean;
};

export type ExecutionFilterVote = AnnotationVote | 'all';

export type ExecutionFilterType = {
	status: string;
	// eslint-disable-next-line @typescript-eslint/no-redundant-type-constituents
	workflowId: 'all' | string;
	startDate: string | Date;
	endDate: string | Date;
	annotationTags: string[];
	vote: ExecutionFilterVote;
	metadata: ExecutionFilterMetadata[];
	workflowVersionId: 'all' | string;
	engine: 'all' | WorkflowEngineType;
};

export type ExecutionsQueryFilter = {
	status?: ExecutionStatus[];
	projectId?: string;
	workflowId?: string;
	finished?: boolean;
	waitTill?: boolean;
	metadata?: Array<{ key: string; value: string }>;
	startedAfter?: string;
	startedBefore?: string;
	annotationTags?: string[];
	vote?: ExecutionFilterVote;
	workflowVersionId?: string;
	engine?: WorkflowEngineType;
};

export interface IExecutionBase {
	id?: string;
	finished: boolean;
	mode: WorkflowExecuteMode;
	status: ExecutionStatus;
	retryOf?: string;
	retrySuccessId?: string;
	startedAt: Date | string;
	createdAt: Date | string;
	stoppedAt?: Date | string;
	workflowId?: string; // To be able to filter executions easily //
}

export interface IExecutionFlatted extends IExecutionBase {
	data: string;
	workflowData: IWorkflowDb;
}

export interface IExecutionFlattedResponse extends IExecutionFlatted {
	id: string;
	/** See {@link IExecutionResponse.dataTooLargeToDisplay}. When true, `data` is empty. */
	dataTooLargeToDisplay?: boolean;
	/**
	 * Who started this execution. `null` when no account started it. Absent when the
	 * execution did not come from `GET /executions/:id`, so n8n does not know yet.
	 */
	runBy?: ExecutionRunBy | null;
}

export interface IExecutionPushResponse {
	executionId?: string;
	waitingForWebhook?: boolean;
	formTestUrls?: string[];
}

export interface IExecutionResponse extends IExecutionBase {
	id: string;
	/**
	 * Who started this execution. `null` when no account started it. Absent when the
	 * execution did not come from `GET /executions/:id`, so n8n does not know yet.
	 */
	runBy?: ExecutionRunBy | null;
	data?: IRunExecutionData;
	workflowData: IWorkflowDb;
	executedNode?: string;
	triggerNode?: string;
	/** Set when the backend skipped loading oversized run data; `data` is then empty. */
	dataTooLargeToDisplay?: boolean;
}

export type ExecutionSummaryWithScopes = ExecutionSummary & {
	scopes: Scope[];
	/** Who started the execution. Absent when n8n does not know. */
	runBy?: ExecutionRunBy;
};

/** Retry with the currently saved workflow, or with the workflow version that ran. */
export type ExecutionRetryMode = 'current-workflow' | 'original-workflow';

export interface IExecutionsListResponse extends ExecutionListPagination {
	count: number;
	results: ExecutionSummaryWithScopes[];
	estimated: boolean;
	concurrentExecutionsCount: number;
}

export interface IExecutionsCurrentSummaryExtended {
	id: string;
	status: ExecutionStatus;
	mode: WorkflowExecuteMode;
	startedAt: Date;
	workflowId: string;
}

export interface IExecutionsStopData {
	finished?: boolean;
	mode: WorkflowExecuteMode;
	startedAt: Date;
	stoppedAt: Date;
	status: ExecutionStatus;
}

export interface IExecutionDeleteFilter {
	deleteBefore?: Date;
	filters?: ExecutionsQueryFilter;
	ids?: string[];
}

export interface ExecutionPreviewSchemaField {
	name: string;
	type: 'string' | 'number' | 'boolean' | 'object' | 'array';
	fields?: ExecutionPreviewSchemaField[];
	itemSchema?: ExecutionPreviewSchemaField[];
}

export interface ExecutionPreviewOutputSchema {
	itemCount?: number;
	fields: ExecutionPreviewSchemaField[];
}

export interface ExecutionPreviewNodeSchema {
	executionStatus: ExecutionStatus;
	executionTime?: number;
	error?: {
		message: string;
		description?: string;
		name?: string;
		stack?: string;
		node?: { name: string; type: string };
	};
	outputSchema?: ExecutionPreviewOutputSchema;
}
