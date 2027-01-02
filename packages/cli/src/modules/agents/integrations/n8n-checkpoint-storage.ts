import { isRecord } from '@n8n/utils/is-record';
import {
	stripHydratedFileData,
	type CheckpointStore,
	type SerializableAgentState,
} from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import { AgentsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { TransactionRunner, type OperationContext } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { jsonParse } from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';

import {
	decodeAgentSandboxHostMetadata,
	type AgentSandboxPrincipalHash,
} from '../agent-sandbox-principal';
import { AgentCheckpointRepository } from '../repositories/agent-checkpoint.repository';
import { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import { AgentExecutionThreadRepository } from '../repositories/agent-execution-thread.repository';
import { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import { getBackgroundApproval } from '../approval/decision-continuation';
import { checkpointExecutionId } from '../types/agent-queued-message';
import { getDelegatedChildCheckpoints } from '../utils/delegated-child-checkpoints';

/** File parts are checkpointed reference-only (a `Uint8Array` would not survive JSON round-tripping). */
function stripStateFileData(state: SerializableAgentState): SerializableAgentState {
	if (!state.messageList) return state;
	return {
		...state,
		messageList: {
			...state.messageList,
			messages: state.messageList.messages.map(stripHydratedFileData),
		},
	};
}

type CheckpointStatus =
	| {
			status: 'expired';
			checkpoint?: SerializableAgentState;
	  }
	| { status: 'not-found' }
	| {
			status: 'active';
			checkpoint: SerializableAgentState;
	  };

const MAX_SANDBOX_RECONCILIATION_CHECKPOINTS = 100;
export const CHECKPOINT_RECONCILIATION_OVERFLOW = Symbol('checkpoint-reconciliation-overflow');

@Service()
export class N8NCheckpointStorage {
	constructor(
		private readonly agentCheckpointRepository: AgentCheckpointRepository,
		private readonly logger: Logger,
		private readonly agentsConfig: AgentsConfig,
		private readonly txRunner: TransactionRunner,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly queueRepository: AgentMessageQueueRepository,
	) {
		this.logger = this.logger.scoped('agents');
	}

	getStorage(agentId: string, expectedApprovalDefinition?: string): CheckpointStore {
		return {
			save: async (key, state) => await this.save(key, state, agentId),
			load: async (key) => {
				const step = await this.loadRunningStep(key, agentId);
				if (step) return step;
				const state = await this.load(key, agentId);
				if (!state || !expectedApprovalDefinition) return state;
				const staleExecutionIds: string[] = [];
				let stale = false;
				for (const call of Object.values(state.pendingToolCalls)) {
					if (
						call.suspended &&
						isRecord(call.continuation) &&
						call.continuation.__agentDecisionWorkflow === true &&
						call.continuation.definitionHash !== expectedApprovalDefinition
					) {
						stale = true;
						const { executionId } = call.continuation;
						if (typeof executionId === 'string') staleExecutionIds.push(executionId);
					}
				}
				if (!stale) return state;
				await this.cancelApprovals(staleExecutionIds, agentId, key);
				await this.delete(key, agentId);
				throw new UserError(
					'The Agent configuration changed while approval was pending. Start a new request.',
				);
			},
			claimForResume: async (key: string, state: SerializableAgentState) =>
				await this.claimForResume(key, state, agentId),
			delete: async (key, state) => {
				if (!state) return await this.delete(key, agentId);
				await this.withExecutionOwnership(state, async (ctx) => {
					await this.agentCheckpointRepository.expireByRunIdAndAgentId(key, agentId, ctx);
				});
			},
		};
	}

	/** Stop the reviews of a discarded checkpoint. A failure must not keep the checkpoint. */
	private async cancelApprovals(executionIds: string[], agentId: string, runId: string) {
		if (executionIds.length === 0) return;
		// Lazy: the job service depends on this storage.
		const { AgentBackgroundJobService } = await import(
			'../background/agent-background-job.service.js'
		);
		const jobs = Container.get(AgentBackgroundJobService);
		for (const executionId of executionIds) {
			try {
				await jobs.cancelApprovalByExecutionId(executionId, agentId, runId);
			} catch (error) {
				this.logger.warn('Failed to stop the approval of a discarded checkpoint', {
					executionId,
					error,
				});
			}
		}
	}

	async getActiveRunIdsForSandbox(
		agentId: string,
		principalHash: AgentSandboxPrincipalHash,
	): Promise<Set<string> | typeof CHECKPOINT_RECONCILIATION_OVERFLOW> {
		const checkpoints = await this.agentCheckpointRepository.findForSandboxReconciliation(agentId);
		if (checkpoints.length > MAX_SANDBOX_RECONCILIATION_CHECKPOINTS) {
			return CHECKPOINT_RECONCILIATION_OVERFLOW;
		}

		const runIds = new Set<string>();

		for (const checkpoint of checkpoints) {
			if (checkpoint.expired || checkpoint.state === null) continue;

			try {
				const state = jsonParse<SerializableAgentState>(checkpoint.state);
				if (state.status !== 'running' && state.status !== 'suspended') continue;
				const scope = decodeAgentSandboxHostMetadata(state.persistence?.hostMetadata);
				if (scope?.principalHash === principalHash) runIds.add(checkpoint.runId);
			} catch {
				// A malformed checkpoint must not block workspace acquisition.
			}
		}

		return runIds;
	}

	async save(key: string, checkpointState: SerializableAgentState, agentId: string): Promise<void> {
		const state = stripStateFileData(checkpointState);
		await this.withExecutionOwnership(state, async (ctx) => {
			const existing = await this.agentCheckpointRepository.findByRunId(key, ctx);
			if (existing && existing.agentId !== agentId) {
				throw new UnexpectedError('Agent checkpoint is owned by a different agent');
			}
			const checkpoint = this.agentCheckpointRepository.create({
				...existing,
				runId: key,
				agentId,
				threadId: state.persistence?.threadId ?? null,
				state: JSON.stringify(state),
				expired: false,
			});
			await this.agentCheckpointRepository.saveCheckpoint(checkpoint, ctx);
			const executionId = checkpointExecutionId(state);
			const threadId = state.persistence?.threadId;
			if (state.status === 'suspended' && executionId && threadId) {
				// A continuation can start before the suspended predecessor finishes recording.
				await this.executionRepository.closeSteering(threadId, executionId, ctx);
				await this.queueRepository.releaseSteering(threadId, executionId, ctx);
			}
		});
	}

	private async withExecutionOwnership(
		state: SerializableAgentState,
		write: (ctx: OperationContext) => Promise<void>,
	): Promise<void> {
		const executionId = checkpointExecutionId(state);
		if (!executionId) return await write({});
		await this.txRunner.run({}, async (ctx) => {
			const threadId = state.persistence?.threadId;
			if (!threadId || !(await this.threadRepository.lockById(threadId, ctx))) {
				throw new OperationalError('Agent execution no longer owns this session');
			}
			const execution = await this.executionRepository.findExecution(executionId, ctx);
			const active = await this.queueRepository.findActive(threadId, ctx);
			if (
				execution?.status !== 'running' ||
				execution.threadId !== threadId ||
				(active && active.executionId !== executionId)
			) {
				throw new OperationalError('Agent execution no longer owns this session');
			}
			await write(ctx);
		});
	}

	private expiryCutoff(): Date {
		return new Date(
			Date.now() - this.agentsConfig.checkpointTtlSeconds * Time.seconds.toMilliseconds,
		);
	}

	/** A step checkpoint: `running`, with no pending tool call. Does not throw. */
	async loadRunningStep(
		runId: string,
		agentId: string,
	): Promise<SerializableAgentState | undefined> {
		const checkpoint = await this.agentCheckpointRepository.findByRunIdAndAgentId(runId, agentId);
		if (!checkpoint?.state || checkpoint.expired) return undefined;
		if (
			checkpoint.updatedAt < this.expiryCutoff() &&
			!(await this.agentCheckpointRepository.isRetainedForApproval(runId))
		) {
			return undefined;
		}
		let state: SerializableAgentState;
		try {
			state = jsonParse<SerializableAgentState>(checkpoint.state);
		} catch {
			return undefined;
		}
		if (state.status !== 'running' || Object.keys(state.pendingToolCalls).length > 0) {
			return undefined;
		}
		return state;
	}

	/**
	 * The running step checkpoint for one execution, if this thread still has it.
	 * Approval checkpoints and other executions on the thread are skipped.
	 */
	async findRunningStepForExecution(
		agentId: string,
		threadId: string,
		executionId: string,
	): Promise<{ runId: string; state: SerializableAgentState } | undefined> {
		const rows = await this.agentCheckpointRepository.findActiveForThread(
			agentId,
			threadId,
			this.expiryCutoff(),
		);
		for (const row of rows) {
			if (!row.state) continue;
			let state: SerializableAgentState;
			try {
				state = jsonParse<SerializableAgentState>(row.state);
			} catch {
				continue;
			}
			if (checkpointExecutionId(state) !== executionId) continue;
			if (state.status !== 'running' || Object.keys(state.pendingToolCalls).length > 0) continue;
			return { runId: row.runId, state };
		}
		return undefined;
	}

	async load(key: string, agentId: string): Promise<SerializableAgentState | undefined> {
		const checkpoint = await this.agentCheckpointRepository.findByRunIdAndAgentId(key, agentId);

		if (!checkpoint) return undefined;

		if (
			checkpoint.expired ||
			checkpoint.state === null ||
			(checkpoint.updatedAt < this.expiryCutoff() &&
				!(await this.agentCheckpointRepository.isRetainedForApproval(key)))
		) {
			throw new UserError('This action has expired and cannot be resumed');
		}

		const state = jsonParse<SerializableAgentState>(checkpoint.state);
		if (state.status !== 'suspended') {
			throw new UserError('This action has already been handled');
		}

		return state;
	}

	async claimForResume(
		key: string,
		checkpointState: SerializableAgentState,
		agentId: string,
	): Promise<boolean> {
		const state = stripStateFileData(checkpointState);
		return await this.agentCheckpointRepository.claimForResume(
			key,
			agentId,
			JSON.stringify(state),
			JSON.stringify({ ...state, status: 'running' }),
			(await this.agentCheckpointRepository.isRetainedForApproval(key))
				? undefined
				: this.expiryCutoff(),
		);
	}

	async cancelSuspended(
		key: string,
		state: SerializableAgentState,
		agentId: string,
		{ allowConcurrentTurn = false }: { allowConcurrentTurn?: boolean } = {},
	): Promise<boolean> {
		if (state.status !== 'suspended') return false;
		const executionId = checkpointExecutionId(state);
		if (!executionId)
			return await this.agentCheckpointRepository.cancelSuspended(
				key,
				agentId,
				JSON.stringify(state),
			);
		return await this.txRunner.run({}, async (ctx) => {
			const threadId = state.persistence?.threadId;
			if (!threadId || !(await this.threadRepository.lockById(threadId, ctx))) return false;
			const running = await this.executionRepository.findRunningByThread(threadId, ctx);
			if (
				running.some(({ id }) => id !== executionId) &&
				!(allowConcurrentTurn && getBackgroundApproval(state))
			)
				return false;
			return await this.agentCheckpointRepository.cancelSuspended(
				key,
				agentId,
				JSON.stringify(state),
				ctx,
			);
		});
	}

	/**
	 * Run id of the live checkpoint on this thread whose pending tool call
	 * matches. Null when the approval is gone or the checkpoint has expired.
	 */
	async findApprovalRunId(
		agentId: string,
		threadId: string,
		toolCallId: string,
	): Promise<string | null> {
		const rows = await this.agentCheckpointRepository.findActiveForThread(
			agentId,
			threadId,
			this.expiryCutoff(),
		);
		for (const row of rows) {
			const checkpoint = this.parseSuspendedState(row.state, threadId);
			const pending = checkpoint?.pendingToolCalls[toolCallId];
			if (pending?.suspended) return row.runId;
		}
		return null;
	}

	/**
	 * The agent's open (unexpired, still parked) checkpoint for a thread, or
	 * null. The authoritative "is this conversation suspended right now?"
	 * lookup: unlike the `suspended` execution record, a checkpoint stops being
	 * suspended the moment the run is resumed or cancelled.
	 */
	async findSuspendedForThread(
		agentId: string,
		threadId: string,
		ctx: OperationContext = {},
		{ includeBackground = true }: { includeBackground?: boolean } = {},
	): Promise<SerializableAgentState | null> {
		const rows = await this.agentCheckpointRepository.findActiveForThread(
			agentId,
			threadId,
			this.expiryCutoff(),
			ctx,
		);
		for (const row of rows) {
			const checkpoint = this.parseSuspendedState(row.state, threadId);
			if (checkpoint && (includeBackground || !getBackgroundApproval(checkpoint)))
				return checkpoint;
		}
		return null;
	}

	async findBackgroundApprovalToolCalls(agentId: string, threadId: string): Promise<string[]> {
		const rows = await this.agentCheckpointRepository.findActiveForThread(
			agentId,
			threadId,
			this.expiryCutoff(),
		);
		return rows.flatMap((row) => {
			const checkpoint = row.state
				? jsonParse<SerializableAgentState | null>(row.state, { fallbackValue: null })
				: null;
			if (
				!checkpoint ||
				checkpoint.persistence?.threadId !== threadId ||
				checkpoint.persistence.delegated
			)
				return [];
			// A crash after the resume claim leaves an unknown outcome. Keep the
			// call visible to later turns without giving them permission to retry it.
			const approval = getBackgroundApproval(checkpoint, { includeClaimed: true });
			return approval ? [approval.call.toolCallId] : [];
		});
	}

	async hasNoConflictingThreadResource(
		agentId: string,
		threadId: string,
		resourceId: string,
	): Promise<boolean> {
		const rows = await this.agentCheckpointRepository.findRetainedByThreadId(threadId);
		for (const row of rows) {
			if (!row.state) continue;
			const state = jsonParse<SerializableAgentState | null>(row.state, { fallbackValue: null });
			if (
				state?.persistence?.threadId === threadId &&
				(row.agentId !== agentId || state.persistence.resourceId !== resourceId)
			) {
				return false;
			}
		}
		return true;
	}

	async findDelegatedSuspensionForThread(agentId: string, threadId: string) {
		const rows = await this.agentCheckpointRepository.findActiveForThread(
			agentId,
			threadId,
			this.expiryCutoff(),
		);
		for (const row of rows) {
			if (!row.state) continue;
			const checkpoint = jsonParse<SerializableAgentState>(row.state);
			if (
				checkpoint.status !== 'suspended' ||
				!checkpoint.persistence?.delegated ||
				checkpoint.persistence.threadId !== threadId
			)
				continue;
			return {
				runId: row.runId,
				checkpoint,
				serializedState: row.state,
				updatedAt: row.updatedAt,
				expiresAt: new Date(
					row.updatedAt.getTime() +
						this.agentsConfig.checkpointTtlSeconds * Time.seconds.toMilliseconds,
				),
			};
		}
		return undefined;
	}

	async deleteDelegatedForThread(agentId: string, threadId: string): Promise<void> {
		const rows = await this.agentCheckpointRepository.findRetainedByThreadId(threadId);
		const visited = new Set<string>();
		for (const row of rows) {
			if (row.agentId === agentId) await this.deleteDelegation(row.runId, agentId, visited);
		}
	}

	async markUserPaused(
		agentId: string,
		suspension: {
			runId: string;
			checkpoint: SerializableAgentState;
			serializedState: string;
			updatedAt: Date;
		},
	): Promise<boolean> {
		// Preserve the approval and its expiry. A concurrent resume must win or lose atomically.
		return await this.agentCheckpointRepository.markUserPaused(
			suspension.runId,
			agentId,
			suspension.serializedState,
			JSON.stringify({ ...suspension.checkpoint, finishReason: 'paused' }),
			suspension.updatedAt,
		);
	}

	private async deleteDelegation(
		runId: string,
		agentId: string,
		visited: Set<string>,
	): Promise<void> {
		const identity = `${agentId}\0${runId}`;
		if (visited.has(identity)) return;
		visited.add(identity);
		const status = await this.getStatus(runId, agentId);
		const checkpoint = status.status === 'not-found' ? undefined : status.checkpoint;
		const children = checkpoint ? getDelegatedChildCheckpoints(checkpoint, agentId) : [];
		// Keep the parent until all children are cleared so reconciliation can retry.
		for (const child of children) await this.deleteDelegation(child.runId, child.agentId, visited);
		await this.delete(runId, agentId);
	}

	private parseSuspendedState(
		state: string | null,
		threadId: string,
	): SerializableAgentState | null {
		if (!state) return null;
		let parsed: SerializableAgentState | null;
		try {
			parsed = jsonParse<SerializableAgentState | null>(state);
		} catch {
			return null;
		}
		if (parsed?.status !== 'suspended' || parsed.persistence?.delegated === true) return null;
		if (parsed.persistence?.threadId !== threadId) return null;
		return parsed;
	}

	async getStatus(
		key: string,
		agentId: string,
		ctx: OperationContext = {},
	): Promise<CheckpointStatus> {
		const checkpoint = await this.agentCheckpointRepository.findByRunIdAndAgentId(
			key,
			agentId,
			ctx,
		);
		if (!checkpoint) return { status: 'not-found' };
		if (checkpoint.state === null) return { status: 'expired' };
		const state = jsonParse<SerializableAgentState>(checkpoint.state);
		if (
			checkpoint.expired ||
			(checkpoint.updatedAt < this.expiryCutoff() &&
				!(await this.agentCheckpointRepository.isRetainedForApproval(key, ctx)))
		)
			return { status: 'expired', checkpoint: state };
		return { status: 'active', checkpoint: state };
	}

	async delete(key: string, agentId: string): Promise<void> {
		await this.agentCheckpointRepository.expireByRunIdAndAgentId(key, agentId);
	}

	/**
	 * Marks checkpoints past their TTL as expired. Returns the thread ids of the
	 * checkpoints this pass expired. A failure propagates to the caller.
	 */
	async pruneStaleSuspensions(ctx: OperationContext = {}): Promise<string[]> {
		const ttlMs = this.agentsConfig.checkpointTtlSeconds * Time.seconds.toMilliseconds;
		const cutoffDate = new Date(Date.now() - ttlMs);
		const { affected, threadIds } = await this.agentCheckpointRepository.expireStale(
			cutoffDate,
			ctx,
		);
		if (affected > 0) {
			this.logger.info('Marked stale agent checkpoints as expired', { count: affected });
		} else {
			this.logger.debug('No stale agent checkpoints to expire');
		}
		return threadIds;
	}
}
