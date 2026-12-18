import { Logger } from '@n8n/backend-common';
import { EngineConfig } from '@n8n/config';
import type { IExecutionBase, IExecutionResponse } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type {
	ExecutionStatus,
	INodeExecutionData,
	IRun,
	IDataObject,
	IRunData,
	IRunExecutionData,
	ITaskData,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createRunExecutionData, WorkflowOperationError } from 'n8n-workflow';

import { createExecutionIdHp, type ExecutionIdHp } from '@/executions/execution-id';
import type { ResumableExecution } from '@/interfaces';

import { HpEngineClient, HpEngineRequestError } from './hp-engine.client';
import { HpEngineCompatibilityService } from './hp-engine-compatibility.service';
import type {
	HpExecutionMode,
	HpExecutionRecord,
	HpExecutionStatus,
	HpLifecycleEvent,
	HpNodeCompatibilityReport,
	HpRoutingExplanation,
	HpTriggerAckMode,
	HpTriggerBrokerProtocol,
} from './hp-engine.types';

const ROUTED_MODES = new Set<WorkflowExecuteMode>(['manual', 'webhook', 'trigger']);
const MAX_SNAPSHOT_CACHE_ENTRIES = 512;

function toN8nStatus(status: HpExecutionStatus): ExecutionStatus {
	switch (status) {
		case 'success':
			return 'success';
		case 'running':
			return 'running';
		case 'canceled':
			return 'canceled';
		case 'crashed':
			return 'crashed';
		case 'error':
			return 'error';
	}
}

function toN8nMode(mode: string): WorkflowExecuteMode {
	switch (mode) {
		case 'webhook':
			return 'webhook';
		case 'trigger':
			return 'trigger';
		case 'error':
			return 'error';
		case 'manual':
		default:
			return 'manual';
	}
}

function toHpMode(mode: WorkflowExecuteMode): HpExecutionMode {
	if (mode === 'webhook') return 'webhook';
	if (mode === 'trigger') return 'trigger';
	return 'manual';
}

function extractMainOutputs(rawOutputs: unknown): INodeExecutionData[][] {
	if (!Array.isArray(rawOutputs)) return [];
	return rawOutputs.map((branch) => {
		if (!Array.isArray(branch)) return [];
		return branch.filter(isRecord).map(
			(item): INodeExecutionData => ({
				json: (isRecord(item.json) ? item.json : item) as IDataObject,
			}),
		);
	});
}

function toRunExecutionData(record: HpExecutionRecord): IRunExecutionData {
	const runData: IRunData = {};
	let lastNodeExecuted: string | undefined;

	for (let i = 0; i < record.steps.length; i++) {
		const step = record.steps[i];
		if (!step.nodeName) continue;
		const mainOutputs = extractMainOutputs(step.outputs);
		const taskData: ITaskData = {
			startTime: record.startedAtMs,
			executionIndex: i,
			source: [],
			executionTime:
				record.stoppedAtMs !== null ? Math.max(0, record.stoppedAtMs - record.startedAtMs) : 0,
			executionStatus: step.status === 'error' ? 'error' : 'success',
			data: { main: mainOutputs },
			...(step.error ? { error: new WorkflowOperationError(step.error) } : {}),
		};
		runData[step.nodeName] = [taskData];
		// Prefer non-trigger step as lastNodeExecuted when present (wfrt-rs emits Main before Webhook).
		if (lastNodeExecuted === undefined || step.nodeName !== 'Webhook') {
			lastNodeExecuted = step.nodeName;
		}
	}

	return createRunExecutionData({
		resultData: {
			runData,
			lastNodeExecuted,
			...(record.error ? { error: new WorkflowOperationError(record.error) } : {}),
		},
	});
}

function extractTriggerInput(data: IWorkflowExecutionDataProcess): unknown {
	const stackEntry = data.executionData?.executionData?.nodeExecutionStack[0];
	const firstItem = stackEntry?.data.main[0]?.[0];
	if (firstItem && isRecord(firstItem.json)) {
		return firstItem.json;
	}

	const triggerItem = data.triggerToStartFrom?.data?.data?.main?.[0]?.[0];
	if (triggerItem && isRecord(triggerItem.json)) {
		return triggerItem.json;
	}

	return {};
}

