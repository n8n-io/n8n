import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { SandboxServiceError, type CreateCodeSandboxOptions } from '@n8n/sandbox-client';
import { LruCache } from '@n8n/utils/lru-cache';
import { InstanceSettings } from 'n8n-core';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { CodeSandboxClient } from './code-sandbox-client';
import { GroupDrainBatch } from './group-drain-batch';
import type { ScopeKey } from './scope-key';
import type { CodeTaskOutcome } from './task-outcome';

export type SandboxOptions = Omit<CreateCodeSandboxOptions, 'name' | 'group'>;

export interface CodeTask {
	taskId: string;
	taskInput: Buffer;
	signal?: AbortSignal;
}

const MAX_SANDBOXES_PER_SCOPE = 4;
const FULL_WAIT_DEADLINE_MS = 30_000;
const FULL_RETRY_DELAY_MS = 200;
const FULL_RETRY_MAX_DELAY_MS = 1_000;
const CACHE_SIZE = 1_000;

export class CodeSandboxesFullError extends OperationalError {
	constructor() {
		super('All code sandboxes of the scope stayed full');
	}
}

@Service()
export class ScopeClient {
	private readonly sandboxIds = new LruCache<string, string>(CACHE_SIZE);

	private readonly lastShards = new LruCache<string, number>(CACHE_SIZE);

	constructor(
		private readonly client: CodeSandboxClient,
		private readonly instanceSettings: InstanceSettings,
		private readonly logger: Logger,
		private readonly groupDrainBatch: GroupDrainBatch,
	) {}

