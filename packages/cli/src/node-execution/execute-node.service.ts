import { Logger } from '@n8n/backend-common';
import { WorkflowEntity, WorkflowRepository } from '@n8n/db';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { sleep } from '@n8n/utils/sleep';
import { InstanceSettings } from 'n8n-core';
import { createRunExecutionData, NodeError, TimeoutExecutionCancelledError } from 'n8n-workflow';
import type {
	IBinaryData,
	IBinaryKeyData,
	IDataObject,
	INode,
	INodeCredentials,
	INodeExecutionData,
	INodeParameters,
	INodeType,
	IRedactedErrorInfo,
} from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { ActiveExecutions } from '@/active-executions';
import { CredentialsFinderService, EventService } from '@n8n/backend-services';
import { BadRequestError, BaseError, ForbiddenError } from '@n8n/errors';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import {
	getExecutionRedaction,
	loadExecutionForViewer,
} from '@/executions/execution-viewer-reader';
import {
	findCredentialRefusal,
	findOwnAccessCredentialRefusal,
} from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';
import { OwnershipService } from '@/services/ownership.service';
import { toUserLike } from '@/utils/to-user-like';
import { WorkflowRunner } from '@/workflow-runner';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';
import { getWorkflowProjectDetailsSafe } from '@/workflows/utils';

export const DEFAULT_EXECUTE_NODE_TIMEOUT_MS = 30_000;
export const MAX_EXECUTE_NODE_TIMEOUT_MS = 600_000;

const NODE_NAME = 'Node';
const MULTI_MAIN_POLL_INTERVAL_MS = 1_000;

/** Mirrors a workflow-sdk node (`{ type, version, config }`) so callers can
 *  pass a node they are building verbatim. */
export interface ExecuteNodeRequest {
	type: string;
	version: number;
	config: {
		parameters: INodeParameters;
		credentials?: INodeCredentials;
	};
	/**
	 * Input items. The `binary` entries of an item point to bytes that n8n
	 * already stores, so nothing is copied.
	 */
	input?: Array<{ json: IDataObject; binary?: IBinaryKeyData }>;
	/**
	 * The stored binaries that the node can read without an owner check. A node
	 * reads a stored binary only when its workflow owns it or the run grants it,
	 * and the temporary workflow owns none. Grant only the binaries that the
	 * caller resolved for the user, such as conversation files.
	 */
	binaryDataAccess?: string[];
	/**
	 * Keep the files of the output items. The temporary execution and its binary
	 * data are deleted after the run, so the callback must copy the bytes. It
	 * runs only for a successful run whose data is not redacted.
	 */
	storeOutputFiles?: (
		items: INodeExecutionData[],
		source: ExecuteNodeFileSource,
	) => Promise<ExecuteNodeStoredFiles>;
	timeoutMs?: number;
	projectId: string;
}

/** The temporary workflow run that returned the output files. */
export interface ExecuteNodeFileSource {
	workflowId: string;
	/** The stored binaries that the run had read access to without an owner check. */
	grantedBinaryIds?: string[];
}

/** The output files that `storeOutputFiles` kept, and the files it skipped. */
export interface ExecuteNodeStoredFiles {
	files?: Array<{ fileId: string; fileName: string; mimeType: string; sizeBytes: number }>;
	/** `files` has a cap; `total` counts all the skipped files. */
	skippedFiles?: { total: number; files: Array<{ fileName: string; reason: string }> };
	/** The fileId of an output binary that has a stored file, for its output item. */
	fileIdOf?: (binary: IBinaryData) => string | undefined;
}

export interface ExecuteNodeOutputItem {
	json: IDataObject;
	binary?: Record<
		string,
		{ fileName?: string; mimeType?: string; fileSize?: string; fileId?: string }
	>;
}

export interface ExecuteNodeError {
	message: string;
	description?: string;
	nodeErrorType?: string;
	/**
	 * n8n refused the run before it started. The message and the description
	 * are n8n's own text, not data from the node or the service it calls.
	 */
	refused?: true;
}

