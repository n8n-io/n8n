import {
	getWorkflowToolIncompatibilityReason,
	type AppDescribedWorkflowBinding,
	type AppJsonSchema,
	type AppRuntimeCredentialConnection,
	type AppWorkflowBinding,
	type AppWorkflowRunResult,
	type AppWorkflowRunStatus,
} from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	AppRuntimeError,
	AppsConfig,
	AppWorkflowPort,
	type AppCallContext,
} from '@n8n/backend-module-apps';
import { GlobalConfig } from '@n8n/config';
import type { User, WorkflowEntity } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import {
	createRunExecutionData,
	getExecutableNodeNames,
	isTerminalExecutionStatus,
	mapConnectionsByDestination,
	type CredentialCheckStatus,
	type ExecutionStatus,
	type IDataObject,
	type INode,
	type IPinData,
	type IRun,
	type IRunExecutionData,
	type IWorkflowExecutionDataProcess,
	type IWorkflowSettings,
} from 'n8n-workflow';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { ActiveExecutions } from '@/active-executions';
import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import { toSaveSettings, type ExecutionSaveSettings } from '@/execution-lifecycle/to-save-settings';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import { WorkflowRunner } from '@/workflow-runner';
import {
	detectTriggerNode,
	inferInputSchema,
	isPassthroughTrigger,
	validateCompatibility,
} from '@/workflows/callable/callable-workflow-input';
import { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';
import {
	collectResultData,
	normaliseExecutionStatus,
} from '@/workflows/callable/callable-workflow-result';
import { CallableWorkflowUnavailableError } from '@/workflows/callable/callable-workflow-unavailable.error';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { inferOutputSchema, sampleOutputItems, UNKNOWN_OUTPUT_SCHEMA } from './infer-output-schema';

/** The only node whose error text is written for the workflow's users, so it can reach them. */
const STOP_AND_ERROR_NODE_TYPE = 'n8n-nodes-base.stopAndError';
const GENERIC_FAILURE_MESSAGE = 'The workflow failed.';
const PASSTHROUGH_INPUT_SCHEMA: AppJsonSchema = { type: 'object', additionalProperties: true };

/** Execution metadata keys. They identify app traffic and the visitor who started a run. */
const META_APP_ID = 'appId';
const META_BINDING_KEY = 'appBindingKey';
const META_VISITOR = 'appVisitor';
const META_DISCARD = 'appDiscardAfterRead';

type RunOutcome = Extract<keyof ExecutionSaveSettings, 'success' | 'error'>;

function unsavedOutcomes(settings: IWorkflowSettings | undefined): RunOutcome[] {
	const save = toSaveSettings(settings);
	const isSaved = (value: ExecutionSaveSettings[RunOutcome]) => value === true || value === 'all';
	const outcomes: RunOutcome[] = [];
	if (!isSaved(save.success)) outcomes.push('success');
	if (!isSaved(save.error)) outcomes.push('error');
	return outcomes;
}

function parseOutcomes(value: string | undefined): RunOutcome[] {
	return (value?.split(',') ?? []).filter(
		(outcome): outcome is RunOutcome => outcome === 'success' || outcome === 'error',
	);
}

const RUN_STATUSES: readonly string[] = [
	'success',
	'error',
	'waiting',
	'canceled',
	'running',
	'unknown',
] satisfies AppWorkflowRunStatus[];

function isRunStatus(status: string): status is AppWorkflowRunStatus {
	return RUN_STATUSES.includes(status);
}

function visitorTag(ctx: AppCallContext): string {
	return `user:${ctx.userId}`;
}

function isDataObject(value: unknown): value is IDataObject {
	return isRecord(value);
}

/** Leaves out credential IDs and revoke links. Only the connect link is for the visitor. */
function toCredentialConnection(status: CredentialCheckStatus): AppRuntimeCredentialConnection {
	return {
		name: status.credentialName,
		type: status.credentialType,
		status: status.status,
		...(status.status === 'missing' && status.authorizationUrl
			? { connectUrl: status.authorizationUrl }
			: {}),
		...(status.iconUrl ? { iconUrl: status.iconUrl } : {}),
	};
}

/**
 * Maps every reason a bound workflow cannot run to a visitor-safe refusal.
 * The original messages name the nodes of a private workflow, so they stay on the server.
 */
function toRuntimeError(error: unknown): Error {
	if (!(error instanceof CallableWorkflowUnavailableError)) return ensureError(error);
	switch (error.reason) {
		case 'not_published':
			return new AppRuntimeError(
				409,
				'workflow_not_published',
				'The bound workflow is not published. Publish it so the app can run it.',
			);
		case 'not_found':
			return new AppRuntimeError(
				404,
				'resource_missing',
				'The bound workflow is no longer in the app project.',
			);
		case 'incompatible':
			return new AppRuntimeError(
				409,
				'workflow_incompatible',
				'The bound workflow cannot run from an app. Check its trigger and nodes in n8n.',
			);
	}
}

/** Workflow runs for app bindings. Runs act as the app project, like an agent workflow tool. */
@Service()
export class AppWorkflowAdapter extends AppWorkflowPort {
	/**
	 * Executions that app requests started and that still run. `integrated` runs
	 * skip the instance concurrency queue, so app runs need their own cap.
	 */
	private inFlight = 0;

	constructor(
		private readonly workflowLoader: CallableWorkflowLoader,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly workflowService: WorkflowService,
		private readonly subworkflowPolicyChecker: SubworkflowPolicyChecker,
		private readonly workflowRunner: WorkflowRunner,
		private readonly activeExecutions: ActiveExecutions,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly appsConfig: AppsConfig,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly moduleRegistry: ModuleRegistry,
	) {
		super();
	}

	async assertCanBind(user: User, projectId: string, binding: AppWorkflowBinding) {
		const workflow = await this.workflowFinder.findWorkflowForUser(binding.workflowId, user, [
			'workflow:execute',
		]);
		if (!workflow) {
			throw new NotFoundError(
				`Binding "${binding.key}": you cannot run workflow "${binding.workflowId}".`,
			);
		}
		const ownerProjectId = workflow.shared.find((s) => s.role === 'workflow:owner')?.projectId;
		if (ownerProjectId !== projectId) {
			throw new BadRequestError(
				`Binding "${binding.key}": workflow "${workflow.name}" must be in the app project.`,
			);
		}
		const incompatibility = getWorkflowToolIncompatibilityReason(workflow);
		if (incompatibility) {
			throw new BadRequestError(
				`Binding "${binding.key}": workflow "${workflow.name}" cannot run from an app (${incompatibility.reason}).`,
			);
		}
	}

	async canPublish(user: User, _projectId: string, binding: AppWorkflowBinding) {
		const workflow = await this.workflowFinder.findWorkflowForUser(binding.workflowId, user, [
			'workflow:publish',
		]);
		return workflow !== null;
	}

	async getPublishState(projectId: string, binding: AppWorkflowBinding) {
		const draft = await this.workflowLoader.loadWorkflow(projectId, {
			workflowId: binding.workflowId,
			workflowName: '',
		});
		if (!draft || getWorkflowToolIncompatibilityReason(draft) !== null) return null;
		const published = draft.activeVersionId !== null;
		return {
			name: draft.name,
			published,
			hasChanges: published && draft.versionId !== draft.activeVersionId,
		};
	}

	async publish(user: User, _projectId: string, binding: AppWorkflowBinding) {
		await this.workflowService.activateWorkflow(user, binding.workflowId, {
			publishHistory: 'latestActivation',
		});
	}

	async describe(
		projectId: string,
		binding: AppWorkflowBinding,
	): Promise<AppDescribedWorkflowBinding | null> {
		const loaded = await this.loadForDescribe(projectId, binding.workflowId);
		if (!loaded || getWorkflowToolIncompatibilityReason(loaded.workflow) !== null) return null;
		const { workflow, published } = loaded;
		const trigger = detectTriggerNode(workflow);
		// Only passthrough accepts arbitrary keys. A non-passthrough trigger with an
		// empty declaration forwards nothing, so it must not be advertised as open.
		const passthrough = isPassthroughTrigger(trigger.node);
		return {
			...binding,
			name: workflow.name,
			published,
			input: passthrough
				? PASSTHROUGH_INPUT_SCHEMA
				: this.inputJsonSchema(trigger.node, trigger.triggerType),
			output: await this.inferOutput(workflow.id),
		};
	}

	async run(
		ctx: AppCallContext,
		workflowId: string,
		input: unknown,
	): Promise<AppWorkflowRunResult> {
		const workflow = await this.loadPublished(ctx.projectId, workflowId);

		try {
			validateCompatibility(workflow);
		} catch (error) {
			throw toRuntimeError(error);
		}

		try {
			await this.subworkflowPolicyChecker.checkForProject(workflow, ctx.projectId);
		} catch (error) {
			if (error instanceof SubworkflowPolicyDenialError) {
				throw new AppRuntimeError(
					403,
					'workflow_not_callable',
					'The bound workflow does not allow this app to call it. Check its "This workflow can be called by" setting.',
				);
			}
			throw error;
		}

		const trigger = detectTriggerNode(workflow);
		const parsed = inferInputSchema(trigger.node, trigger.triggerType).safeParse(input);
		if (!parsed.success || !isDataObject(parsed.data)) {
			throw AppRuntimeError.invalidInput(
				'The request body does not match the workflow inputs.',
				parsed.success ? undefined : parsed.error,
			);
		}

		await this.assertCredentialsConnected(ctx, workflow, trigger.node);

		return await this.execute(ctx, workflow, trigger.node, parsed.data);
	}

	/**
	 * Refuses the run before it starts when the visitor has not connected an
	 * end-user credential that the run can reach. The error carries connect links.
	 */
	private async assertCredentialsConnected(
		ctx: AppCallContext,
		workflow: WorkflowEntity,
		triggerNode: INode,
	) {
		if (!ctx.runnerIdentity || !this.moduleRegistry.isActive('dynamic-credentials')) return;

		const reachable = getExecutableNodeNames(
			workflow.connections,
			mapConnectionsByDestination(workflow.connections),
			triggerNode.name,
		);
		const rootNodes = workflow.nodes.filter((node) => reachable.has(node.name));

		const { CredentialCheckProxyService } = await import(
			'@/modules/dynamic-credentials.ee/services/credential-check-proxy.service.js'
		);
		const result = await Container.get(CredentialCheckProxyService).checkCredentialStatus(
			workflow.id,
			{ credentials: ctx.runnerIdentity },
			{ rootNodes },
		);
		if (result.readyToExecute) return;

		throw AppRuntimeError.credentialsRequired(result.credentials.map(toCredentialConnection));
	}

	async getRun(
		ctx: AppCallContext,
		workflowId: string,
		executionId: string,
	): Promise<AppWorkflowRunResult> {
		const notFound = new AppRuntimeError(404, 'run_not_found', 'The run was not found.');
		if (!/^\d+$/.test(executionId)) throw notFound;
		const execution = await this.executionPersistence.findSingleExecution(executionId, {
			includeData: true,
			unflattenData: true,
		});
		const metadata = execution?.data?.resultData?.metadata;
		if (
			!execution ||
			execution.workflowId !== workflowId ||
			metadata?.[META_APP_ID] !== ctx.appId ||
			metadata?.[META_BINDING_KEY] !== ctx.bindingKey ||
			metadata?.[META_VISITOR] !== visitorTag(ctx)
		) {
			throw notFound;
		}
		if (execution.status === 'running' || execution.status === 'new') {
			return { executionId, status: 'running' };
		}
		const result = this.toRunResult(
			ctx,
			executionId,
			execution.status,
			execution.data,
			execution.workflowData.nodes,
		);
		await this.discardIfUnsaved(
			executionId,
			execution.status,
			parseOutcomes(metadata?.[META_DISCARD]),
		);
		return result;
	}

	private async execute(
		ctx: AppCallContext,
		workflow: WorkflowEntity,
		triggerNode: INode,
		input: IDataObject,
	): Promise<AppWorkflowRunResult> {
		const pinData: IPinData = { [triggerNode.name]: [{ json: input }] };
		const discard = unsavedOutcomes(workflow.settings);
		const runData: IWorkflowExecutionDataProcess = {
			executionMode: 'integrated',
			// End-user credentials resolve as the visitor, not as the app project.
			encryptedRunnerIdentity: ctx.runnerIdentity,
			workflowData: {
				...workflow,
				// Read from the row (queue mode, `getRun`); `discardIfUnsaved` removes it after.
				settings: {
					...workflow.settings,
					saveDataSuccessExecution: 'all',
					saveDataErrorExecution: 'all',
				},
			},
			startNodes: [{ name: triggerNode.name, sourceData: null }],
			pinData,
			executionData: createRunExecutionData({
				startData: {},
				resultData: {
					pinData,
					runData: {},
					metadata: {
						[META_APP_ID]: ctx.appId,
						[META_BINDING_KEY]: ctx.bindingKey,
						[META_VISITOR]: visitorTag(ctx),
						...(discard.length > 0 ? { [META_DISCARD]: discard.join(',') } : {}),
					},
				},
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

		const release = this.claimRunSlot();
		let executionId: string;
		try {
			executionId = await this.workflowRunner.run(runData);
		} catch (error) {
			release();
			throw error;
		}
		this.releaseWhenFinished(executionId, release);
		const run = await this.waitForRun(executionId);
		if (run === 'running') return { executionId, status: 'running' };

		const execution =
			run ??
			(await this.executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			}));
		if (!execution) return { executionId, status: 'unknown', output: [] };

		const result = this.toRunResult(
			ctx,
			executionId,
			execution.status,
			execution.data,
			workflow.nodes,
		);
		await this.discardIfUnsaved(executionId, execution.status, discard);
		return result;
	}

	private async discardIfUnsaved(
		executionId: string,
		status: ExecutionStatus | undefined,
		discard: RunOutcome[],
	) {
		if (!isTerminalExecutionStatus(status)) return;
		if (!discard.includes(status === 'success' ? 'success' : 'error')) return;
		try {
			await this.executionPersistence.hardDeleteById(executionId);
		} catch (error) {
			this.logger.warn('Could not delete an app run that the workflow does not save.', {
				executionId,
				error: ensureError(error),
			});
		}
	}

	private toRunResult(
		ctx: AppCallContext,
		executionId: string,
		status: string | undefined,
		data: IRunExecutionData | undefined,
		nodes: INode[],
	): AppWorkflowRunResult {
		const normalised = normaliseExecutionStatus(status);
		const runStatus = isRunStatus(normalised) ? normalised : 'unknown';
		if (runStatus === 'success') {
			// The last node's items, from all of its main outputs.
			const runData = data?.resultData?.runData;
			const output = runData ? (Object.values(collectResultData(runData, false))[0] ?? []) : [];
			return { executionId, status: runStatus, output };
		}

		this.logger.warn('App workflow run did not succeed.', {
			appId: ctx.appId,
			bindingKey: ctx.bindingKey,
			executionId,
			status: runStatus,
		});
		const failure: AppWorkflowRunResult = { executionId, status: runStatus, output: [] };
		if (runStatus !== 'error') return failure;
		// The raw error can name hosts, tables, and credentials of a private workflow.
		const rawError = data?.resultData?.error?.message;
		const failedNode = nodes.find((node) => node.name === data?.resultData.lastNodeExecuted);
		const error =
			failedNode?.type === STOP_AND_ERROR_NODE_TYPE && rawError
				? rawError
				: GENERIC_FAILURE_MESSAGE;
		return { ...failure, error };
	}

	private async loadPublished(projectId: string, workflowId: string): Promise<WorkflowEntity> {
		try {
			const workflow = await this.workflowLoader.loadWorkflow(
				projectId,
				{ workflowId, workflowName: '' },
				{ usePublishedVersion: true },
			);
			if (!workflow) {
				throw new AppRuntimeError(
					404,
					'resource_missing',
					'The bound workflow is no longer in the app project.',
				);
			}
			return workflow;
		} catch (error) {
			throw toRuntimeError(error);
		}
	}

	/** Uses the runtime loader, so describe sees the nodes that a run uses. */
	private async loadForDescribe(
		projectId: string,
		workflowId: string,
	): Promise<{ workflow: WorkflowEntity; published: boolean } | null> {
		const reference = { workflowId, workflowName: '' };
		try {
			const workflow = await this.workflowLoader.loadWorkflow(projectId, reference, {
				usePublishedVersion: true,
			});
			return workflow && { workflow, published: true };
		} catch (error) {
			if (!(error instanceof CallableWorkflowUnavailableError)) throw error;
			// A workflow that cannot run is described as missing, with a warning for the editor.
			if (error.reason !== 'not_published') return null;
			const draft = await this.workflowLoader.loadWorkflow(projectId, reference);
			return draft && { workflow: draft, published: false };
		}
	}

	private inputJsonSchema(triggerNode: INode, triggerType: string): AppJsonSchema {
		const generated: unknown = zodToJsonSchema(inferInputSchema(triggerNode, triggerType));
		if (!isRecord(generated)) return PASSTHROUGH_INPUT_SCHEMA;
		const { type, properties, required, additionalProperties } = generated;
		return { type, properties, ...(required ? { required } : {}), additionalProperties };
	}

	/**
	 * Only key names and types leave `inferOutputSchema`, never values. The workflow
	 * is already confirmed to be in the app project, so the workflow ID scopes the query.
	 */
	private async inferOutput(workflowId: string): Promise<AppJsonSchema> {
		const [execution] = await this.executionPersistence.findMultipleExecutions(
			{
				select: ['id', 'mode', 'startedAt', 'stoppedAt', 'workflowId', 'jsonSizeBytes'],
				where: { workflowId, status: 'success' },
				order: { id: 'DESC' },
				take: 1,
			},
			{
				includeData: true,
				unflattenData: true,
				maxDataSizeBytes: this.globalConfig.executions.maxDisplaySize,
			},
		);
		return (
			(execution && inferOutputSchema(sampleOutputItems(execution.data))) ?? UNKNOWN_OUTPUT_SCHEMA
		);
	}

	/** Returns a release function. Calling it more than once frees the slot once. */
	private claimRunSlot(): () => void {
		const max = this.appsConfig.apiMaxConcurrentRuns;
		if (max > 0 && this.inFlight >= max) {
			throw new AppRuntimeError(
				429,
				'too_many_requests',
				'Too many workflow runs are in progress. Try again in a moment.',
			);
		}
		this.inFlight++;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.inFlight--;
		};
	}

	/**
	 * The slot belongs to the execution, not to the request. A request can stop
	 * waiting after `apiRunWaitMs` while the execution keeps running.
	 */
	private releaseWhenFinished(executionId: string, release: () => void) {
		if (!this.activeExecutions.has(executionId)) {
			release();
			return;
		}
		this.activeExecutions.getPostExecutePromise(executionId).then(release, release);
	}

	/** Returns `undefined` when the execution already left the active set. */
	private async waitForRun(executionId: string): Promise<IRun | 'running' | undefined> {
		if (!this.activeExecutions.has(executionId)) return undefined;

		let timeoutId: NodeJS.Timeout | undefined;
		const timeout = new Promise<'running'>((resolve) => {
			timeoutId = setTimeout(() => resolve('running'), this.appsConfig.apiRunWaitMs);
		});
		try {
			return await Promise.race([
				this.activeExecutions.getPostExecutePromise(executionId),
				timeout,
			]);
		} finally {
			clearTimeout(timeoutId);
		}
	}
}
