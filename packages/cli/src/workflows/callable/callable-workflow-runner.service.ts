import type { SupportedCustomMcpWorkflowTrigger } from '@n8n/api-types';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import type { McpNodeRun } from '@n8n/backend-services/observability';
import { GlobalConfig, WorkflowsConfig } from '@n8n/config';
import type { OperationContext, WorkflowEntity } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { DistributiveOmit } from '@n8n/utils/types';
import { BinaryDataService } from 'n8n-core';
import {
	createRunExecutionData,
	type IBinaryData,
	type IExecuteResponsePromiseData,
	type INode,
	type IPinData,
	type IRun,
	type IRunExecutionData,
	type IWorkflowBase,
	type IWorkflowExecutionDataProcess,
} from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';
import { WorkflowRunner } from '@/workflow-runner';

import { CallableWorkflowLoader } from './callable-workflow-loader.service';
import {
	collectNodeRuns,
	collectResultData,
	normaliseExecutionStatus,
} from './callable-workflow-result';
import {
	buildCallableTriggerPinData,
	checkCallableWorkflowCompatibility,
	findCallableTriggerNode,
	inferCallableTriggerInputSchema,
	isCapturedHttpResponse,
	listCallableTriggerInputLabels,
	resolveCallableTriggerOutput,
	shouldCaptureCallableTriggerResponse,
	toCallableTriggerInputJsonSchema,
	type CallableWorkflowInputSchema,
	type CallableWorkflowTriggerKind,
	type DetectedCallableTrigger,
} from './callable-workflow-triggers';
import { CallableWorkflowUnavailableError } from './callable-workflow-unavailable.error';

export type { CallableWorkflowInputSchema };

/**
 * Why a workflow cannot run as a tool of a project:
 * - `not_found`: the project does not own the workflow, or it is archived.
 * - `not_published`: the workflow has no published version.
 * - `no_supported_trigger`: it has no supported trigger node.
 * - `incompatible_nodes`: the trigger reaches a node that cannot run as a tool.
 * - `not_callable`: its sub-workflow policy does not allow calls from the project.
 */
export type CallableWorkflowRefusal =
	| 'not_found'
	| 'not_published'
	| 'no_supported_trigger'
	| 'incompatible_nodes'
	| 'not_callable';

export type CallableWorkflowCheck =
	| { callable: true }
	| { callable: false; reason: CallableWorkflowRefusal };

export interface CallableWorkflowTriggerOptions {
	/**
	 * Trigger node types that can start the workflow. Defaults to
	 * `SUPPORTED_WORKFLOW_TOOL_TRIGGERS` ("When Executed by Another Workflow").
	 */
	supportedTriggers?: readonly SupportedCustomMcpWorkflowTrigger[];
}

export type CallableWorkflowDescription =
	| {
			callable: true;
			/** `false` when `allowDraft` fell back to the draft of an unpublished workflow. */
			published?: false;
			name: string;
			description: string | null;
			inputSchema: CallableWorkflowInputSchema;
			/** The trigger that the tool starts with. */
			trigger: CallableWorkflowTriggerKind;
			/** The text of each input in the trigger, by input name, when the name differs from it. */
			inputLabels?: Record<string, string>;
			/** The node names of the workflow version that was read. */
			nodeNames: string[];
	  }
	| { callable: false; reason: CallableWorkflowRefusal };

export interface CallableWorkflowDescribeOptions extends CallableWorkflowTriggerOptions {
	ctx?: OperationContext;
	/** Fall back to the saved draft when the workflow has no published version. */
	allowDraft?: boolean;
	/** Describe the saved draft (the current version), also for a published workflow. */
	draft?: boolean;
}