export type ExecuteNodeResult =
	| ({ status: 'success'; output: ExecuteNodeOutputItem[][] } & Omit<
			ExecuteNodeStoredFiles,
			'fileIdOf'
	  >)
	| { status: 'error'; error: ExecuteNodeError }
	/**
	 * n8n redacted the run's data for the user, the same way the executions API
	 * does. Only the outcome, the redaction reason and the error type remain.
	 */
	| { status: 'redacted'; failed: boolean; reason: string; error?: IRedactedErrorInfo };

/**
 * Executes a single node standalone with real credentials and caller-supplied
 * input items.
 *
 * Runs through `WorkflowRunner` so the configured isolation applies — in queue
 * mode node code runs on a worker, never in a process the engine would not run
 * it in (task runners only isolate Code-node scripts). `WorkflowRunner`
 * requires a persisted workflow row (FK on `execution_entity.workflowId`), so
 * an archived single-node workflow is created per run — the chat-hub pattern —
 * and deleted afterwards.
 *
 * `findCredentialForUser` is the caller-facing authorization gate; nothing
 * downstream re-checks per user. The temp workflow is created in the caller's
 * `projectId` (the Instance AI conversation's project), and the engine's
 * project-level check runs against it, so credentials shared with that project
 * are usable while anything else fails at run start (fails closed).
 */
@Service()
export class ExecuteNodeService {
	constructor(
		private readonly nodeTypes: NodeTypes,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly logger: Logger,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowRunner: WorkflowRunner,
		private readonly activeExecutions: ActiveExecutions,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly instanceSettings: InstanceSettings,
		private readonly deprecatedNodesValidationService: DeprecatedNodesValidationService,
		private readonly eventService: EventService,
		private readonly ownershipService: OwnershipService,
	) {}

	async run(user: User, request: ExecuteNodeRequest): Promise<ExecuteNodeResult> {
		const nodeType = this.resolveNodeType(request.type, request.version);
		this.assertExecutable(nodeType, request.type);

		const credentials = request.config.credentials
			? this.normalizeCredentials(request.config.credentials)
			: undefined;
		await this.checkCredentialAccess(user, credentials);

		const node = this.buildNode(request, credentials);
		this.deprecatedNodesValidationService.validateOnCreate([node]);
		const timeoutMs = Math.min(
			request.timeoutMs ?? DEFAULT_EXECUTE_NODE_TIMEOUT_MS,
			MAX_EXECUTE_NODE_TIMEOUT_MS,
		);
		const inputItems: INodeExecutionData[] = request.input ?? [{ json: {} }];

		const workflow = await this.createTemporaryWorkflow(request.projectId, node, timeoutMs);
		try {
			// The project check lets an Owner or Admin use any personal credential in
			// their personal project, but redaction would hide the result of such a run.
			const refusal =
				(await findCredentialRefusal(workflow.id, [node], user.id)) ??
				(await findOwnAccessCredentialRefusal([node], user.id));
			if (refusal) {
				const { message, description } = refusal;
				return { status: 'error', error: { message, description, refused: true } };
			}
			return await this.execute(user, workflow, node, inputItems, timeoutMs, request);
		} catch (error) {
			return { status: 'error', error: this.toErrorResponse(error) };
		} finally {
			await this.deleteTemporaryWorkflow(workflow.id);
		}
	}

	private resolveNodeType(type: string, version: number): INodeType {
		try {
			return this.nodeTypes.getByNameAndVersion(type, version);
		} catch (error) {
			throw new BadRequestError(
				`Unknown node type "${type}" (version ${version})`,
				undefined,
				undefined,
				error,
			);
		}
	}

	/** `requestDefaults` marks a declarative node, which the engine can route
	 *  without an `execute` method; trigger/webhook-only nodes have neither. */
	private assertExecutable(nodeType: INodeType, type: string) {
		if (nodeType.execute) return;
		if (nodeType.description.requestDefaults !== undefined) return;

		throw new BadRequestError(
			`Node type "${type}" has no execute method and no routing support (e.g. it is trigger/webhook-only)`,
		);
	}

