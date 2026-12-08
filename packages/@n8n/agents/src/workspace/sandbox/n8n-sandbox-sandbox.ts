import { SandboxClient, SandboxServiceError } from '@n8n/sandbox-client';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { BaseSandbox } from './base-sandbox';
import { toShellCommand } from './shell-command';
import type { N8nSandboxConfig } from './types';
import { raceWithAbort } from '../../sdk/abort';
import type {
	AbortableOptions,
	CommandResult,
	ExecuteCommandOptions,
	ProviderStatus,
	SandboxInfo,
} from '../types';

function isNotFound(error: unknown): boolean {
	return error instanceof SandboxServiceError && error.status === 404;
}

export interface N8nSandboxServiceSandboxOptions {
	/** Lowercase UUID to create or reconnect to; the service generates one when omitted. */
	id?: string;
	/** When true, the service deletes the sandbox once it goes idle instead of stopping it. */
	ephemeral?: boolean;
	apiKey?: string;
	serviceUrl?: string;
	timeout?: number;
	env?: Record<string, string>;
	volumes?: N8nSandboxConfig['volumes'];
}

/** Native agents sandbox adapter backed by the n8n sandbox service HTTP API. */
export class N8nSandboxServiceSandbox extends BaseSandbox {
	readonly name = 'N8nSandboxServiceSandbox';

	readonly provider = 'n8n-sandbox';

	status: ProviderStatus = 'pending';

	private readonly instanceId = `n8n-sandbox-${randomUUID()}`;

	private readonly client: SandboxClient;

	private readonly timeout: number;

	/** Deadline for the existence check after a 404, so a hung service fails fast. */
	private static readonly PROBE_TIMEOUT_MS = 10_000;

	private static readonly HOME_DIR = '/home/user';

	private static readonly WORKSPACE_DIR = `${N8nSandboxServiceSandbox.HOME_DIR}/workspace`;

	private sandboxId?: string;

	private createdAt?: Date;

	private recoveryPromise?: Promise<void>;

	constructor(private readonly options: N8nSandboxServiceSandboxOptions) {
		super();
		this.client = new SandboxClient({
			apiKey: options.apiKey,
			baseUrl: options.serviceUrl,
		});
		this.sandboxId = options.id;
		this.timeout = options.timeout ?? 300_000;
	}

	get id(): string {
		return this.sandboxId ?? this.instanceId;
	}

	override async start(): Promise<void> {
		const sandbox = await this.createSandbox();
		this.sandboxId = sandbox.id;
		this.createdAt = new Date(sandbox.createdAt * 1000);
	}

	override async destroy(): Promise<void> {
		if (!this.sandboxId) return;
		try {
			await this.withLifecycleTimeout(this.client.deleteSandbox(this.sandboxId));
		} catch (error) {
			if (error instanceof SandboxServiceError && error.status === 404) return;
			throw error;
		}
	}

	override async stop(): Promise<void> {
		// The remote service only supports create/delete today. Keep stop as a
		// local lifecycle transition so BaseSandbox can manage status correctly.
	}

	async getInfo(): Promise<SandboxInfo> {
		await this.ensureRunning();
		const sandbox = await this.client.getSandbox(this.requireSandboxId());
		return {
			id: sandbox.id,
			name: this.name,
			provider: this.provider,
			status: this.status,
			createdAt: this.createdAt ?? new Date(sandbox.createdAt * 1000),
			metadata: {
				lastActiveAt: new Date(sandbox.lastActiveAt * 1000).toISOString(),
				remoteStatus: sandbox.status,
				workingDirectory: N8nSandboxServiceSandbox.WORKSPACE_DIR,
			},
		};
	}

	override getInstructions(): string {
		return [
			'Cloud sandbox with isolated execution (TypeScript runtime).',
			`Default working directory: ${N8nSandboxServiceSandbox.WORKSPACE_DIR}.`,
			`Command timeout: ${Math.ceil(this.timeout / 1000)}s.`,
		].join(' ');
	}