export interface CallableWorkflowRunOptions extends CallableWorkflowTriggerOptions {
	/** How long the call waits for the run, in milliseconds. After that the run goes on, and the result has status `running`. */
	waitMs: number;
	/**
	 * Run the saved draft (the current version) as a manual run of this person, as a test run.
	 * A manual run does not count as a production execution.
	 */
	draft?: { userId: string };
	/** Also return a summary of each node run, for a trace of the call. */
	collectTrace?: boolean;
}

export type CallableWorkflowRunStatus = 'running' | 'waiting' | 'canceled' | 'unknown';

/** A run that started. */
export type CallableWorkflowStartedRun = {
	executionId: string;
	/**
	 * Settles when the execution finishes, also after the wait ended. A caller
	 * with its own run cap holds its slot until then. A run that reaches a Wait
	 * node settles it too, and the part that resumes later is not counted.
	 */
	finished: Promise<void>;
	/** The trigger that the run started with. */
	trigger?: CallableWorkflowTriggerKind;
	/** Only with `collectTrace`, and only for a run that ended during the wait. */
	nodeRuns?: McpNodeRun[];
} & (
	| { status: 'success'; output: unknown[] }
	| {
			status: 'error';
			/** The raw error of the run. It can name hosts and tables, so the caller decides who sees it. */
			error: { message: string; nodeType?: string };
	  }
	| { status: CallableWorkflowRunStatus }
);

export type CallableWorkflowRunResult =
	| { status: 'refused'; reason: CallableWorkflowRefusal }
	| { status: 'invalid_input'; message: string }
	/** The instance limit of concurrent runs is full. */
	| { status: 'busy' }
	| CallableWorkflowStartedRun;

/**
 * Loads, checks, describes, and runs the published version of a project
 * workflow that another feature calls as a tool, such as a custom MCP server.
 *
 * `AppWorkflowAdapter` keeps its own copy of this path in the MVP, with its own
 * run cap. The copies differ: here a stop during the wait gives `canceled` and
 * a run checks that the project owns the workflow. Apps throws on a stop and
 * checks the owner only when it binds the workflow. Move Apps onto this runner
 * after the MVP.
 */
@Service()
export class CallableWorkflowRunner {
	/**
	 * Executions that this service started and that still run. `integrated`
	 * runs skip the instance concurrency queue, so they need their own cap.
	 */
	private inFlight = 0;

	constructor(
		private readonly workflowLoader: CallableWorkflowLoader,
		private readonly subworkflowPolicyChecker: SubworkflowPolicyChecker,
		private readonly workflowRunner: WorkflowRunner,
		private readonly activeExecutions: ActiveExecutions,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly globalConfig: GlobalConfig,
		private readonly webhookResponseRelay: WebhookResponseRelay,
		private readonly binaryDataService: BinaryDataService,
		private readonly binaryDataAccessService: BinaryDataAccessService,
		private readonly instanceWriteAccess: InstanceWriteAccessService,
	) {}

	async check(
		projectId: string,
		workflowId: string,
		options?: CallableWorkflowTriggerOptions & { ctx?: OperationContext },
	): Promise<CallableWorkflowCheck> {
		const checked = await this.load(projectId, workflowId, {
			preview: true,
			ctx: options?.ctx,
			supportedTriggers: options?.supportedTriggers,
		});
		// The entity stays in the runner, so a caller cannot hand it to its module.
		return 'reason' in checked ? { callable: false, reason: checked.reason } : { callable: true };
	}

	/** The name and the description are not versioned. The inputs come from the published version, or the draft when `allowDraft` is set. */
	async describe(
		projectId: string,
		workflowId: string,
		options?: CallableWorkflowDescribeOptions,
	): Promise<CallableWorkflowDescription> {
		const checked = await this.load(projectId, workflowId, {
			preview: true,
			ctx: options?.ctx,
			allowDraft: options?.allowDraft,
			draft: options?.draft,
			supportedTriggers: options?.supportedTriggers,
		});
		if ('reason' in checked) return { callable: false, reason: checked.reason };
		const { workflow, trigger, published } = checked;
		const inputLabels = listCallableTriggerInputLabels(trigger);
		return {
			callable: true,
			...(published ? {} : { published: false as const }),
			name: workflow.name,
			description: workflow.description ?? null,
			inputSchema: toCallableTriggerInputJsonSchema(trigger),
			trigger: trigger.triggerType,
			...(inputLabels ? { inputLabels } : {}),
			nodeNames: workflow.nodes.map((node) => node.name),
		};
	}