	/** Managed credentials (AI Gateway) are minted per execution and carry no
	 *  stored row — force `id: null` so a stale or foreign id never reaches the node. */
	private normalizeCredentials(credentials: INodeCredentials): INodeCredentials {
		const normalized: INodeCredentials = {};
		for (const [credentialType, credential] of Object.entries(credentials)) {
			normalized[credentialType] = credential.__aiGatewayManaged
				? { id: null, name: credential.name, __aiGatewayManaged: true }
				: credential;
		}
		return normalized;
	}

	private async checkCredentialAccess(user: User, credentials?: INodeCredentials) {
		for (const [credentialType, credential] of Object.entries(credentials ?? {})) {
			if (credential.__aiGatewayManaged) continue;

			if (!credential.id) {
				throw new BadRequestError(`Credential reference for "${credentialType}" is missing an id`);
			}

			const accessible = await this.credentialsFinderService.findCredentialForUser(
				credential.id,
				user,
				['credential:read'],
			);
			if (!accessible) {
				throw new ForbiddenError(
					`You do not have access to the "${credentialType}" credential used by this node`,
				);
			}
		}
	}

	private buildNode(request: ExecuteNodeRequest, credentials?: INodeCredentials): INode {
		return {
			id: uuid(),
			name: NODE_NAME,
			type: request.type,
			typeVersion: request.version,
			position: [0, 0],
			parameters: request.config.parameters,
			credentials,
		};
	}

	private async createTemporaryWorkflow(
		projectId: string,
		node: INode,
		timeoutMs: number,
	): Promise<WorkflowEntity> {
		const newWorkflow = new WorkflowEntity();
		newWorkflow.isArchived = true;
		newWorkflow.versionId = uuid();
		newWorkflow.name = `Execute node ${node.type}`;
		// oxlint-disable-next-line typescript/no-deprecated
		newWorkflow.active = false;
		newWorkflow.activeVersionId = null;
		newWorkflow.nodes = [node];
		newWorkflow.connections = {};
		newWorkflow.settings = {
			executionOrder: 'v1',
			// Force-save: the execution row is the only result channel that works in queue mode.
			saveManualExecutions: true,
			saveDataSuccessExecution: 'all',
			saveDataErrorExecution: 'all',
			executionTimeout: Math.ceil(timeoutMs / 1000),
		};

		return await this.workflowRepository.createWorkflowWithOwner(newWorkflow, projectId);
	}

	/** delete temporary workflow and executions */
	private async deleteTemporaryWorkflow(workflowId: string) {
		try {
			await this.executionPersistence.hardDeleteByWorkflowId(workflowId);
		} catch (error) {
			this.warnCleanupFailed(workflowId, error);
		}

		try {
			await this.workflowRepository.delete(workflowId);
		} catch (error) {
			this.warnCleanupFailed(workflowId, error);
		}
	}

	private warnCleanupFailed(workflowId: string, error: unknown) {
		this.logger.warn('Failed to clean up temporary execute-node workflow', {
			workflowId,
			error: getErrorMessage(error),
		});
	}

	private async execute(
		user: User,
		workflowData: WorkflowEntity,
		node: INode,
		inputItems: INodeExecutionData[],
		timeoutMs: number,
		{ binaryDataAccess, storeOutputFiles }: ExecuteNodeRequest,
	): Promise<ExecuteNodeResult> {
		const executionData = createRunExecutionData({
			startData: {},
			resultData: { runData: {} },
			executionData: {
				contextData: {},
				metadata: {},
				nodeExecutionStack: [{ node, data: { main: [inputItems] }, source: null }],
				waitingExecution: {},
				waitingExecutionSource: {},
			},
			// Top-level runData fields don't survive queue serialization; the worker reads this.
			manualData: { userId: user.id },
			// The engine and a queue worker read the grant from the execution data.
			...(binaryDataAccess?.length ? { binaryDataAccess } : {}),
		});

		const executionId = await this.workflowRunner.run({
			executionMode: 'manual',
			workflowData,
			executionData,
			userId: user.id,
		});
		await this.emitWorkflowExecuted(user, workflowData, executionId);

		const timedOut = await this.waitForCompletion(executionId, timeoutMs);
		if (timedOut) {
			return {
				status: 'error',
				error: { message: `Execution timed out after ${timeoutMs}ms and was cancelled` },
			};
		}

		return await this.extractResult(executionId, node.type, user, {
			binaryDataAccess,
			storeOutputFiles,
		});
	}