	override async executeCommand(
		command: string,
		args: string[] = [],
		options?: ExecuteCommandOptions,
	): Promise<CommandResult> {
		const result = await this.withClient(
			async (client, sandboxId) =>
				await client.exec(sandboxId, {
					command: toShellCommand(command, args),
					env: this.compactEnv(options?.env),
					workdir: options?.cwd,
					timeoutMs: options?.timeout ?? this.timeout,
					abortSignal: options?.abortSignal,
					onStdout: options?.onStdout,
					onStderr: options?.onStderr,
				}),
			options,
		);

		return {
			command,
			args,
			success: result.success,
			exitCode: result.exitCode,
			stdout: result.stdout,
			stderr: result.stderr,
			executionTimeMs: result.executionTimeMs,
			timedOut: result.timedOut,
			killed: result.killed,
		};
	}

	/**
	 * Run an operation against the remote sandbox. If the service removed the
	 * sandbox (idle reaping, runner restart), create it again under the same id
	 * and retry once. The new sandbox starts empty.
	 */
	async withClient<T>(
		op: (client: SandboxClient, sandboxId: string) => Promise<T>,
		options?: AbortableOptions,
	): Promise<T> {
		const attempt = async () => {
			await this.ensureRunning({ abortSignal: options?.abortSignal });
			return await op(this.client, this.requireSandboxId());
		};
		try {
			return await attempt();
		} catch (error) {
			// A 404 can also mean a missing file or execution, so ask the service
			// whether the sandbox itself is gone before recreating it.
			if (!isNotFound(error) || !(await this.isRemoteGone())) throw error;
			await this.recover();
			return await attempt();
		}
	}

	private async isRemoteGone(): Promise<boolean> {
		if (!this.sandboxId) return false;
		try {
			const timeoutMs = Math.min(this.timeout, N8nSandboxServiceSandbox.PROBE_TIMEOUT_MS);
			await raceWithAbort(this.client.getSandbox(this.sandboxId), AbortSignal.timeout(timeoutMs));
			return false;
		} catch (error) {
			return isNotFound(error);
		}
	}

	/** Concurrent failed operations share one recreate. */
	private async recover(): Promise<void> {
		this.recoveryPromise ??= (async () => {
			this.markNeedsStart();
			await this.ensureRunning();
		})().finally(() => {
			this.recoveryPromise = undefined;
		});
		await this.recoveryPromise;
	}

	private async createSandbox() {
		const existingId = this.sandboxId;
<<<<<<< HEAD
		const creation = this.client.createSandbox({
			id: existingId,
			ephemeral: this.options.ephemeral,
			egress: 'public',
			...(this.options.volumes?.length ? { volumes: this.options.volumes } : {}),
=======
		const { volumes } = this.options;
		const create = async (withVolumes: boolean) =>
			await this.client.createSandbox({
				id: existingId,
				ephemeral: this.options.ephemeral,
				egress: this.options.egress ?? 'public',
				...(withVolumes && volumes?.length ? { volumes } : {}),
			});
		const creation = create(true).catch(async (error: unknown) => {
			// Volumes are fixed at creation. An existing sandbox that has other
			// volumes (or none) keeps working when the create names none.
			if (
				existingId &&
				volumes?.length &&
				error instanceof SandboxServiceError &&
				error.status === 409 &&
				error.reason === 'sandbox_settings_mismatch'
			) {
				return await create(false);
			}
			throw error;
>>>>>>> 99c83ee3 (fix(ai-builder): Keep existing sandboxes on their volume when it changes (no-changelog) (#46618))
		});
		try {
			return await this.withLifecycleTimeout(creation);
		} catch (error) {
			if (!existingId) {
				void creation.then(async ({ id }) => await this.client.deleteSandbox(id)).catch(() => {});
			}
			throw error;
		}
	}

	private async withLifecycleTimeout<T>(operation: Promise<T>): Promise<T> {
		return await raceWithAbort(operation, AbortSignal.timeout(this.timeout));
	}

	/** Merges constructor-level env with per-command env, filtering out undefined values. */
	private compactEnv(env: NodeJS.ProcessEnv | undefined): Record<string, string> | undefined {
		const merged = {
			...this.options.env,
			...env,
		};
		const entries = Object.entries(merged).filter(
			(entry): entry is [string, string] => typeof entry[1] === 'string',
		);
		return entries.length > 0 ? Object.fromEntries(entries) : undefined;
	}

	private requireSandboxId(): string {
		assert(this.sandboxId, 'Sandbox has not been created yet');
		return this.sandboxId;
	}
}
