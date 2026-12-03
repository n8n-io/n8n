import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { SandboxServiceError, type CreateCodeSandboxOptions } from '@n8n/sandbox-client';
import { LruCache } from '@n8n/utils/lru-cache';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { raceAbort } from '@n8n/utils/race-abort';
import { InstanceSettings } from 'n8n-core';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { CodeSandboxClient } from './code-sandbox-client';
import { CodeSandboxScopeClosedError, OpenScopes } from './open-scopes';
import type { ScopeKey } from './scope-key';
import type { CodeTaskOutcome } from './task-outcome';

export type SandboxOptions = Omit<CreateCodeSandboxOptions, 'name'>;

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

	private readonly openScopes = new OpenScopes(CACHE_SIZE);

	private readonly runningTasks = new Set<Promise<CodeTaskOutcome>>();

	private readonly runningCloses = new Map<string, Promise<void>>();

	constructor(
		private readonly client: CodeSandboxClient,
		private readonly instanceSettings: InstanceSettings,
		private readonly logger: Logger,
	) {}

	async runTask(
		scopeKey: ScopeKey,
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome> {
		const run = this.runInScope(scopeKey, options, task);
		this.runningTasks.add(run);
		try {
			return await run;
		} finally {
			this.runningTasks.delete(run);
			if (scopeKey.singleUse) {
				// Not awaited, so a slow delete does not delay the task outcome
				void this.closeScope(scopeKey);
			}
		}
	}

	/**
	 * Deletes the sandboxes that this process used for the scope, and stops their tasks.
	 * Never rejects. A failed delete is only logged, because the sandbox service expires idle sandboxes.
	 */
	async closeScope(scopeKey: ScopeKey): Promise<void> {
		await this.closeScopes([scopeKey.value]);
	}

	/**
	 * Closes the open scopes of this process whose key starts with `prefix`, and waits for the
	 * closes of such scopes that already run. Never rejects.
	 */
	async closeScopesWithPrefix(prefix: string): Promise<void> {
		const scopes = new Set([...this.openScopes.scopes(), ...this.runningCloses.keys()]);
		await this.closeScopes([...scopes].filter((scope) => scope.startsWith(prefix)));
	}

	/**
	 * Closes all scopes that this process used and did not close, and waits for the closes
	 * that already run. Never rejects.
	 */
	async closeOpenScopes(): Promise<void> {
		await Promise.all([...this.runningCloses.values(), this.closeScopes(this.openScopes.scopes())]);
	}

	private async closeScopes(scopes: string[]) {
		await Promise.all(
			scopes.map(async (scope) => await this.trackClose(scope, this.deleteSandboxesOfScope(scope))),
		);
	}

	/**
	 * Refuses the tasks that come after this call, then closes all open scopes. Never rejects.
	 * The refusal comes first, so no scope can open after the close.
	 */
	async closeForShutdown(): Promise<void> {
		this.openScopes.refuseNewScopes();
		await this.closeOpenScopes();
	}

	/** Resolves when no task of this process runs. Never rejects. */
	async waitForRunningTasks(): Promise<void> {
		while (this.runningTasks.size > 0) {
			await Promise.allSettled(this.runningTasks);
		}
	}

	private async runInScope(
		scopeKey: ScopeKey,
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome> {
		if (this.runningCloses.has(scopeKey.value)) {
			await this.waitForClose(scopeKey.value, this.stopsWaitForClose(task));
		}

		// All shard names get a delete at close, also the unused ones, so a create that got
		// no response leaves no sandbox behind.
		const closed = this.openScopes.add(scopeKey.value, this.shardNames(scopeKey, options));
		const signal = task.signal ? AbortSignal.any([closed, task.signal]) : closed;

		try {
			return await this.runOnFreeShard(scopeKey, options, { ...task, signal });
		} catch (error) {
			// A close stops the tasks of the scope, so a retry cannot create a sandbox after the close
			throw closed.aborted ? new CodeSandboxScopeClosedError(error) : error;
		}
	}

	private async runOnFreeShard(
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
					options,
					task,
				);
				if (outcome !== 'full') return outcome;
			}

			await sleep(retryDelayMs, undefined, { signal: task.signal });
			retryDelayMs = Math.min(retryDelayMs * 2, FULL_RETRY_MAX_DELAY_MS);
		}
	}

	/** Keeps the close of the scope, with the closes of the scope that still run, until it ends. */
	private async trackClose(scope: string, close: Promise<void>) {
		const closes = Promise.all([this.runningCloses.get(scope), close]).then(() => {});
		this.runningCloses.set(scope, closes);
		try {
			await closes;
		} finally {
			if (this.runningCloses.get(scope) === closes) {
				this.runningCloses.delete(scope);
			}
		}
	}

	/**
	 * Resolves when no close of the scope runs. A scope that opens again uses the same sandbox
	 * names, so a delete that is not done can delete the new sandbox.
	 * Rejects with the abort reason when `signal` aborts first.
	 */
	private async waitForClose(scope: string, signal: AbortSignal) {
		while (this.runningCloses.has(scope)) {
			await raceAbort(Promise.resolve(this.runningCloses.get(scope)), signal, () =>
				ensureError(signal.reason),
			);
		}
	}

	/**
	 * Aborts when the task is cancelled or when new scopes are refused. After the refusal the
	 * scope of the task cannot open, so the task must not wait for a delete that gets no response.
	 */
	private stopsWaitForClose(task: CodeTask): AbortSignal {
		const { newScopesRefused } = this.openScopes;
		return task.signal ? AbortSignal.any([newScopesRefused, task.signal]) : newScopesRefused;
	}

	private async deleteSandboxesOfScope(scope: string) {
		const names = this.openScopes.take(scope);
		this.lastShards.delete(scope);
		const deletes = await Promise.allSettled(
			names.map(async (name) => await this.deleteSandboxes(name)),
		);
		this.warnAboutFailedDeletes(scope, deletes);
	}

	private warnAboutFailedDeletes(scope: string, deletes: Array<PromiseSettledResult<void>>) {
		const failures = deletes.filter((result) => result.status === 'rejected');
		if (failures.length > 0) {
			this.logger.warn('Failed to delete code sandboxes of a scope', {
				scope,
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
		options: SandboxOptions,
		task: CodeTask,
	): Promise<CodeTaskOutcome | 'full'> {
		const sandboxId = this.sandboxIds.get(name) ?? (await this.createSandbox(name, options));
		try {
			return await this.runOrFull(sandboxId, task);
		} catch (error) {
			// The sandbox is deleted or draining, so create a new sandbox for this name
			if (!hasStatus(error, 404) && !hasStatus(error, 410)) throw error;
			this.sandboxIds.delete(name);
		}

		// A close of the scope deletes the sandbox too, and a new sandbox after it stays behind
		task.signal?.throwIfAborted();
		return await this.runOrFull(await this.createSandbox(name, options), task);
	}

	private async createSandbox(name: string, options: SandboxOptions) {
		// TODO(CET-1277): pass the task signal, so a cancel stops a create that gets no response.
		const { id } = await this.client.getOrCreateSandbox({ ...options, name });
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

	private shardNames(scopeKey: ScopeKey, options: SandboxOptions) {
		return Array.from({ length: MAX_SANDBOXES_PER_SCOPE }, (_, shard) =>
			this.sandboxName(scopeKey, options, shard),
		);
	}

	private sandboxName(scopeKey: ScopeKey, options: SandboxOptions, shard: number) {
		const { runtime, runtimeVersion, maxConcurrency, memoryMb, idleTimeoutMs, maxAgeMs } = options;
		const parts = [
			this.instanceSettings.instanceId,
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
}

function hasStatus(error: unknown, status: number) {
	return error instanceof SandboxServiceError && error.status === status;
}