	async runTask(
		scopeKey: ScopeKey,
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome> {
		try {
			return await this.runInScope(scopeKey, options, task);
		} finally {
			if (scopeKey.singleUse) {
				// Not awaited, so a slow delete does not delay the task outcome
				void this.releaseScope(scopeKey, options);
			}
		}
	}

	/**
	 * Closes the group of the execution. Returns at once and never throws. The sandboxes of the
	 * group finish their running tasks, and a later task of the execution gets a new sandbox.
	 */
	closeExecutionGroup(executionId: string): void {
		this.groupDrainBatch.add(this.executionGroup(executionId));
	}

	/**
	 * Closes the group of an execution that has a globally unique id, like `closeExecutionGroup`.
	 * All instances build the same group, so an instance that created no sandbox can close it.
	 */
	closeGloballyUniqueExecutionGroup(executionId: string): void {
		this.groupDrainBatch.add(this.executionGroup(executionId, true));
	}

	private async runInScope(
		scopeKey: ScopeKey,
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome> {
		const deadline = Date.now() + FULL_WAIT_DEADLINE_MS;
		const firstShard = this.lastShards.get(scopeKey.value) ?? 0;
		let retryDelayMs = FULL_RETRY_DELAY_MS;

		while (true) {
			for (let i = 0; i < MAX_SANDBOXES_PER_SCOPE; i++) {
				task.signal?.throwIfAborted();
				if (Date.now() >= deadline) throw new CodeSandboxesFullError();

				const shard = (firstShard + i) % MAX_SANDBOXES_PER_SCOPE;
				// Remember the shard before the run, so a task that arrives during a long run skips the full shards
				this.lastShards.set(scopeKey.value, shard);
				const outcome = await this.runOnShard(
					this.sandboxName(scopeKey, options, shard),
					this.sandboxGroup(scopeKey),
					options,
					task,
				);
				if (outcome !== 'full') return outcome;
			}

			await sleep(retryDelayMs, undefined, { signal: task.signal });
			retryDelayMs = Math.min(retryDelayMs * 2, FULL_RETRY_MAX_DELAY_MS);
		}
	}

	/** Deletes the sandboxes of the scope. A failed delete is only logged, because the sandbox service expires idle sandboxes. */
	private async releaseScope(scopeKey: ScopeKey, options: SandboxOptions) {
		// All shard names get a delete, also the unused ones. To track the used shards needs
		// more state, and a missed name leaves a sandbox behind.
		const names = Array.from({ length: MAX_SANDBOXES_PER_SCOPE }, (_, shard) =>
			this.sandboxName(scopeKey, options, shard),
		);
		const deletes = await Promise.allSettled(
			names.map(async (name) => await this.deleteSandboxes(name)),
		);
		this.lastShards.delete(scopeKey.value);
		this.warnAboutFailedDeletes(scopeKey, deletes);
	}

	private warnAboutFailedDeletes(scopeKey: ScopeKey, deletes: Array<PromiseSettledResult<void>>) {
		const failures = deletes.filter((result) => result.status === 'rejected');
		if (failures.length > 0) {
			this.logger.warn('Failed to delete code sandboxes of a single-use scope', {
				scope: scopeKey.value,
				failedDeletes: failures.length,
				error: failures[0].reason as unknown,
			});
		}
	}

	private async deleteSandboxes(name: string) {
		this.sandboxIds.delete(name);
		await this.client.deleteSandboxesByName(name);
	}

	private async runOnShard(
		name: string,
		group: string | undefined,
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome | 'full'> {
		const sandboxId = this.sandboxIds.get(name) ?? (await this.createSandbox(name, group, options));
		try {
			return await this.runOrFull(sandboxId, task);
		} catch (error) {
			// The sandbox is deleted or draining, so create a new sandbox for this name
			if (!hasStatus(error, 404) && !hasStatus(error, 410)) throw error;
			this.sandboxIds.delete(name);
		}

		return await this.runOrFull(await this.createSandbox(name, group, options), task);
	}

	private async createSandbox(name: string, group: string | undefined, options: SandboxOptions) {
		// TODO(CET-1277): pass the task signal, so a cancel stops a create that gets no response.
		const { id } = await this.client.getOrCreateSandbox({ ...options, name, group });
		this.sandboxIds.set(name, id);
		return id;
	}

	private async runOrFull(sandboxId: string, task: CodeTask): Promise<CodeTaskOutcome | 'full'> {
		try {
			return await this.client.runTask(sandboxId, task.taskId, task.taskInput, task.signal);
		} catch (error) {
			if (hasStatus(error, 429)) return 'full';
			throw error;
		}
	}

	private sandboxName(scopeKey: ScopeKey, options: SandboxOptions, shard: number) {
		const { runtime, runtimeVersion, maxConcurrency, memoryMb, idleTimeoutMs, maxAgeMs } = options;
		const parts = [
			...this.instanceNameParts(scopeKey),
			scopeKey.value,
			runtime,
			runtimeVersion,
			maxConcurrency,
			memoryMb,
			idleTimeoutMs,
			maxAgeMs,
			shard,
		];
		return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
	}

	/** Returns the instance id as the first part of a sandbox name. A scope that all instances share has no such part. */
	private instanceNameParts({ hasGloballyUniqueExecutionId }: ScopeKey) {
		return hasGloballyUniqueExecutionId ? [] : [this.instanceSettings.instanceId];
	}

	/** Returns the group of the execution of the scope. A scope with no execution has no group. */
	private sandboxGroup({ executionId, hasGloballyUniqueExecutionId }: ScopeKey) {
		return executionId ? this.executionGroup(executionId, hasGloballyUniqueExecutionId) : undefined;
	}

	/** Returns the group of the sandboxes of the execution. A globally unique execution id gets no instance hash, so all instances build the same group. */
	private executionGroup(executionId: string, hasGloballyUniqueExecutionId = false) {
		const execution = `e:${executionId}`;
		return hasGloballyUniqueExecutionId ? execution : `${this.instanceHash()}:${execution}`;
	}

	/** Returns a hash of the instance id. An instance id can be any string, and its hash always follows the group rule of the sandbox service. */
	private instanceHash() {
		return createHash('sha256').update(this.instanceSettings.instanceId).digest('hex');
	}
}

function hasStatus(error: unknown, status: number) {
	return error instanceof SandboxServiceError && error.status === status;
}
