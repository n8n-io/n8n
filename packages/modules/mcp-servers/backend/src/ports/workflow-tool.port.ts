import type { CustomMcpWorkflowTriggerKind, McpServerToolField } from '@n8n/api-types';
import type { McpWorkflowRun } from '@n8n/backend-services/observability';
import type { OperationContext, User } from '@n8n/db';

import type { WorkflowToolInputSchema } from '../utils/workflow-tool-input-schema';

export type { WorkflowToolInputSchema };

/**
 * The CLI implements this port and registers it when it loads the module.
 * Ports keep this package free of imports from `packages/cli`.
 *
 * Every method acts as the server's project. The adapter checks that the
 * workflow belongs to `projectId`.
 */

/**
 * Why a workflow cannot be a tool:
 * - `not_found`: the project does not own the workflow, or it is archived.
 * - `moved`: the workflow exists and is not archived, but another project owns it now.
 * - `not_published`: the workflow has no published version.
 * - `no_supported_trigger`: it has no supported trigger node.
 * - `incompatible_nodes`: the trigger reaches a node that cannot run as a tool.
 * - `not_callable`: its sub-workflow policy does not allow calls from the project.
 */
export type WorkflowToolRefusal =
	| 'not_found'
	| 'moved'
	| 'not_published'
	| 'no_supported_trigger'
	| 'incompatible_nodes'
	| 'not_callable';

export type WorkflowToolCheck =
	| { callable: true }
	| { callable: false; reason: WorkflowToolRefusal };

/** A workflow that the project owns and that is not archived. */
export interface WorkflowToolListItem {
	workflowId: string;
	name: string;
	description: string | null;
}

/**
 * The name and the description of the workflow, and the inputs and the node names of its
 * published version (or of the saved draft when `allowDraft` is set).
 */
export type WorkflowToolDescription =
	| {
			callable: true;
			/** `false` when `allowDraft` fell back to the draft of an unpublished workflow. */
			published?: false;
			name: string;
			description: string | null;
			inputSchema: WorkflowToolInputSchema;
			/** The trigger that the tool starts with. */
			trigger?: CustomMcpWorkflowTriggerKind;
			/** The text of each input in the trigger, by input name, when the name differs from it. */
			inputLabels?: Record<string, string>;
			nodeNames: string[];
	  }
	| { callable: false; reason: WorkflowToolRefusal };

export interface WorkflowToolDescribeOptions {
	ctx?: OperationContext;
	/** Fall back to the saved draft when the workflow has no published version. */
	allowDraft?: boolean;
	/**
	 * Describe the saved draft (the current version), also for a published workflow. The preview
	 * URL of a server serves the draft.
	 */
	draft?: boolean;
}

export interface WorkflowToolRunOptions {
	/** How long the call waits for the run, in milliseconds. After that the run goes on, and the result has status `running`. */
	waitMs: number;
	/**
	 * Run the saved draft (the current version) as a manual run of this person, for the preview URL.
	 * A manual run does not count as a production execution. Without it, n8n runs the published
	 * version in the mode `integrated`.
	 */
	draft?: { userId: string };
	/** Also return the node runs and the trace of the workflow, for the internal trace of the call. */
	collectTrace?: boolean;
}

/** A run that started. */
export type WorkflowToolStartedRun = {
	executionId: string;
	/**
	 * Settles when the execution finishes, also after the wait ended. A cap for
	 * each server holds its slot until then.
	 */
	finished: Promise<void>;
	/** The trigger that the run started with. */
	trigger?: CustomMcpWorkflowTriggerKind;
	/** Only with `collectTrace`, and only for a run that ended during the wait. */
	nodeRuns?: McpWorkflowRun['nodeRuns'];
	/** Only with `collectTrace`, and only when the customer traces workflows. */
	spanContext?: McpWorkflowRun['spanContext'];
} & (
	| { status: 'success'; output: unknown[] }
	| {
			status: 'error';
			/** The raw error of the run. It can name hosts and tables, so the caller decides who sees it. */
			error: { message: string; nodeType?: string };
	  }
	| { status: 'running' | 'waiting' | 'canceled' | 'unknown' }
);

export type WorkflowToolRunResult =
	| { status: 'refused'; reason: WorkflowToolRefusal }
	| { status: 'invalid_input'; message: string }
	/** The instance limit of concurrent tool runs is full. */
	| { status: 'busy' }
	| WorkflowToolStartedRun;

/**
 * Source metadata, trigger inputs, and output fields from the last successful execution
 * of a workflow, filtered to the data that the user can already see.
 */
export interface WorkflowToolInspection {
	sourceName: string | null;
	inputs: McpServerToolField[];
	outputs: McpServerToolField[] | null;
}

export abstract class WorkflowToolPort {
	/** Whether `user` has the scopes to list, read, and execute workflows in `projectId`. */
	abstract canAddWorkflows(user: User, projectId: string): Promise<boolean>;

	/** Whether `user` can archive or delete the workflow. Both need the delete permission. */
	abstract canDelete(user: User, workflowId: string): Promise<boolean>;

	/**
	 * Every workflow that the project owns, for the workflow picker, or only the given workflows.
	 * A workflow that another project shares is not in the list. It does not run `check`.
	 */
	abstract list(
		projectId: string,
		workflowIds?: string[],
		ctx?: OperationContext,
	): Promise<WorkflowToolListItem[]>;

	abstract check(
		projectId: string,
		workflowId: string,
		ctx?: OperationContext,
	): Promise<WorkflowToolCheck>;

	abstract describe(
		projectId: string,
		workflowId: string,
		options?: WorkflowToolDescribeOptions,
	): Promise<WorkflowToolDescription>;

	/**
	 * Reads the workflow name, trigger inputs, and output fields from the last successful
	 * execution, returning only the data that `user` is allowed to read.
	 */
	abstract inspect(
		projectId: string,
		workflowId: string,
		user: User,
	): Promise<WorkflowToolInspection>;

	/**
	 * The inputs that the workflow's supported trigger declares: of the published version, or of
	 * the current version when the workflow is not published. Empty when the project does not own
	 * the workflow or the workflow has no supported trigger.
	 */
	abstract listInputs(projectId: string, workflowId: string): Promise<McpServerToolField[]>;

	/**
	 * The id of the published version of each workflow, for the record of a server publish. A
	 * workflow that the project does not own, or that is not published, maps to `null`.
	 */
	abstract publishedVersionIds(
		projectId: string,
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string | null>>;

	/**
	 * Runs the published version in the mode `integrated`, with the credentials of the workflow. With
	 * `draft`, runs the saved draft as a manual run.
	 */
	abstract run(
		projectId: string,
		workflowId: string,
		input: unknown,
		options: WorkflowToolRunOptions,
	): Promise<WorkflowToolRunResult>;
}