	/**
	 * Runs the published version as the project, in the mode `integrated`. In
	 * queue mode, a worker runs it. The workflow uses its own credentials. With
	 * `draft`, runs the saved draft as a manual run of that person.
	 */
	async run(
		projectId: string,
		workflowId: string,
		input: unknown,
		options: CallableWorkflowRunOptions,
	): Promise<CallableWorkflowRunResult> {
		// A draft run is a manual run of a person, and a protected instance refuses manual runs.
		if (options.draft && this.instanceWriteAccess.isReadOnly()) {
			throw new ForbiddenError(
				'Cannot run workflows manually on a protected instance. This instance is in read-only mode.',
			);
		}
		const checked = await this.load(projectId, workflowId, {
			preview: false,
			draft: options.draft !== undefined,
			supportedTriggers: options.supportedTriggers,
		});
		if ('reason' in checked) return { status: 'refused', reason: checked.reason };
		const { workflow, trigger } = checked;

		const parsed = inferCallableTriggerInputSchema(trigger).safeParse(input);
		if (!parsed.success) {
			const message = parsed.error.issues
				.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`)
				.join('; ');
			return { status: 'invalid_input', message };
		}

		const pinData = await buildCallableTriggerPinData(
			trigger,
			parsed.data,
			workflow,
			this.globalConfig.generic.timezone,
		);

		const release = this.claimRunSlot();
		if (!release) return { status: 'busy' };

		let responsePromise: IDeferredPromise<IExecuteResponsePromiseData> | undefined;
		let capturedRead: Promise<CapturedRead> | undefined;
		let capturedResponseSettled: Promise<void> | undefined;
		// The run id is set once the runner returns it. A response can arrive before that.
		const readContext: { workflowId: string; executionId?: string } = { workflowId: workflow.id };
		if (shouldCaptureCallableTriggerResponse(trigger)) {
			responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
			capturedResponseSettled = responsePromise.promise.then(
				(response) => {
					if (response === EXECUTION_ENDED_WITHOUT_RESPONSE || !isCapturedHttpResponse(response)) {
						return;
					}
					// Read the body while the run is alive, as a real webhook response does: a run
					// that does not save its data deletes its execution and its files when it ends.
					// The read also deletes an offloaded body, also when the call stops waiting first.
					capturedRead = this.readCapturedResponse(response, readContext).then(
						(read): CapturedRead => ({ ok: true, response: read }),
						(error: unknown): CapturedRead => ({
							ok: false,
							message: error instanceof Error ? error.message : String(error),
						}),
					);
				},
				() => {},
			);
		}

		const runData = toRunData(workflow, projectId, trigger.node, pinData, options.draft);
		let executionId: string;
		try {
			executionId = responsePromise
				? await this.workflowRunner.run(runData, undefined, undefined, undefined, responsePromise)
				: await this.workflowRunner.run(runData);
		} catch (error) {
			release();
			throw error;
		}
		readContext.executionId = executionId;
		const finished = this.whenFinished(executionId).finally(release);
		const started = { executionId, finished, trigger: trigger.triggerType };

		const run = await this.waitForRun(executionId, options.waitMs);
		if (run === 'running') return { status: run, ...started };
		if (run === 'canceled') {
			// The engine of this process writes each finished node run to this object. It stays empty
			// in queue mode. The node that ran at the stop has no finished run, so it is not here.
			const finishedRuns = runData.executionData?.resultData.runData ?? {};
			return {
				status: run,
				...started,
				...(options.collectTrace && {
					nodeRuns: collectNodeRuns(finishedRuns, workflow.nodes),
				}),
			};
		}

		if (capturedResponseSettled && capturedRead === undefined) {
			// Flush an already-resolved response microtask without blocking when no response was sent.
			await Promise.race([capturedResponseSettled, Promise.resolve()]);
		}

		const execution =
			run ??
			(await this.executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			}));
		if (!execution) return { status: 'unknown', ...started };

		const ended = {
			...started,
			...(options.collectTrace && {
				nodeRuns: collectNodeRuns(execution.data?.resultData?.runData ?? {}, workflow.nodes),
			}),
		};

		const read = capturedRead ? await capturedRead : undefined;
		if (read && !read.ok) return { status: 'error', error: { message: read.message }, ...ended };
		const response = read?.ok ? read.response : undefined;
		return {
			...toRunOutcome(execution.status, execution.data, workflow.nodes, trigger, response),
			...ended,
		};
	}

	/**
	 * Reads the body that Respond to Webhook sent. In queue mode a large body arrives as a
	 * reference to stored content, and a binary file in external storage arrives as its
	 * metadata. Both are read here, so the tool returns the content, not a storage id.
	 */
	private async readCapturedResponse(
		captured: IExecuteResponsePromiseData,
		context: { workflowId: string; executionId?: string },
	): Promise<IExecuteResponsePromiseData> {
		// This call is the only reader of the response, so it deletes the stored body.
		const response = await this.webhookResponseRelay.restoreOffloadedBody(captured, {
			reclaim: true,
			context,
		});
		const binaryData = storedBinaryData(response.body);
		if (!binaryData) return response;
		// The same check as a real webhook response: the file must belong to this workflow or run.
		await this.binaryDataAccessService.assertIsAllowed(binaryData.id, context.workflowId);
		const headers = isRecord(response.headers) ? response.headers : {};
		return {
			...response,
			body: await this.binaryDataService.getAsBuffer(binaryData),
			headers: {
				...headers,
				'content-type':
					typeof headers['content-type'] === 'string'
						? headers['content-type']
						: binaryData.mimeType,
			},
		};
	}

	/** Returns a release function, or `null` when the limit is full. */
	private claimRunSlot(): (() => void) | null {
		const max = this.workflowsConfig.callableMaxConcurrentRuns;
		if (max !== -1 && this.inFlight >= max) return null;
		this.inFlight++;
		return () => {
			this.inFlight--;
		};
	}

	/** The slot belongs to the execution, not to the call, which can stop waiting first. */
	private async whenFinished(executionId: string): Promise<void> {
		if (!this.activeExecutions.has(executionId)) return;
		await this.activeExecutions.getPostExecutePromise(executionId).catch(() => {});
	}

	/**
	 * Returns `undefined` when the execution already left the active set.
	 * A stop rejects the post-execute promise, so a rejection means `canceled`.
	 */
	private async waitForRun(
		executionId: string,
		waitMs: number,
	): Promise<IRun | 'running' | 'canceled' | undefined> {
		if (!this.activeExecutions.has(executionId)) return undefined;

		let timeoutId: NodeJS.Timeout | undefined;
		const timeout = new Promise<'running'>((resolve) => {
			timeoutId = setTimeout(() => resolve('running'), waitMs);
		});
		try {
			return await Promise.race([
				this.activeExecutions.getPostExecutePromise(executionId).catch(() => 'canceled' as const),
				timeout,
			]);
		} finally {
			clearTimeout(timeoutId);
		}
	}

	/**
	 * Loads the published version (or the saved draft with `draft`) and runs every check that
	 * does not need the input. A preview (`check`, `describe`) does not log a policy denial,
	 * because nothing runs. When a workflow is not published, a preview also checks the draft so
	 * a draft without a supported trigger reports `no_supported_trigger` rather than
	 * `not_published`.
	 */
	private async load(
		projectId: string,
		workflowId: string,
		{
			preview,
			ctx,
			allowDraft = false,
			draft = false,
			supportedTriggers,
		}: {
			preview: boolean;
			ctx?: OperationContext;
			allowDraft?: boolean;
			draft?: boolean;
			supportedTriggers?: readonly SupportedCustomMcpWorkflowTrigger[];
		},
	): Promise<
		| { workflow: WorkflowEntity; trigger: DetectedCallableTrigger; published: boolean }
		| { reason: CallableWorkflowRefusal }
	> {
		let workflow: WorkflowEntity | null;
		let published = true;
		if (draft) {
			workflow = await this.workflowLoader.loadWorkflow(
				projectId,
				{ workflowId, workflowName: '' },
				{ ctx },
			);
		} else {
			const loaded = await this.loadPublished(projectId, workflowId, preview, ctx);
			if ('reason' in loaded) return loaded;
			({ workflow, published } = loaded);
		}
		if (!workflow || !isOwnedBy(workflow, projectId)) return { reason: 'not_found' };

		const incompatibility = checkCallableWorkflowCompatibility(workflow, supportedTriggers);
		if (incompatibility) return { reason: incompatibility };

		if (preview) {
			if (!this.subworkflowPolicyChecker.isCallableByProject(workflow, projectId)) {
				return { reason: 'not_callable' };
			}
			if (!published && !allowDraft) return { reason: 'not_published' };
		} else {
			try {
				await this.subworkflowPolicyChecker.checkForProject(workflow, projectId);
			} catch (error) {
				if (error instanceof SubworkflowPolicyDenialError) return { reason: 'not_callable' };
				throw error;
			}
		}

		const trigger = findCallableTriggerNode(workflow, supportedTriggers);
		if (!trigger) return { reason: 'no_supported_trigger' };
		return { workflow, trigger, published };
	}

	/**
	 * The published version. For a workflow with no published version, a preview gets the draft
	 * with `published: false`, and a run gets `not_published`.
	 */
	private async loadPublished(
		projectId: string,
		workflowId: string,
		preview: boolean,
		ctx?: OperationContext,
	): Promise<
		{ workflow: WorkflowEntity | null; published: boolean } | { reason: CallableWorkflowRefusal }
	> {
		let workflow: WorkflowEntity | null;
		let published = true;
		try {
			workflow = await this.workflowLoader.loadWorkflow(
				projectId,
				{ workflowId, workflowName: '' },
				{ usePublishedVersion: true, ctx },
			);
		} catch (error) {
			if (!(error instanceof CallableWorkflowUnavailableError)) throw error;
			if (error.reason !== 'not_published') return { reason: 'not_found' };
			// Ownership comes first, so only a workflow of the project reports "not published".
			const draft = await this.workflowLoader.loadWorkflow(
				projectId,
				{ workflowId, workflowName: '' },
				{ ctx },
			);
			if (!draft || !isOwnedBy(draft, projectId)) return { reason: 'not_found' };
			if (!preview) return { reason: 'not_published' };
			workflow = draft;
			published = false;
		}
		return { workflow, published };
	}
}

/**
 * A draft run starts at the pinned trigger in the mode `manual`. Engine v2 cannot start a run at a
 * pinned node, so the run uses engine v1, as an `integrated` run does. Only the copy for this run
 * changes: the saved workflow keeps its setting.
 */
function onEngineV1(workflow: WorkflowEntity): IWorkflowBase {
	if (workflow.settings?.engineType === undefined) return workflow;
	const { engineType: _engineType, ...settings } = workflow.settings;
	return { ...workflow, settings };
}

function toRunData(
	workflow: WorkflowEntity,
	projectId: string,
	triggerNode: INode,
	pinData: IPinData,
	draft?: { userId: string },
): IWorkflowExecutionDataProcess {
	return {
		// A draft runs as a test run of the person, so it does not count as a production execution.
		executionMode: draft ? 'manual' : 'integrated',
		// In queue mode, only an `integrated` run gets the full run data back from the worker by
		// default, and the worker reads the person of a manual run from `manualData`.
		...(draft && { userId: draft.userId, forceFullExecutionData: true }),
		// Queue mode sends the job to the worker pool of the project, and lifecycle events name it.
		projectId,
		// The owner's save settings stay. A failed run that is not saved and that ends before the
		// wait reads back as `unknown`.
		workflowData: draft ? onEngineV1(workflow) : workflow,
		startNodes: [{ name: triggerNode.name, sourceData: null }],
		pinData,
		executionData: createRunExecutionData({
			startData: {},
			...(draft && { manualData: { userId: draft.userId } }),
			resultData: { pinData, runData: {} },
			executionData: {
				contextData: {},
				metadata: {},
				nodeExecutionStack: [
					{ node: triggerNode, data: { main: [pinData[triggerNode.name]] }, source: null },
				],
				waitingExecution: {},
				waitingExecutionSource: {},
			},
		}),
	};
}

const RUN_STATUSES: readonly string[] = [
	'running',
	'waiting',
	'canceled',
	'unknown',
] satisfies CallableWorkflowRunStatus[];

function isRunStatus(status: string): status is CallableWorkflowRunStatus {
	return RUN_STATUSES.includes(status);
}

type RunOutcome = DistributiveOmit<CallableWorkflowStartedRun, 'executionId' | 'finished'>;

type CapturedRead =
	| { ok: true; response: IExecuteResponsePromiseData }
	| { ok: false; message: string };

/** The binary file of a Respond to Webhook body in external storage, sent as `{ binaryData }`. */
function storedBinaryData(body: unknown): (IBinaryData & { id: string }) | null {
	if (!isRecord(body) || !isRecord(body.binaryData)) return null;
	const { id, mimeType, data, fileName } = body.binaryData;
	if (typeof id !== 'string' || id.length === 0 || typeof mimeType !== 'string') return null;
	return {
		id,
		mimeType,
		data: typeof data === 'string' ? data : '',
		...(typeof fileName === 'string' ? { fileName } : {}),
	};
}

function toRunOutcome(
	status: string | undefined,
	data: IRunExecutionData | undefined,
	nodes: INode[],
	trigger: DetectedCallableTrigger,
	capturedResponse?: IExecuteResponsePromiseData,
): RunOutcome {
	const normalised = normaliseExecutionStatus(status);
	if (normalised === 'success') {
		// The items of the node that ran last, from all of its main outputs. In a loop, that node
		// is not always the last key of `runData`.
		const runData = data?.resultData?.runData;
		const lastNode = data?.resultData?.lastNodeExecuted;
		const source =
			runData && lastNode && runData[lastNode] ? { [lastNode]: runData[lastNode] } : runData;
		const lastNodeItems = source ? Object.values(collectResultData(source, false))[0] : undefined;
		const items = Array.isArray(lastNodeItems) ? lastNodeItems : [];
		return {
			status: 'success',
			output: resolveCallableTriggerOutput(trigger, items, capturedResponse),
		};
	}
	if (normalised === 'error') {
		const failedNode = nodes.find((node) => node.name === data?.resultData?.lastNodeExecuted);
		return {
			status: 'error',
			error: {
				message: data?.resultData?.error?.message ?? 'The workflow failed.',
				...(failedNode ? { nodeType: failedNode.type } : {}),
			},
		};
	}
	return { status: isRunStatus(normalised) ? normalised : 'unknown' };
}

/** The loader also finds workflows that are only shared with the project. */
function isOwnedBy(workflow: WorkflowEntity, projectId: string): boolean {
	return (
		workflow.shared?.some((s) => s.role === 'workflow:owner' && s.projectId === projectId) ?? false
	);
}
