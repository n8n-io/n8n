import type {
	AgentChatMessagesResponse,
	AgentSseEvent,
	AppAgentBinding,
	AppAgentChatRequest,
	AppAgentResumeRequest,
	AppDataTableBinding,
	AppDescribedAgentBinding,
	AppDescribedDataTableBinding,
	AppDescribedWorkflowBinding,
	AppRuntimeRowInput,
	AppWorkflowBinding,
	AppWorkflowRunResult,
	CreateDataTableDto,
	CreateWorkflowDto,
	DataTableFilter,
	ListDataTableContentQueryDto,
} from '@n8n/api-types';
import type { User } from '@n8n/db';

/**
 * The CLI implements these ports and registers them when it loads the apps module.
 * They keep this package free of imports from `packages/cli`.
 *
 * Every runtime method acts as the app project. The caller resolved the binding
 * key and checked its permissions before the call. The adapter must still check
 * that the resource belongs to `ctx.projectId`.
 */

export interface AppCallContext {
	appId: string;
	namespace: string;
	projectId: string;
	bindingKey: string;
	/** The signed-in visitor. */
	userId: string;
	/**
	 * The visitor's sealed identity, encrypted. A workflow run uses it to resolve
	 * end-user credentials. Absent on preview hosts and for other binding kinds.
	 */
	runnerIdentity?: string;
}

export type AppRow = Record<string, unknown>;

export abstract class AppDataTablePort {
	/** Throws a `UserError` subclass when `user` cannot grant this binding to the app. */
	abstract assertCanBind(
		user: User,
		projectId: string,
		binding: AppDataTableBinding,
	): Promise<void>;

	/** Returns `null` when the table is not in the project. */
	abstract describe(
		projectId: string,
		binding: AppDataTableBinding,
	): Promise<AppDescribedDataTableBinding | null>;

	abstract listRows(
		ctx: AppCallContext,
		dataTableId: string,
		query: ListDataTableContentQueryDto,
	): Promise<{ count: number; data: AppRow[] }>;

	abstract insertRows(
		ctx: AppCallContext,
		dataTableId: string,
		rows: AppRuntimeRowInput[],
	): Promise<AppRow[]>;

	abstract updateRows(
		ctx: AppCallContext,
		dataTableId: string,
		filter: DataTableFilter,
		data: AppRuntimeRowInput,
	): Promise<AppRow[]>;

	abstract deleteRows(
		ctx: AppCallContext,
		dataTableId: string,
		filter: DataTableFilter,
	): Promise<AppRow[]>;
}

export interface AppPublishState {
	name: string;
	published: boolean;
	hasChanges: boolean;
}

export interface AppPublishPort<B extends AppWorkflowBinding | AppAgentBinding> {
	canPublish(user: User, projectId: string, binding: B): Promise<boolean>;
	getPublishState(projectId: string, binding: B): Promise<AppPublishState | null>;
	publish(user: User, projectId: string, binding: B): Promise<void>;
}

export abstract class AppWorkflowPort implements AppPublishPort<AppWorkflowBinding> {
	abstract assertCanBind(user: User, projectId: string, binding: AppWorkflowBinding): Promise<void>;

	/** Returns `null` when the workflow is not in the project or cannot run from an app. */
	abstract describe(
		projectId: string,
		binding: AppWorkflowBinding,
	): Promise<AppDescribedWorkflowBinding | null>;

	abstract canPublish(user: User, projectId: string, binding: AppWorkflowBinding): Promise<boolean>;

	abstract getPublishState(
		projectId: string,
		binding: AppWorkflowBinding,
	): Promise<AppPublishState | null>;

	abstract publish(user: User, projectId: string, binding: AppWorkflowBinding): Promise<void>;

	/** Returns status `running` when the run did not finish in time. */
	abstract run(
		ctx: AppCallContext,
		workflowId: string,
		input: unknown,
	): Promise<AppWorkflowRunResult>;

	/** Throws `run_not_found` unless the execution was started by this app, binding, and visitor. */
	abstract getRun(
		ctx: AppCallContext,
		workflowId: string,
		executionId: string,
	): Promise<AppWorkflowRunResult>;
}

export interface AppAgentTurn {
	/** Events in the same shape that the n8n chat UI reads. Error text is already safe for visitors. */
	events: AsyncIterable<AgentSseEvent>;
}

/** The fields of a workflow that a template can set. */
export type AppTemplateWorkflow = Pick<
	CreateWorkflowDto,
	'name' | 'nodes' | 'connections' | 'settings'
>;

/** The fields of a data table that a template can set. */
export type AppTemplateDataTable = Pick<CreateDataTableDto, 'name' | 'columns'>;

/**
 * Creates the resources of an app template. Every method acts as `user` and
 * checks that the user can create the resource in the project.
 */
export abstract class AppTemplateResourcePort {
	/** Throws a `UserError` subclass when `user` cannot create the listed resource kinds in the project. */
	abstract assertCanCreate(
		user: User,
		projectId: string,
		kinds: { workflows: boolean; dataTables: boolean },
	): Promise<void>;

	/** A table name is unique in a project. The adapter adds a number to the name when it is taken. */
	abstract createDataTable(
		user: User,
		projectId: string,
		table: AppTemplateDataTable,
	): Promise<{ id: string; name: string }>;

	/** The new workflow is unpublished. */
	abstract createWorkflow(
		user: User,
		projectId: string,
		workflow: AppTemplateWorkflow,
	): Promise<{ id: string }>;

	/** Removes a table that a failed install created. */
	abstract deleteDataTable(user: User, projectId: string, dataTableId: string): Promise<void>;

	/** Removes an unpublished workflow that a failed install created. */
	abstract deleteWorkflow(user: User, workflowId: string): Promise<void>;
}

/**
 * The CLI registers this resolver when it loads the module. The module calls it
 * in `init()`, because the adapters need the database connection, which does not
 * exist yet at load time.
 */
export abstract class AppBindingAdapters {
	abstract resolve(): {
		dataTables: AppDataTablePort;
		workflows: AppWorkflowPort;
		agents: AppAgentPort;
		templateResources: AppTemplateResourcePort;
	};
}

export abstract class AppAgentPort implements AppPublishPort<AppAgentBinding> {
	abstract assertCanBind(user: User, projectId: string, binding: AppAgentBinding): Promise<void>;

	/** Returns `null` when the agent is not in the project. */
	abstract describe(
		projectId: string,
		binding: AppAgentBinding,
	): Promise<AppDescribedAgentBinding | null>;

	abstract canPublish(user: User, projectId: string, binding: AppAgentBinding): Promise<boolean>;

	abstract getPublishState(
		projectId: string,
		binding: AppAgentBinding,
	): Promise<AppPublishState | null>;

	abstract publish(user: User, projectId: string, binding: AppAgentBinding): Promise<void>;

	/** All refusals throw before the returned stream starts. */
	abstract chat(
		ctx: AppCallContext,
		agentId: string,
		request: AppAgentChatRequest,
		signal: AbortSignal,
	): Promise<AppAgentTurn>;

	abstract resume(
		ctx: AppCallContext,
		agentId: string,
		request: AppAgentResumeRequest,
		signal: AbortSignal,
	): Promise<AppAgentTurn>;

	abstract messages(
		ctx: AppCallContext,
		agentId: string,
		sessionId: string,
	): Promise<AgentChatMessagesResponse>;
}