/**
 * Routes native-compatible workflows to the HP Engine (`wfrt-rs`) and falls back
 * non-native or custom-node workflows to n8n.
 */
/** Longest a caller waits for one HP Engine run when it gives no timeout. */
const MAX_RUN_WAIT_MS = 60 * 60 * 1000;

function isAbortError(error: unknown): boolean {
	return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

@Service()
export class HpEngineDispatcher {
	private readonly workflowSnapshots = new Map<string, IWorkflowBase>();

	constructor(
		private readonly engineConfig: EngineConfig,
		private readonly compatibility: HpEngineCompatibilityService,
		private readonly client: HpEngineClient,
		private readonly logger: Logger,
	) {}

	isEnabled(): boolean {
		return (
			this.engineConfig.hpEngineEnabled &&
			this.engineConfig.hpEngineBaseUrl.length > 0 &&
			this.engineConfig.hpEngineWfcBinaryPath.length > 0
		);
	}

	/**
	 * Explains where a workflow would run, for the editor canvas: the same checks as
	 * `tryRouteAndRun`, plus the per-node compiler report.
	 */
	async explainRouting(workflowData: IWorkflowBase): Promise<HpRoutingExplanation> {
		if (!this.isEnabled()) return { enabled: false, route: false, reason: 'disabled', nodes: [] };
		if (workflowData.settings?.engineType === 'v2') {
			return { enabled: true, route: false, reason: 'engine_v2', nodes: [] };
		}
		const { route, report } = await this.compatibility.shouldRouteToHpEngine(
			this.compatibility.withoutDisplayOnlyParameters(workflowData),
		);
		const reported = new Set(report.nodes.map((node) => node.name));
		// Instance-bound nodes are refused before wfc-rs runs, so they have no node report.
		const instanceBound: HpNodeCompatibilityReport[] = report.fallbackNodes
			.filter((name) => !reported.has(name))
			.map((name) => {
				const node = workflowData.nodes.find((n) => n.name === name);
				return {
					name,
					type: node?.type ?? '',
					typeVersion: node?.typeVersion ?? null,
					status: 'fallback',
					reason: 'instance_bound',
					details: 'Needs state that only this n8n instance holds (sub-workflow or evaluation)',
				};
			});
		return {
			enabled: true,
			route,
			reason: route ? null : (report.error ?? 'fallback_nodes'),
			nodes: [...report.nodes, ...instanceBound],
		};
	}

	/**
	 * Attempts to run a workflow on `wfrt-rs`.
	 * Returns the HP execution ID when routed natively, or `undefined` when n8n should run it.
	 */
	async tryRouteAndRun(
		data: IWorkflowExecutionDataProcess,
		existingExecution?: ResumableExecution,
	): Promise<string | undefined> {
		if (!this.isEnabled()) return undefined;
		if (existingExecution !== undefined) return undefined;
		if (!ROUTED_MODES.has(data.executionMode)) return undefined;
		if (data.workflowData.settings?.engineType === 'v2') return undefined;

		const workflowData = this.compatibility.withoutDisplayOnlyParameters(data.workflowData);
		const { route, report } = await this.compatibility.shouldRouteToHpEngine(workflowData);
		if (!route) {
			this.logger.debug('Workflow is not HP-Engine native; falling back to n8n', {
				workflowId: data.workflowData.id,
				mode: report.mode,
				fallbackNodes: report.fallbackNodes,
				// Why each node falls back, so a fallback can be traced without re-running wfc-rs.
				reasons: (report.nodes ?? [])
					.filter((node) => node.status !== 'native')
					.map((node) => ({ name: node.name, reason: node.reason, details: node.details })),
				error: report.error,
			});
			return undefined;
		}

		await this.client.ensureWorkflowDeployed(workflowData);
		const executionId = createExecutionIdHp();
		this.recordWorkflowSnapshot(executionId, data.workflowData);

		const input = extractTriggerInput(data);
		const start = async () =>
			await this.client.startExecution({
				workflowId: data.workflowData.id,
				executionId,
				mode: toHpMode(data.executionMode),
				input,
			});
		try {
			await start();
		} catch (error) {
			// wfrt-rs lost the workflow (for example it restarted without persisted deploys)
			// while this client still holds it as deployed: deploy again and retry once.
			if (!(error instanceof HpEngineRequestError) || error.status !== 404) throw error;
			this.logger.debug('HP Engine does not know the workflow; redeploying', {
				workflowId: data.workflowData.id,
			});
			this.client.forgetDeployment(workflowData.id);
			await this.client.ensureWorkflowDeployed(workflowData);
			await start();
		}

		return executionId;
	}

	/**
	 * Deploys a native-compatible workflow to `wfrt-rs` and registers its active trigger config.
	 * Returns `{ active: false }` when the workflow must fall back to n8n.
	 */
	async activateTriggerWorkflow(
		workflowData: IWorkflowBase,
		trigger: {
			triggerId: string;
			protocol: HpTriggerBrokerProtocol;
			ackMode?: HpTriggerAckMode;
			dedupTtlMs?: number;
			maxInflight?: number;
			rateLimitPerSec?: number;
			filter?: Record<string, unknown>;
		},
	): Promise<{ active: boolean; remoteWorkflowId?: string }> {
		if (!this.isEnabled()) return { active: false };
		if (workflowData.settings?.engineType === 'v2') return { active: false };

		const checked = this.compatibility.withoutDisplayOnlyParameters(workflowData);
		const { route, report } = await this.compatibility.shouldRouteToHpEngine(checked);
		if (!route) {
			this.logger.debug('Trigger workflow is not HP-Engine native; keeping activation on n8n', {
				workflowId: workflowData.id,
				triggerId: trigger.triggerId,
				mode: report.mode,
				fallbackNodes: report.fallbackNodes,
			});
			return { active: false };
		}

		await this.client.ensureWorkflowDeployed(checked);
		await this.client.putTriggerConfig(trigger.triggerId, {
			workflowId: workflowData.id,
			protocol: trigger.protocol,
			ackMode: trigger.ackMode ?? 'ack_on_durable_accept',
			enabled: true,
			dedupTtlMs: trigger.dedupTtlMs,
			maxInflight: trigger.maxInflight,
			rateLimitPerSec: trigger.rateLimitPerSec,
			filter: trigger.filter,
		});

		return {
			active: true,
			remoteWorkflowId: this.client.toRemoteWorkflowId(workflowData.id),
		};
	}

	/**
	 * Deregisters an active trigger config and deactivates its workflow on `wfrt-rs`.
	 */
	async deactivateTriggerWorkflow(workflowId: string, triggerId: string): Promise<void> {
		if (!this.isEnabled()) return;
		await this.client.deleteTriggerConfig(triggerId);
		await this.client.setWorkflowActive(this.client.toRemoteWorkflowId(workflowId), false);
	}

	/**
	 * Cancels an HP Engine execution owned by this tenant.
	 */
	async cancelExecution(executionId: ExecutionIdHp): Promise<boolean> {
		return await this.client.cancelExecution(executionId);
	}

	/**
	 * Waits for an HP Engine execution to finish and converts its result to an n8n `IRun`.
	 *
	 * With `timeoutMs`, waits once for at most that long. Without it, waits in
	 * `N8N_HP_ENGINE_TIMEOUT_MS` slices until the run ends, for up to
	 * {@link MAX_RUN_WAIT_MS}: a long LLM or crawl run must not fail its webhook
	 * because one admin request timed out.
	 */
	async waitForRun(
		executionId: ExecutionIdHp,
		executionMode: WorkflowExecuteMode,
		timeoutMs?: number,
	): Promise<IRun | undefined> {
		if (timeoutMs !== undefined) {
			await this.client.waitExecution(executionId, timeoutMs);
		} else {
			const deadline = Date.now() + MAX_RUN_WAIT_MS;
			while (Date.now() < deadline) {
				try {
					const waited = await this.client.waitExecution(executionId);
					if (!waited.timedOut) break;
				} catch (error) {
					// The admin request aborted while the run kept going: ask again.
					if (!isAbortError(error)) throw error;
				}
				const current = await this.client.getExecution(executionId).catch(() => null);
				if (current && current.status !== 'running') break;
			}
		}
		const record = await this.client.getExecution(executionId);
		if (!record) return undefined;
		if (this.client.fromRemoteWorkflowId(record.workflowId) === null) return undefined;

		return { ...this.toRun(record), mode: executionMode };
	}

	/** Maps an `ended` lifecycle event to an n8n `IRun` with status and timing but no node data. */
	toRunFromEvent(event: HpLifecycleEvent): IRun {
		const known: readonly string[] = ['success', 'running', 'canceled', 'crashed', 'error'];
		const status = known.includes(event.status)
			? toN8nStatus(event.status as HpExecutionStatus)
			: 'error';
		return {
			mode: toN8nMode(event.mode),
			startedAt: new Date(event.startedAtMs),
			stoppedAt: event.endedAtMs !== null ? new Date(event.endedAtMs) : undefined,
			status,
			// oxlint-disable-next-line typescript/no-deprecated -- Match the IRun shape.
			finished: status === 'success',
			storedAt: 'db',
			data: createRunExecutionData({
				resultData: {
					runData: {},
					...(status === 'error'
						? {
								error: new WorkflowOperationError(
									'HP Engine run failed; its node data has expired',
								),
							}
						: {}),
				},
			}),
		};
	}

	/** Maps a finished HP Engine execution to an n8n `IRun`. */
	toRun(record: HpExecutionRecord): IRun {
		return {
			mode: toN8nMode(record.mode),
			startedAt: new Date(record.startedAtMs),
			stoppedAt: record.stoppedAtMs !== null ? new Date(record.stoppedAtMs) : undefined,
			status: toN8nStatus(record.status),
			// oxlint-disable-next-line typescript/no-deprecated -- Match IRun shape expected by webhook handlers.
			finished: record.status === 'success',
			storedAt: 'db',
			data: toRunExecutionData(record),
		};
	}

	/**
	 * Reads an HP Engine execution by ID and maps it to n8n's execution response shape.
	 */
	async findOne(
		executionId: ExecutionIdHp,
		workflowIds: string[],
		options: { includeData?: boolean } = {},
	): Promise<IExecutionResponse | IExecutionBase | undefined> {
		const record = await this.client.getExecution(executionId);
		if (!record) return undefined;

		const localWorkflowId = this.client.fromRemoteWorkflowId(record.workflowId);
		if (!localWorkflowId || !workflowIds.includes(localWorkflowId)) return undefined;

		const startedAt = new Date(record.startedAtMs);
		const base: IExecutionBase = {
			id: record.executionId,
			workflowId: localWorkflowId,
			mode: toN8nMode(record.mode),
			status: toN8nStatus(record.status),
			// oxlint-disable-next-line typescript/no-deprecated -- Preserve n8n execution response format.
			finished: record.status === 'success',
			createdAt: startedAt,
			startedAt,
			stoppedAt: record.stoppedAtMs !== null ? new Date(record.stoppedAtMs) : undefined,
			storedAt: 'db',
		};

		if (options.includeData === false) {
			return base;
		}

		const workflowSnapshot = this.workflowSnapshots.get(executionId) ?? {
			id: localWorkflowId,
			name: localWorkflowId,
			active: true,
			isArchived: false,
			nodes: [],
			connections: {},
			createdAt: startedAt,
			updatedAt: startedAt,
			versionId: record.workflowVersion,
			activeVersionId: record.workflowVersion,
		};

		return {
			...base,
			data: toRunExecutionData(record),
			workflowData: workflowSnapshot as IExecutionResponse['workflowData'],
			customData: {},
			annotation: { tags: [] },
		};
	}

	private recordWorkflowSnapshot(executionId: string, workflowData: IWorkflowBase): void {
		if (this.workflowSnapshots.size >= MAX_SNAPSHOT_CACHE_ENTRIES) {
			const oldest = this.workflowSnapshots.keys().next().value;
			if (oldest !== undefined) this.workflowSnapshots.delete(oldest);
		}
		this.workflowSnapshots.set(executionId, workflowData);
	}
}