	/**
	 * Records the run in the audit log under the user. The Assistant is the only
	 * caller. The temporary workflow is deleted after the run, but its name keeps
	 * the node type in the event.
	 */
	private async emitWorkflowExecuted(user: User, workflow: WorkflowEntity, executionId: string) {
		const { projectId, projectName } = await getWorkflowProjectDetailsSafe(
			this.ownershipService,
			workflow.id,
		);
		this.eventService.emit('workflow-executed', {
			user: toUserLike(user),
			workflowId: workflow.id,
			workflowName: workflow.name,
			executionId,
			projectId,
			projectName,
			source: 'assistant',
		});
	}

	private async waitForCompletion(executionId: string, timeoutMs: number): Promise<boolean> {
		if (!this.activeExecutions.has(executionId)) return false;

		const abort = new AbortController();
		let timeoutId: NodeJS.Timeout | undefined;
		// The workflow's executionTimeout is the primary bound; this race only
		// catches an execution that never settles.
		const timeout = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(
				() => reject(new TimeoutExecutionCancelledError(executionId)),
				timeoutMs + 1_000,
			);
		});

		try {
			await Promise.race([this.waitForSettled(executionId, abort.signal), timeout]);
			return false;
		} catch (error) {
			if (error instanceof TimeoutExecutionCancelledError) {
				abort.abort();
				try {
					this.activeExecutions.stopExecution(executionId, error);
				} catch {
					// Execution may have completed between timeout and cancel
				}
				return true;
			}
			throw error;
		} finally {
			clearTimeout(timeoutId);
		}
	}

	/** The post-execute promise does not reliably settle on multi-main
	 *  (`ScalingService.waitForJob()` behind it), so poll the execution row there — same as
	 *  chat-hub's `waitForExecutionCompletion`. */
	private async waitForSettled(executionId: string, signal: AbortSignal): Promise<void> {
		if (!this.instanceSettings.isMultiMain) {
			await this.activeExecutions.getPostExecutePromise(executionId);
			return;
		}

		while (!signal.aborted) {
			const execution = await this.executionPersistence.findSingleExecution(executionId, {
				includeData: false,
				unflattenData: false,
			});
			const inFlight = execution?.status === 'new' || execution?.status === 'running';
			if (!inFlight) return;
			await sleep(MULTI_MAIN_POLL_INTERVAL_MS, signal);
		}
	}

	private async extractResult(
		executionId: string,
		nodeTypeName: string,
		user: User,
		{
			binaryDataAccess,
			storeOutputFiles,
		}: Pick<ExecuteNodeRequest, 'binaryDataAccess' | 'storeOutputFiles'>,
	): Promise<ExecuteNodeResult> {
		const execution = await loadExecutionForViewer(executionId, user);

		// The temp workflow is deleted after this read, so a waiting execution
		// could never be resumed — report it instead of a false success.
		if (execution?.status === 'waiting' || execution?.waitTill) {
			return {
				status: 'error',
				error: {
					message: `Node type "${nodeTypeName}" entered a wait state; standalone node execution does not support waiting or resuming (e.g. Wait nodes or send-and-wait operations)`,
				},
			};
		}

		const redaction = execution && getExecutionRedaction(execution);
		if (execution && redaction) {
			const nodeRuns = execution.data.resultData.runData?.[NODE_NAME];
			const error = execution.data.resultData.redactedError ?? nodeRuns?.at(-1)?.redactedError;
			return {
				status: 'redacted',
				failed:
					error !== undefined || execution.status === 'error' || execution.status === 'crashed',
				reason: redaction.reason,
				...(error ? { error } : {}),
			};
		}

		const executionError = execution?.data?.resultData?.error;
		if (executionError) {
			return { status: 'error', error: this.toErrorResponse(executionError) };
		}

		const nodeRuns = execution?.data?.resultData?.runData?.[NODE_NAME];
		const lastRun = nodeRuns?.[nodeRuns.length - 1];
		if (lastRun?.error) {
			return { status: 'error', error: this.toErrorResponse(lastRun.error) };
		}

		const branches = lastRun?.data?.main;
		if (!execution || !branches) {
			return {
				status: 'error',
				error: { message: `Node type "${nodeTypeName}" produced no output` },
			};
		}

		// The caller deletes the execution after this read, so its files are kept now.
		// Only the caller's own grant counts, never the grant saved on the execution.
		// The run's new files belong to its workflow, so they need no grant.
		const { fileIdOf, ...storedFiles } = await this.storeOutputFiles(
			branches.flatMap((branch) => branch ?? []),
			{
				workflowId: execution.workflowId,
				...(binaryDataAccess?.length ? { grantedBinaryIds: binaryDataAccess } : {}),
			},
			storeOutputFiles,
		);
		return { status: 'success', output: this.toOutput(branches, fileIdOf), ...storedFiles };
	}

	/**
	 * The node already ran, with its side effects, so a storage error must not
	 * fail the run: the caller could then run the node again. The run succeeds
	 * without its files.
	 */
	private async storeOutputFiles(
		items: INodeExecutionData[],
		source: ExecuteNodeFileSource,
		storeOutputFiles?: ExecuteNodeRequest['storeOutputFiles'],
	): Promise<ExecuteNodeStoredFiles> {
		if (!storeOutputFiles) return {};
		try {
			return await storeOutputFiles(items, source);
		} catch (error) {
			this.logger.warn('Failed to store the output files of a standalone node run', { error });
			return {};
		}
	}

	private toOutput(
		branches: Array<INodeExecutionData[] | null>,
		fileIdOf?: ExecuteNodeStoredFiles['fileIdOf'],
	): ExecuteNodeOutputItem[][] {
		return branches.map((branch) =>
			(branch ?? []).map((item) => this.toOutputItem(item, fileIdOf)),
		);
	}

	private toOutputItem(
		item: INodeExecutionData,
		fileIdOf?: ExecuteNodeStoredFiles['fileIdOf'],
	): ExecuteNodeOutputItem {
		if (!item.binary) return { json: item.json };

		// `fromEntries` defines own properties, so a binary key such as `__proto__` stays a key.
		const binary: ExecuteNodeOutputItem['binary'] = Object.fromEntries(
			Object.entries(item.binary).map(([key, value]) => {
				const fileId = fileIdOf?.(value);
				const metadata = {
					fileName: value.fileName,
					mimeType: value.mimeType,
					fileSize: value.fileSize,
					...(fileId ? { fileId } : {}),
				};
				return [key, metadata];
			}),
		);
		return { json: item.json, binary };
	}

	private toErrorResponse(error: unknown): ExecuteNodeError {
		if (error instanceof NodeError) {
			return {
				message: error.message,
				description: error.description ?? undefined,
				nodeErrorType: error.constructor.name,
			};
		}
		if (error instanceof Error) {
			this.logger.debug('Execute node failed', { error: error.message });
			// n8n errors carry their advice in `description`.
			const description = error instanceof BaseError ? error.description : undefined;
			return { message: error.message, ...(description ? { description } : {}) };
		}
		// Errors read back from a persisted execution are revived as plain
		// objects, not Error instances.
		if (typeof error === 'object' && error !== null && 'message' in error) {
			const revived = error as { message: string; description?: string | null; name?: string };
			return {
				message: revived.message,
				description: revived.description ?? undefined,
				nodeErrorType: revived.name,
			};
		}
		return { message: 'Unknown error' };
	}
}
