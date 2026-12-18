import { Logger } from '@n8n/backend-common';
import { ExecutionMetadataRepository, SettingsRepository, WorkflowRepository } from '@n8n/db';
import { OnLeaderStepdown, OnLeaderTakeover, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type { IWorkflowBase, IWorkflowExecutionDataProcess } from 'n8n-workflow';

import { getLifecycleHooksForRegularMain } from '@/execution-lifecycle/execution-lifecycle-hooks';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionMetadataService } from '@/services/execution-metadata.service';

import { HpEngineDispatcher } from './hp-engine-dispatcher.service';
import { HpEngineClient } from './hp-engine.client';
import type { HpLifecycleEvent } from './hp-engine.types';

/** Execution metadata that tags a run as an HP Engine run. */
export const HP_ENGINE_METADATA_KEY = 'engine';
export const HP_ENGINE_METADATA_VALUE = 'hp-engine';
export const HP_EXECUTION_ID_METADATA_KEY = 'hpExecutionId';

const POLL_INTERVAL_MS = 2_000;
const BATCH_LIMIT = 200;

/**
 * Records HP Engine runs in this n8n instance the way a v1 run is recorded.
 *
 * Reads this tenant's lifecycle feed (`GET /_admin/events`, scoped by `X-Tenant-Id`, so a
 * shared multi-tenant engine only returns this instance's runs) from a cursor stored in the
 * settings table. For every ended run it creates an execution row tagged with metadata
 * `engine=hp-engine` and `hpExecutionId=<hp-...>`, then runs the regular `workflowExecuteAfter`
 * hooks on it: the row is saved with its run data, and workflow statistics, insights,
 * `workflow-post-execute` (log streaming, telemetry, metrics) and error workflows follow as for
 * any v1 run. Only the leader main syncs.
 */
@Service()
export class HpEngineExecutionSync {
	private timer: NodeJS.Timeout | undefined;

	private running = false;

	private stopped = true;

	constructor(
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly client: HpEngineClient,
		private readonly dispatcher: HpEngineDispatcher,
		private readonly settingsRepository: SettingsRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly executionPersistence: ExecutionPersistence,
		private readonly executionMetadataService: ExecutionMetadataService,
		private readonly executionMetadataRepository: ExecutionMetadataRepository,
	) {}

	/** Starts syncing when the HP Engine is enabled and this main is the leader. */
	init(): void {
		if (!this.dispatcher.isEnabled() || !this.instanceSettings.isLeader) return;
		this.start();
	}

	@OnLeaderTakeover()
	start(): void {
		if (!this.dispatcher.isEnabled() || !this.stopped) return;
		this.stopped = false;
		this.logger.debug('HP Engine execution sync started');
		this.schedule(0);
	}

	@OnLeaderStepdown()
	@OnShutdown()
	stop(): void {
		this.stopped = true;
		if (this.timer) clearTimeout(this.timer);
		this.timer = undefined;
	}

	private schedule(delayMs: number) {
		if (this.stopped) return;
		this.timer = setTimeout(() => void this.tick(), delayMs);
	}

	private get cursorKey() {
		return `hpEngine.executionSync.cursor.${this.client.getTenantId()}`;
	}

	private async tick(): Promise<void> {
		if (this.running || this.stopped) return;
		this.running = true;
		let more = false;
		try {
			more = await this.syncBatch();
		} catch (error) {
			this.logger.warn('HP Engine execution sync failed; retrying', {
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			this.running = false;
			this.schedule(more ? 0 : POLL_INTERVAL_MS);
		}
	}

	/**
	 * Syncs one batch. Returns true when the feed has more events waiting. A clustered engine
	 * keeps each node's events on that node, so every node is read, each from its own cursor.
	 */
	async syncBatch(): Promise<boolean> {
		if (!this.client.isClustered()) return await this.syncFeed(this.cursorKey);
		let more = false;
		for (const nodeUrl of this.client.getNodeBaseUrls()) {
			try {
				more = (await this.syncFeed(`${this.cursorKey}.${nodeUrl}`, nodeUrl)) || more;
			} catch (error) {
				this.logger.warn('HP Engine execution sync failed for one node; retrying', {
					node: nodeUrl,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
		return more;
	}

	private async syncFeed(cursorKey: string, nodeUrl?: string): Promise<boolean> {
		const stored = await this.settingsRepository.findByKey(cursorKey);
		const after = stored ? Number(stored.value) || 0 : 0;
		const batch = await this.client.listEvents(after, BATCH_LIMIT, nodeUrl);
		if (batch.gapDetected) {
			this.logger.warn('HP Engine lifecycle feed skipped events older than its retention', {
				after,
			});
		}
		// The feed restarted below our cursor (the node lost its events in a restart): read it
		// from the start again. Runs already recorded are skipped.
		if (batch.events.length === 0 && after > 0 && batch.nextCursor < after) {
			await this.settingsRepository.upsertByKey(cursorKey, '0', false, {});
			return true;
		}

		for (const event of batch.events) {
			if (event.kind === 'ended') await this.recordEndedRun(event);
			await this.settingsRepository.upsertByKey(cursorKey, String(event.cursor), false, {});
		}
		if (batch.events.length === 0 && batch.nextCursor > after) {
			await this.settingsRepository.upsertByKey(cursorKey, String(batch.nextCursor), false, {});
		}
		return batch.events.length >= BATCH_LIMIT;
	}

	private async alreadyRecorded(hpExecutionId: string): Promise<boolean> {
		const count = await this.executionMetadataRepository.count({
			where: { key: HP_EXECUTION_ID_METADATA_KEY, value: hpExecutionId },
		});
		return count > 0;
	}

	private async recordEndedRun(event: HpLifecycleEvent): Promise<void> {
		// Sub-workflow runs are recorded with their parent, as v1 records them.
		if (event.isSubWorkflow) return;
		const localWorkflowId = this.client.fromRemoteWorkflowId(event.workflowId);
		if (!localWorkflowId) return;
		if (await this.alreadyRecorded(event.executionId)) return;

		const workflow = await this.workflowRepository.findById(localWorkflowId);
		if (!workflow) return;

		// wfrt-rs keeps finished execution records in memory, so after a restart only the
		// persisted lifecycle event is left: record the run from it, without node data.
		const record = await this.client.getExecution(event.executionId);
		const run = record ? this.dispatcher.toRun(record) : this.dispatcher.toRunFromEvent(event);
		const workflowData: IWorkflowBase = workflow;

		const executionId = await this.executionPersistence.createRecordWithoutRun({
			data: run.data,
			mode: run.mode,
			// oxlint-disable-next-line typescript/no-deprecated -- Keep the legacy execution field for existing consumers.
			finished: false,
			workflowData,
			status: 'running',
			workflowId: localWorkflowId,
			startedAt: run.startedAt,
		} as Parameters<ExecutionPersistence['createRecordWithoutRun']>[0]);

		await this.executionMetadataService.save(executionId, {
			[HP_ENGINE_METADATA_KEY]: HP_ENGINE_METADATA_VALUE,
			[HP_EXECUTION_ID_METADATA_KEY]: event.executionId,
		});

		const processData: IWorkflowExecutionDataProcess = {
			executionMode: run.mode,
			workflowData,
			userId: undefined,
		} as IWorkflowExecutionDataProcess;
		const hooks = getLifecycleHooksForRegularMain(processData, executionId);
		await hooks.runHook('workflowExecuteAfter', [run]);

		this.logger.debug('Recorded HP Engine run', {
			executionId,
			hpExecutionId: event.executionId,
			workflowId: localWorkflowId,
			status: run.status,
		});
	}
}
