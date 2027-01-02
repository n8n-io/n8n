import { sleep } from '@n8n/utils/sleep';
import type { Result } from '@n8n/utils/result';
import get from 'lodash/get';
import type {
	Workflow,
	INode,
	IWorkflowExecuteAdditionalData,
	WorkflowExecuteMode,
	IRunExecutionData,
	INodeExecutionData,
	ITaskDataConnections,
	IExecuteData,
	ICredentialDataDecryptedObject,
	CallbackManager,
	IExecuteWorkflowInfo,
	RelatedExecution,
	ExecuteWorkflowData,
	ExecuteAgentInfo,
	ExecuteAgentData,
	ExecuteAgentSource,
	ITaskMetadata,
	ContextType,
	IContextObject,
	IWorkflowDataProxyData,
	ISourceData,
	AiEvent,
	ChunkType,
	NodeConnectionType,
	IExecuteFunctions,
	ExecuteAgentWorkflowContext,
	IDataObject,
	StructuredChunk,
	NodeExecutionHint,
	GatewayCreditsBackupFailureReason,
} from 'n8n-workflow';
import {
	NodeHelpers,
	NodeConnectionTypes,
	WAIT_FOR_SUB_EXECUTION,
	MAX_IN_PROCESS_WAIT_MS,
	WorkflowDataProxy,
	createEnvProviderState,
	applyDynamicCredentialsUsage,
	takeAttachedDynamicCredentialsUsage,
	escalateSubWorkflowRedaction,
	takeAttachedSubWorkflowRedaction,
	isExecutionOutputRedacted,
	CONSOLE_OUTPUT_REDACTED_MESSAGE,
	AI_EVENT_REDACTED_MESSAGE,
	NodeApiError,
} from 'n8n-workflow';
import { UnexpectedError, OperationalError, UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';

import { collectAllowedBinaryDataIds } from '@/binary-data';
import { PLACEHOLDER_EMPTY_EXECUTION_ID } from '@/constants';
import { deepMerge } from '@/utils/deep-merge';

import { NodeExecutionContext } from './node-execution-context';
import {
	buildGatewayCreditsBackupHint,
	type GatewayCreditsBackupContext,
} from './utils/request-helpers/gateway-credits-backup';

/** The parts of an Agent error that the node shows. Node context stores only JSON. */
interface StoredAgentError {
	message: string;
	description?: string;
	httpCode?: string;
	userError?: boolean;
}

interface AgentInvocationState {
	runIndex: number;
	items: Array<{
		threadId: string;
		result?: ExecuteAgentData;
		error?: StoredAgentError;
	}>;
}

function storeAgentError(error: unknown): StoredAgentError {
	if (!(error instanceof Error)) return { message: String(error) };
	const stored: StoredAgentError = { message: error.message };
	if ('description' in error && typeof error.description === 'string')
		stored.description = error.description;
	if ('httpCode' in error && typeof error.httpCode === 'string') stored.httpCode = error.httpCode;
	if (error instanceof UserError) stored.userError = true;
	return stored;
}

/** Rebuild an Agent error after a resume, so the node shows the same details as before. */
function restoreAgentError(node: INode, stored: StoredAgentError): Error {
	const { message, description, httpCode } = stored;
	if (httpCode)
		return new NodeApiError(node, { message, httpCode }, { message, description, httpCode });
	return stored.userError
		? new UserError(message, { description })
		: new OperationalError(message, { description });
}

export class BaseExecuteContext extends NodeExecutionContext {
	constructor(
		workflow: Workflow,
		node: INode,
		additionalData: IWorkflowExecuteAdditionalData,
		mode: WorkflowExecuteMode,
		readonly runExecutionData: IRunExecutionData,
		runIndex: number,
		readonly connectionInputData: INodeExecutionData[],
		readonly inputData: ITaskDataConnections,
		readonly executeData: IExecuteData,
		readonly abortSignal?: AbortSignal,
	) {
		super(workflow, node, additionalData, mode, runExecutionData, runIndex);
	}

	getExecutionContext() {
		return this.runExecutionData.executionData?.runtimeData;
	}

	getExecutionCancelSignal() {
		return this.abortSignal;
	}

	onExecutionCancellation(handler: () => unknown) {
		const fn = () => {
			this.abortSignal?.removeEventListener('abort', fn);
			handler();
		};
		this.abortSignal?.addEventListener('abort', fn);
	}

	onExecutionFinish(handler: () => unknown) {
		this.additionalData.hooks?.addHandler('workflowExecuteAfter', async (fullRunData) => {
			if (fullRunData.status === 'waiting') return;
			try {
				await handler();
			} catch (error) {
				this.logger.warn(`Execution-finish handler of node "${this.node.name}" failed`, {
					error,
				});
			}
		});
	}

	getExecuteData() {
		return this.executeData;
	}

	setMetadata(metadata: ITaskMetadata): void {
		this.executeData.metadata = deepMerge(this.executeData.metadata ?? {}, metadata);
	}

	/**
	 * What the request helpers need for the Gateway credits backup of this node run. A sub-node
	 * shares `executeData` with its root node, so the root node's run tells the editor.
	 * A sub-node gives `onFailed` to put the reason also on its own run.
	 * See `request-helpers/gateway-credits-backup.ts`.
	 */
	protected getGatewayCreditsBackupContext(
		hints?: NodeExecutionHint[],
		onFailed?: (reason: GatewayCreditsBackupFailureReason) => void,
	): GatewayCreditsBackupContext {
		/** The entries that the root node has now, without the failure of this node. */
		const getEntries = () => {
			const { nodes = [], failures = [] } = this.executeData.metadata?.gatewayCreditsFallback ?? {};
			return { nodes, failures: failures.filter(({ node }) => node !== this.node.name) };
		};
		return {
			node: this.node,
			additionalData: this.additionalData,
			logger: this.logger,
			getOwnCredentials: async (type) =>
				await this._getCredentials(type, this.executeData, this.connectionInputData, 0),
			getGatewayCredentials: async (type) => {
				const slot = this.node.credentials?.[type];
				if (!slot) throw new UserError(`Node does not have any credentials set for "${type}"`);
				return await this._getCredentials(
					type,
					this.executeData,
					this.connectionInputData,
					0,
					undefined,
					{ ...slot, __aiGatewayManaged: true },
				);
			},
			markUsed: () => {
				// Each run that used the backup shows the hint. A sub-node can have parallel runs
				// (for example one for each item of a chain), and each run has its own context.
				const hint = buildGatewayCreditsBackupHint(this.node.name);
				if (hints && !hints.some((existing) => existing.message === hint.message)) {
					hints.push(hint);
				}
				// The run of the root node tells the editor once about each node. An earlier failure
				// of the node is not the last word, for example when the SDK sent the request again.
				const { nodes, failures } = getEntries();
				this.setMetadata({
					gatewayCreditsFallback: {
						nodes: [...nodes.filter((name) => name !== this.node.name), this.node.name],
						failures,
						...(!onFailed && { ownFailure: undefined }),
					},
				});
			},
			markFailed: (reason) => {
				onFailed?.(reason);
				// A node can fail more than once, for example for each item. The last reason stays.
				const { nodes, failures } = getEntries();
				this.setMetadata({
					gatewayCreditsFallback: {
						nodes,
						failures: [...failures, { node: this.node.name, reason }],
						...(!onFailed && { ownFailure: reason }),
					},
				});
			},
		};
	}

	/**
	 * Each try of a node starts without the failures of the try before, also when the user runs
	 * a failed execution again. The nodes that used Gateway credits stay, because they spent them.
	 */
	protected clearGatewayCreditsBackupFailures() {
		const { metadata } = this.executeData ?? {};
		if (!metadata?.gatewayCreditsFallback?.failures) return;
		const { nodes } = metadata.gatewayCreditsFallback;
		this.executeData.metadata = { ...metadata, gatewayCreditsFallback: { nodes } };
	}

	getContext(type: ContextType): IContextObject {
		return NodeHelpers.getContext(this.runExecutionData, type, this.node);
	}

	/** Returns if execution should be continued even if there was an error */
	continueOnFail(): boolean {
		const onError = get(this.node, 'onError', undefined);

		if (onError === undefined) {
			return get(this.node, 'continueOnFail', false);
		}

		return ['continueRegularOutput', 'continueErrorOutput'].includes(onError);
	}

	async getCredentials<T extends object = ICredentialDataDecryptedObject>(
		type: string,
		itemIndex: number,
	) {
		return await this._getCredentials<T>(
			type,
			this.executeData,
			this.connectionInputData,
			itemIndex,
		);
	}

	async getRuntimeCredential(alias: string): Promise<IDataObject[string] | undefined> {
		return await this.additionalData.getRuntimeCredential(this.runExecutionData, alias);
	}

	async setRuntimeCredential(alias: string, value: IDataObject[string]): Promise<void> {
		await this.additionalData.setRuntimeCredential(this.runExecutionData, alias, value);
	}

	async putExecutionToWait(
		waitTill: Date,
		options?: { acceptsResumeRequest?: boolean },
	): Promise<void> {
		const waitMs = Math.max(waitTill.getTime() - Date.now(), 0);

		// Suspending a short wait costs a write and a reload, and the tracker polls too
		// slowly to promise an on-time resume.
		if (options?.acceptsResumeRequest === false && waitMs < MAX_IN_PROCESS_WAIT_MS) {
			// A cancelled execution ends the wait, and the step still returns its input.
			return await sleep(waitMs, this.abortSignal).catch(() => undefined);
		}

		this.runExecutionData.waitTill = waitTill;
		if (this.additionalData.setExecutionStatus) {
			this.additionalData.setExecutionStatus('waiting');
		}
	}

	async executeWorkflow(
		workflowInfo: IExecuteWorkflowInfo,
		inputData?: INodeExecutionData[],
		parentCallbackManager?: CallbackManager,
		options?: {
			doNotWaitToFinish?: boolean;
			parentExecution?: RelatedExecution;
			executionMode?: WorkflowExecuteMode;
			returnLastRunOnly?: boolean;
		},
	): Promise<ExecuteWorkflowData> {
		if (options?.parentExecution) {
			// Inject the current execution context into the direct parent's
			// sub-workflow only. Normalize against the placeholder id: during a
			// trigger's webhook phase (e.g. an MCP Trigger tool call) no execution id
			// exists yet, so `getExecutionId()` is `undefined` while the proxied
			// `parentExecution.executionId` is `PLACEHOLDER_EMPTY_EXECUTION_ID`.
			if (
				!options.parentExecution.executionContext &&
				options.parentExecution.executionId ===
					(this.getExecutionId() ?? PLACEHOLDER_EMPTY_EXECUTION_ID)
			) {
				options.parentExecution.executionContext = this.getExecutionContext();
			}
		}
		let result: ExecuteWorkflowData;
		try {
			const binaryDataAccess = await collectAllowedBinaryDataIds(
				inputData ?? [],
				this.additionalData.binaryDataAccess,
				this.workflow,
				this.runExecutionData.binaryDataAccess,
			);
			result = await this.additionalData.executeWorkflow(workflowInfo, this.additionalData, {
				...options,
				binaryDataAccess,
				parentWorkflowId: this.workflow.id,
				inputData,
				parentWorkflowSettings: this.workflow.settings,
				node: this.node,
				parentCallbackManager,
				abortSignal: this.abortSignal,
			});
		} catch (error) {
			// A failed sub-workflow may still have attempted or resolved private credentials
			// before failing; the usage rides on the error so a continue-on-fail parent task
			// still inherits the flags.
			const usage = takeAttachedDynamicCredentialsUsage(error);
			if (usage) applyDynamicCredentialsUsage(this.additionalData, usage);
			// A failed sub-workflow may have produced output before it failed.
			escalateSubWorkflowRedaction(
				this.runExecutionData.executionData?.runtimeData,
				takeAttachedSubWorkflowRedaction(error),
			);
			throw error;
		}

		// The sub-workflow resolved its credentials under its own context; forward the reported
		// usage onto this parent node so its task inherits the flag and redaction covers the
		// embedded output.
		applyDynamicCredentialsUsage(this.additionalData, result);
		// This execution keeps a copy of the sub-workflow's output, so it redacts at least
		// the channels the sub-workflow redacts.
		escalateSubWorkflowRedaction(
			this.runExecutionData.executionData?.runtimeData,
			result.subWorkflowRedaction,
		);

		// If a sub-workflow execution goes into the waiting state
		if (result.waitTill) {
			this.setMetadata({
				waitingChildExecutionIds: [
					...(this.executeData.metadata?.waitingChildExecutionIds ?? []),
					result.executionId,
				],
			});
			// then put the parent workflow execution also into the waiting state,
			// but do not use the sub-workflow `waitTill` to avoid WaitTracker resuming the parent execution at the same time as the sub-workflow
			await this.putExecutionToWait(WAIT_FOR_SUB_EXECUTION);
		}

		return result;
	}

	private prepareAgentInvocation(agentInfo: ExecuteAgentInfo, itemIndex: number) {
		const callerSessionId = agentInfo.sessionId?.trim();
		const supportsSuspension =
			this.node.type === 'n8n-nodes-base.messageAnAgent' &&
			this.node.typeVersion >= 4 &&
			!agentInfo.inlineAgent;
		let invocations: AgentInvocationState | undefined;
		if (supportsSuspension) {
			const context = this.getContext('node');
			const saved: AgentInvocationState | undefined = context.agentInvocations;
			invocations =
				saved?.runIndex === this.runIndex ? saved : { runIndex: this.runIndex, items: [] };
			context.agentInvocations = invocations;
			this.setMetadata({ resumeMode: 'reexecute' });
		}
		const previous = invocations?.items[itemIndex];
		if (previous?.error) throw restoreAgentError(this.node, previous.error);
		const threadId = previous?.threadId ?? (callerSessionId || randomUUID());
		if (invocations) {
			invocations.items[itemIndex] = { ...previous, threadId };
		}

		return { supportsSuspension, invocations, previous, threadId, callerSessionId };
	}

	private getAgentWorkflowInput(agentInfo: ExecuteAgentInfo, itemIndex: number) {
		const inputDataScope = agentInfo.inputDataScope ?? 'item';
		const mainBranches = this.inputData?.main ?? [];
		const primaryBranch = mainBranches[0] ?? [];
		// 'all' exposes every input item across all main branches; otherwise scope
		// to the current item from the primary branch (empty when itemIndex is out
		// of range — defensive).
		const scopedInput =
			inputDataScope === 'all'
				? mainBranches.flatMap((branch) => branch ?? [])
				: itemIndex < primaryBranch.length
					? [primaryBranch[itemIndex]]
					: [];

		return { inputDataScope, scopedInput };
	}

	async executeAgent(
		agentInfo: ExecuteAgentInfo,
		message: string,
		executionId: string,
		itemIndex: number,
	): Promise<ExecuteAgentData> {
		const runAgent = this.additionalData.executeAgent;
		if (!runAgent) {
			throw new OperationalError('Agent execution is not available in this context');
		}

		let source: ExecuteAgentSource;
		if (agentInfo.inlineAgent) {
			source = { inlineAgent: agentInfo.inlineAgent };
		} else if (agentInfo.agentId) {
			source = { agentId: agentInfo.agentId };
		} else {
			throw new OperationalError('Either an agent id or an inline agent definition is required');
		}

		const { supportsSuspension, invocations, previous, threadId, callerSessionId } =
			this.prepareAgentInvocation(agentInfo, itemIndex);
		if (previous?.result && !previous.result.waiting) return previous.result;
		const { inputDataScope, scopedInput } = this.getAgentWorkflowInput(agentInfo, itemIndex);

		const workflowContext: ExecuteAgentWorkflowContext = {
			...(supportsSuspension && { supportsSuspension: true }),
			...(previous?.result?.waiting && { continuation: previous.result.waiting }),
			workflowId: this.workflow.id,
			workflowName: this.workflow.name,
			callingNodeName: this.node.name,
			callingNodeId: this.node.id,
			inputData: scopedInput,
			inputDataScope,
			exposeWorkflowData: agentInfo.exposeWorkflowData ?? false,
			hasCallerSessionId: Boolean(callerSessionId),
			nodes: Object.values(this.workflow.nodes).map(({ name, type }) => ({ name, type })),
			runExecutionData: this.runExecutionData,
			...(this.abortSignal ? { abortSignal: this.abortSignal } : {}),
		};

		const sendResponseChunk =
			agentInfo.enableStreaming !== false &&
			agentInfo.outputSchema === undefined &&
			this.isStreaming()
				? async (type: 'begin' | 'item' | 'end' | 'error', content?: string) =>
						await this.sendChunk(type, itemIndex, content)
				: undefined;

		return await this.runAgentInvocation(
			async () =>
				await runAgent(
					source,
					message,
					executionId,
					threadId,
					this.additionalData,
					this.additionalData.rootExecutionMode ?? this.getMode(),
					agentInfo.outputSchema,
					workflowContext,
					{
						nodeId: this.node.id,
						nodeName: this.node.name,
						runIndex: this.runIndex,
						itemIndex,
						...(sendResponseChunk ? { sendResponseChunk } : {}),
					},
				),
			invocations,
			threadId,
			itemIndex,
		);
	}

	private async runAgentInvocation(
		run: () => Promise<ExecuteAgentData>,
		invocations: AgentInvocationState | undefined,
		threadId: string,
		itemIndex: number,
	): Promise<ExecuteAgentData> {
		let result: ExecuteAgentData;
		try {
			result = await run();
		} catch (error) {
			if (invocations) {
				invocations.items[itemIndex] = { threadId, error: storeAgentError(error) };
			}
			throw error;
		}
		if (invocations) {
			invocations.items[itemIndex] = { threadId, result };
			this.setMetadata({
				waitingChildExecutionIds: result.waiting?.executionIds,
			});
			if (result.waiting) await this.putExecutionToWait(WAIT_FOR_SUB_EXECUTION);
		}
		return result;
	}

	isStreaming(): boolean {
		const handlers = this.additionalData.hooks?.handlers?.sendChunk?.length;
		const hasHandlers = handlers !== undefined && handlers > 0;
		const streamingEnabled = this.additionalData.streamingEnabled === true;
		const executionModeSupportsStreaming = ['manual', 'webhook', 'integrated', 'chat'];

		return hasHandlers && executionModeSupportsStreaming.includes(this.mode) && streamingEnabled;
	}

	async sendChunk(
		type: ChunkType,
		itemIndex: number,
		content?: IDataObject | string,
	): Promise<void> {
		const metadata = {
			nodeId: this.node.id,
			nodeName: this.node.name,
			itemIndex,
			runIndex: this.runIndex,
			timestamp: Date.now(),
		};

		const parsedContent = typeof content === 'string' ? content : JSON.stringify(content);

		const message: StructuredChunk = {
			type,
			content: parsedContent,
			metadata,
		};

		await this.additionalData.hooks?.runHook('sendChunk', [message]);
	}

	async getExecutionDataById(executionId: string): Promise<IRunExecutionData | undefined> {
		return await this.additionalData.getRunExecutionData(executionId);
	}

	protected getInputItems(inputIndex: number, connectionType: NodeConnectionType) {
		const inputData = this.inputData[connectionType];
		if (inputData.length < inputIndex) {
			throw new UnexpectedError('Could not get input with given index', {
				extra: { inputIndex, connectionType },
			});
		}

		const allItems = inputData[inputIndex] as INodeExecutionData[] | null | undefined;
		if (allItems === null) {
			throw new UnexpectedError('Input index was not set', {
				extra: { inputIndex, connectionType },
			});
		}

		return allItems;
	}

	getInputSourceData(inputIndex = 0, connectionType = NodeConnectionTypes.Main): ISourceData {
		if (this.executeData?.source === null) {
			// Should never happen as n8n sets it automatically
			throw new UnexpectedError('Source data is missing');
		}
		return this.executeData.source[connectionType][inputIndex]!;
	}

	getWorkflowDataProxy(itemIndex: number): IWorkflowDataProxyData {
		return new WorkflowDataProxy(
			this.workflow,
			this.runExecutionData,
			this.runIndex,
			itemIndex,
			this.node.name,
			this.connectionInputData,
			{},
			this.mode,
			this.additionalKeys,
			this.executeData,
		).getDataProxy();
	}

	/**
	 * Console output and AI event payloads never pass through the execution-data
	 * redaction pipeline, so the push, stdout and log-streaming sinks gate on this
	 * before emitting. Fails closed: an error while resolving the policy redacts
	 * rather than emits.
	 */
	isConsoleOutputRedacted(): boolean {
		return isExecutionOutputRedacted(this.runExecutionData, this.workflow.settings, this.mode);
	}

	/**
	 * `args` unchanged, or just the redaction marker when console output is
	 * redacted for this run. Shared by the stdout branch of `logNodeOutput` in
	 * `ExecuteContext` and `SupplyDataContext`.
	 */
	protected redactedConsoleArgs(args: unknown[]): unknown[] {
		return this.isConsoleOutputRedacted() ? [CONSOLE_OUTPUT_REDACTED_MESSAGE] : args;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	sendMessageToUI(...args: any[]): void {
		if (this.mode !== 'manual') {
			return;
		}
		if (this.isConsoleOutputRedacted()) {
			args = [CONSOLE_OUTPUT_REDACTED_MESSAGE];
		}
		try {
			if (this.additionalData.sendDataToUI) {
				args = args.map((arg) => {
					if (arg === null || arg === undefined) return String(arg);

					// prevent invalid dates from being logged as null
					// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
					if (arg.isLuxonDateTime && arg.invalidReason) return { ...arg };

					// log valid dates in human readable format, as in browser
					// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument
					if (arg.isLuxonDateTime) return new Date(arg.ts).toString();
					if (arg instanceof Date) return arg.toString();

					// eslint-disable-next-line @typescript-eslint/no-unsafe-return
					return arg;
				});

				this.additionalData.sendDataToUI('sendConsoleMessage', {
					source: `[Node: "${this.node.name}"]`,
					messages: args,
				});
			}
		} catch (error) {
			// eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
			this.logger.warn(`There was a problem sending message to UI: ${error.message}`);
		}
	}

	logAiEvent(eventName: AiEvent, msg: string) {
		return this.additionalData.logAiEvent(eventName, {
			executionId: this.additionalData.executionId ?? 'unsaved-execution',
			nodeName: this.node.name,
			workflowName: this.workflow.name ?? 'Unnamed workflow',
			nodeType: this.node.type,
			workflowId: this.workflow.id ?? 'unsaved-workflow',
			// The payload holds prompts, completions and tool I/O, which the
			// log-streaming sink would otherwise carry unredacted.
			msg: this.isConsoleOutputRedacted() ? AI_EVENT_REDACTED_MESSAGE : msg,
		});
	}

	async startJob<T = unknown, E = unknown>(
		jobType: string,
		settings: unknown,
		itemIndex: number,
	): Promise<Result<T, E>> {
		return await this.additionalData.startRunnerTask<T, E>(
			this.additionalData,
			jobType,
			settings,
			this as IExecuteFunctions,
			this.inputData,
			this.node,
			this.workflow,
			this.runExecutionData,
			this.runIndex,
			itemIndex,
			this.node.name,
			this.connectionInputData,
			{},
			this.mode,
			createEnvProviderState(),
			this.executeData,
		);
	}

	getRunnerStatus(taskType: string): { available: true } | { available: false; reason?: string } {
		return this.additionalData.getRunnerStatus?.(taskType) ?? { available: true };
	}
}
