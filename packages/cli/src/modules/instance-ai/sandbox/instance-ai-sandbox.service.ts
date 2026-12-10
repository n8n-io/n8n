import { createHash } from 'node:crypto';

import { SandboxAcquisitionError, SandboxNotReadyError } from '@n8n/agents/sandbox';
import { getN8nVersion } from '@n8n/backend-common';
import type { InstanceAiConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import {
	createSandbox,
	createWorkspace,
	isSandboxWorkspaceInitialized,
	setupSandboxWorkspace,
	traceSandboxOperation,
	withSandboxLifecycleTrace,
	type ServiceProxyConfig,
	type InstanceAiContext,
	type Logger,
	type ManagedBackgroundTask,
	type SandboxConfig,
	type VerifiedWorkspaceBundles,
} from '@n8n/instance-ai';
import type { ErrorReporter } from 'n8n-core';
import { lowercaseUuidSchema } from '@n8n/api-types';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import { nanoid } from 'nanoid';
import { v5 as uuidv5, validate as isUuid } from 'uuid';

import { callAiServiceWithRetry } from '@/utils/ai-service-retry';

import {
	ASSISTANT_SHARED_VOLUME_MOUNT_PATH,
	buildAssistantSharedVolumeName,
} from './assistant-bundle-source';
import { normalizeSandboxProvider, requireN8nSandboxServiceUrl } from '../sandbox-provider';

const SANDBOX_NAME_MAX_LEN = 63;
const SANDBOX_LABEL_MAX_LEN = 63;
const NAME_PREFIX_SLUG_MAX_LEN = 24;
/** Marks the names of sandboxes without outbound network access. */
const NO_EGRESS_NAME_SUFFIX = '-noegress';
const UUID_LENGTH = 36;
/** Starts the names of v1 sandboxes without egress: `instance-ai-thread-<threadId>-noegress` is too long. */
const V1_NO_EGRESS_NAME_START = 'instance-ai-';
/** The longest prefix that fits in front of the name of a sandbox without egress, for each scheme. */
const NO_EGRESS_NAME_PREFIX_MAX_LEN: Record<SandboxIdentityScheme, number> = {
	assistant:
		SANDBOX_NAME_MAX_LEN - ('assistant-'.length + UUID_LENGTH + NO_EGRESS_NAME_SUFFIX.length) - 1,
	'instance-ai':
		SANDBOX_NAME_MAX_LEN -
		(V1_NO_EGRESS_NAME_START.length + UUID_LENGTH + NO_EGRESS_NAME_SUFFIX.length) -
		1,
};
const DEFAULT_SANDBOX_TTL_MS = 15 * 60 * 1000;

/** Cached runtime sandbox + workspace pair for a single thread. */
export type RuntimeSandboxEntry = {
	userId: string;
	sandbox: NonNullable<Awaited<ReturnType<typeof createSandbox>>>;
	workspace: NonNullable<ReturnType<typeof createWorkspace>>;
	configFingerprint: string;
	/** The sandbox has no outbound network access, so setup cannot install packages. */
	noEgress: boolean;
	/** Prebaked bundles already verified in this sandbox, shared across runs. */
	verifiedBundles: VerifiedWorkspaceBundles;
	setupComplete: boolean;
	setupPromise: Promise<void> | undefined;
	expiresAt: number;
	cleanupTimer?: ReturnType<typeof setTimeout>;
};

type SandboxCacheState = { fingerprint: string; config?: SandboxConfig };
type DaytonaSandboxConfig = Extract<SandboxConfig, { enabled: true; provider: 'daytona' }>;

function sandboxConfigFingerprint(config: object): string {
	return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

function slugifySandboxName(value: string, maxLen: number): string {
	const slug = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return slug.slice(0, maxLen).replace(/-+$/, '');
}

function slugifySandboxLabel(value: string, maxLen: number): string {
	return value
		.replace(/[^A-Za-z0-9_.-]+/g, '-')
		.replace(/^[-.]+|[-.]+$/g, '')
		.slice(0, maxLen)
		.replace(/[-.]+$/, '');
}

/**
 * How a thread id becomes a sandbox identity. Each scheme has its own base
 * name, so two runtimes that receive the same thread id never share a sandbox.
 * - `instance-ai`: the Assistant v1 runtime. Never change it: existing
 *   sandboxes are found again by this name. Without egress, the thread id must
 *   be a UUID.
 * - `assistant`: the Assistant agent on the Agents runtime. The thread id must
 *   be a lowercase UUID, and the name always keeps the full thread id.
 */
export type SandboxIdentityScheme = 'instance-ai' | 'assistant';

/**
 * A sandbox without egress gets its own name: providers reattach a sandbox by its
 * name, and keep the egress setting the sandbox was created with. Names of
 * sandboxes with egress never change, so existing sandboxes are found again.
 */
function getThreadScopedSandboxName(
	threadId: string,
	scheme: SandboxIdentityScheme,
	noEgress = false,
): string {
	if (scheme === 'assistant') {
		// Daytona names are lowercase, so a thread id that is not canonical could
		// give the same name as another thread id.
		if (!lowercaseUuidSchema.safeParse(threadId).success) {
			throw new UnexpectedError('The Assistant sandbox identity needs a lowercase UUID thread ID');
		}
		return `assistant-${threadId}${noEgress ? NO_EGRESS_NAME_SUFFIX : ''}`;
	}
	if (noEgress) {
		// `instance-ai-thread-<threadId>-noegress` is one character too long, so this name
		// starts differently. The name is never cut, so the thread id must be a UUID.
		if (!isUuid(threadId)) {
			throw new UnexpectedError('A v1 sandbox without egress needs a UUID thread ID');
		}
		// Lowercase, as the slug of the name with egress is.
		return `${V1_NO_EGRESS_NAME_START}${threadId.toLowerCase()}${NO_EGRESS_NAME_SUFFIX}`;
	}
	return `instance-ai-thread-${threadId}`;
}

/**
 * Returns an error message when the name prefix does not fit in front of the
 * name of a sandbox without egress. The prefix and the thread id are never cut.
 * Startup checks the Agents runtime limit. The v1 limit is shorter and is checked
 * only when a v1 sandbox is created: v1 with a prefix and without egress is rare.
 */
export function getNoEgressNamePrefixError(
	namePrefix: string,
	scheme: SandboxIdentityScheme = 'assistant',
): string | null {
	const maxLength = NO_EGRESS_NAME_PREFIX_MAX_LEN[scheme];
	const prefixSlug = slugifySandboxName(namePrefix, Number.MAX_SAFE_INTEGER);
	if (prefixSlug.length <= maxLength) return null;
	const runtime = scheme === 'assistant' ? 'Assistant' : 'Assistant v1';
	return `N8N_INSTANCE_AI_SANDBOX_NAME_PREFIX can have at most ${maxLength} characters when outbound network access from ${runtime} sandboxes is off. Use a shorter prefix.`;
}

function buildThreadScopedSandboxName(
	threadId: string,
	namePrefix: string | undefined,
	scheme: SandboxIdentityScheme,
	noEgress: boolean,
): string {
	if (scheme === 'assistant' || noEgress) {
		return buildUncutSandboxName(threadId, namePrefix, scheme, noEgress);
	}

	const parts: string[] = [];
	if (namePrefix) {
		const prefixSlug = slugifySandboxName(namePrefix, NAME_PREFIX_SLUG_MAX_LEN);
		if (prefixSlug) parts.push(prefixSlug);
	}
	const threadSlug = slugifySandboxName(
		getThreadScopedSandboxName(threadId, 'instance-ai'),
		SANDBOX_NAME_MAX_LEN,
	);
	if (threadSlug) parts.push(threadSlug);
	const name = slugifySandboxName(parts.join('-'), SANDBOX_NAME_MAX_LEN);
	if (!name) throw new UnexpectedError('Failed to build thread-scoped sandbox name');
	return name;
}

/**
 * The base name is already a valid name, and it stays complete. When the name
 * is too long, shorten the prefix: it is the same for all threads of the
 * instance, so a shorter prefix cannot make two threads share a name.
 */
function buildUncutSandboxName(
	threadId: string,
	namePrefix: string | undefined,
	scheme: SandboxIdentityScheme,
	noEgress: boolean,
): string {
	if (noEgress && namePrefix) {
		const prefixError = getNoEgressNamePrefixError(namePrefix, scheme);
		// An admin setting causes this, and a retry does not fix it.
		if (prefixError) throw new UserError(prefixError);
	}
	const baseName = getThreadScopedSandboxName(threadId, scheme, noEgress);
	const prefixBudget = Math.min(
		NAME_PREFIX_SLUG_MAX_LEN,
		SANDBOX_NAME_MAX_LEN - baseName.length - 1,
	);
	const prefixSlug = namePrefix ? slugifySandboxName(namePrefix, prefixBudget) : '';
	return prefixSlug ? `${prefixSlug}-${baseName}` : baseName;
}

function buildThreadScopedSandboxLabels(
	threadId: string,
	namePrefix: string | undefined,
	scheme: SandboxIdentityScheme,
	noEgress: boolean,
): Record<string, string> {
	const baseName = getThreadScopedSandboxName(threadId, scheme, noEgress);
	const labels: Record<string, string> = {
		'n8n-builder': slugifySandboxLabel(baseName, SANDBOX_LABEL_MAX_LEN),
		thread_id: slugifySandboxLabel(threadId, SANDBOX_LABEL_MAX_LEN),
	};
	if (noEgress) labels.egress = 'none';
	if (namePrefix) labels.name_prefix = slugifySandboxLabel(namePrefix, SANDBOX_LABEL_MAX_LEN);
	return labels;
}

/**
 * Fixed UUIDv5 namespace for deriving thread-scoped n8n-sandbox ids. Never
 * change it: any main must be able to recompute the id of a sandbox created
 * by an older process to reattach to it.
 */
const N8N_SANDBOX_THREAD_ID_NAMESPACE = '5e6c2f7a-93a1-4b0e-8f27-c1d6a3b9e514';

/** The n8n sandbox service only accepts lowercase UUID ids, so hash the thread-scoped name into a stable UUIDv5. */
function buildThreadScopedSandboxUuid(
	threadId: string,
	scheme: SandboxIdentityScheme,
	noEgress: boolean,
): string {
	return uuidv5(
		getThreadScopedSandboxName(threadId, scheme, noEgress),
		N8N_SANDBOX_THREAD_ID_NAMESPACE,
	);
}

/**
 * Give the sandbox a deterministic, thread-derived identity so any process —
 * after a restart, a cache eviction, or on another main — resolves the same
 * remote sandbox instead of creating a duplicate and orphaning the old one.
 */
function withThreadScopedSandboxIdentity(
	config: SandboxConfig,
	threadId: string,
	scheme: SandboxIdentityScheme,
): SandboxConfig {
	if (!config.enabled) return config;

	const noEgress = config.egress === 'none';
	if (config.provider === 'n8n-sandbox') {
		return { ...config, id: buildThreadScopedSandboxUuid(threadId, scheme, noEgress) };
	}

	const name = buildThreadScopedSandboxName(threadId, config.namePrefix, scheme, noEgress);
	return {
		...config,
		id: name,
		name,
		labels: {
			...buildThreadScopedSandboxLabels(threadId, config.namePrefix, scheme, noEgress),
			...config.labels,
		},
	};
}

/** Thread-run state the sandbox lifecycle consults to know when a workspace is still in use. */
export type InstanceAiSandboxRunState = {
	getActiveRunId: (threadId: string) => string | undefined;
	hasSuspendedRun: (threadId: string) => boolean;
};

/** Background-task view the sandbox lifecycle consults to know when a workspace is still in use. */
export type InstanceAiSandboxBackgroundTasks = {
	getRunningTasks: (threadId: string) => ManagedBackgroundTask[];
};

/** Settings collaborator that resolves provider credentials from admin config. */
export type InstanceAiSandboxSettings = {
	resolveDaytonaConfig: () => Promise<{ apiUrl?: string; apiKey?: string }>;
	resolveN8nSandboxConfig: () => Promise<{ serviceUrl?: string; apiKey?: string }>;
};

/** Proxy collaborator that routes Daytona traffic through the AI assistant service. */
export type InstanceAiSandboxProxy = {
	isProxyEnabled: () => boolean;
	getClient: () => Promise<{
		getSandboxProxyConfig: () => Promise<{ image?: string }>;
		getSandboxProxyBaseUrl: () => string;
		getInstanceAiApiProxyToken: (
			user: { id: string },
			options: { userMessageId: string },
		) => Promise<{ accessToken: string }>;
	}>;
};

export type InstanceAiSandboxServiceOptions = {
	config: InstanceAiConfig;
	logger: Logger;
	errorReporter: ErrorReporter;
	runState: InstanceAiSandboxRunState;
	backgroundTasks: InstanceAiSandboxBackgroundTasks;
	settingsService: InstanceAiSandboxSettings;
	aiService: InstanceAiSandboxProxy;
	/** How thread ids become sandbox identities. Defaults to `instance-ai`. */
	identityScheme?: SandboxIdentityScheme;
	resolveTracingConfig?: (
		threadId: string,
		userId?: string,
	) => Promise<{ userId: string; proxyConfig?: ServiceProxyConfig }>;
};

/**
 * Owns the per-thread runtime sandbox/workspace lifecycle for Instance AI.
 *
 * Each conversation thread gets a single shared sandbox + workspace, created
 * lazily on first use and reused across runs and background tasks. Sandbox
 * identities are deterministic (derived from the thread ID — a name for
 * Daytona, a UUIDv5 for the n8n sandbox service) so a restarted process — or
 * another main in a multi-main deployment — reconnects to the same remote
 * sandbox instead of spawning a duplicate. An in-process TTL drops idle cache
 * entries so the map cannot grow without bound; the provider reclaims the
 * remote sandbox itself (Daytona auto-stop, sandbox-service idle reaping), so
 * an idle eviction never destroys live work.
 */
export class InstanceAiSandboxService {
	/**
	 * Shared runtime workspaces keyed by thread ID. This is only an in-process
	 * cache; deterministic sandbox identities let providers reconnect after restart
	 * or from another main when the thread uses the workspace again.
	 */
	private readonly sandboxes = new Map<string, RuntimeSandboxEntry>();

	/** In-flight runtime workspace creations keyed by thread ID. */
	private readonly sandboxCreations = new Map<
		string,
		{ userId: string; fingerprint: string; promise: Promise<RuntimeSandboxEntry | undefined> }
	>();

	private cacheGeneration = 0;

	/** Run in which the last sandbox start of each thread failed, keyed by thread ID. */
	private readonly failedStartRuns = new Map<string, string>();

	constructor(private readonly options: InstanceAiSandboxServiceOptions) {}

	private get logger(): Logger {
		return this.options.logger;
	}

	private get instanceAiConfig(): InstanceAiConfig {
		return this.options.config;
	}

	private get identityScheme(): SandboxIdentityScheme {
		return this.options.identityScheme ?? 'instance-ai';
	}

	getSandboxConfigFromEnv(): SandboxConfig {
		const {
			sandboxEnabled,
			sandboxEgressEnabled,
			sandboxProvider,
			daytonaApiUrl,
			daytonaApiKey,
			n8nSandboxServiceUrl,
			n8nSandboxServiceApiKey,
			sandboxImage,
			sandboxSnapshot,
			sandboxTimeout,
			sandboxNamePrefix,
			sandboxEphemeral,
			sandboxSharedVolumeEnabled,
			sandboxAutoStopMinutes,
			sandboxAutoArchiveMinutes,
			sandboxAutoDeleteMinutes,
			daytonaTokenRefreshSkewMs,
		} = this.instanceAiConfig;
		const provider = normalizeSandboxProvider(sandboxProvider);
		if (!sandboxEnabled) {
			return {
				enabled: false,
				provider,
				timeout: sandboxTimeout,
			};
		}

		// Leave the field out when egress is on, so the config of existing sandboxes stays the same.
		const egress = sandboxEgressEnabled === false ? { egress: 'none' as const } : {};

		if (provider === 'daytona') {
			return {
				enabled: true,
				provider: 'daytona',
				...egress,
				daytonaApiUrl: daytonaApiUrl || undefined,
				daytonaApiKey: daytonaApiKey || undefined,
				image: sandboxImage || undefined,
				snapshot: sandboxSnapshot || undefined,
				n8nVersion: getN8nVersion() || undefined,
				timeout: sandboxTimeout,
				namePrefix: sandboxNamePrefix || undefined,
				ephemeral: sandboxEphemeral,
				autoStopInterval: sandboxAutoStopMinutes,
				autoArchiveInterval: sandboxAutoArchiveMinutes,
				// Ephemeral sandboxes delete on stop; Daytona forces autoDeleteInterval to 0 and warns
				// if we also pass a non-zero value, so leave it unset on the ephemeral path.
				autoDeleteInterval: sandboxEphemeral ? undefined : sandboxAutoDeleteMinutes,
				refreshSkewMs: daytonaTokenRefreshSkewMs,
			};
		}

		const sharedVolumeName = sandboxSharedVolumeEnabled
			? buildAssistantSharedVolumeName(getN8nVersion())
			: undefined;
		const sharedVolumes = sharedVolumeName
			? [
					{
						name: sharedVolumeName,
						mountPath: ASSISTANT_SHARED_VOLUME_MOUNT_PATH,
						optional: true,
					},
				]
			: undefined;

		return {
			enabled: true,
			provider: 'n8n-sandbox',
			...egress,
			serviceUrl: requireN8nSandboxServiceUrl(n8nSandboxServiceUrl),
			apiKey: n8nSandboxServiceApiKey || undefined,
			timeout: sandboxTimeout,
			ephemeral: sandboxEphemeral,
			...(sharedVolumes ? { volumes: sharedVolumes } : {}),
		};
	}

	async resolveSandboxConfig(user: Pick<User, 'id'>): Promise<SandboxConfig> {
		const base = this.getSandboxConfigFromEnv();
		if (!base.enabled) return base;
		if (base.provider === 'daytona') {
			// If AI assistant service is available, route Daytona calls through its sandbox proxy
			if (this.options.aiService.isProxyEnabled()) {
				const client = await this.options.aiService.getClient();
				const proxyConfig = await callAiServiceWithRetry(
					'Sandbox proxy config fetch',
					async () => await client.getSandboxProxyConfig(),
					this.logger,
					this.options.errorReporter,
				);
				return {
					...base,
					daytonaApiUrl: client.getSandboxProxyBaseUrl(),
					image: proxyConfig.image,
					logger: this.logger,
					getAuthToken: async () => {
						const token = await callAiServiceWithRetry(
							'Sandbox proxy token mint',
							async () =>
								await client.getInstanceAiApiProxyToken(
									{ id: user.id },
									{ userMessageId: nanoid() },
								),
							this.logger,
							this.options.errorReporter,
						);

						return token.accessToken;
					},
				};
			}

			return await this.resolveDirectDaytonaConfig(base);
		}
		const sandbox = await this.options.settingsService.resolveN8nSandboxConfig();
		return {
			...base,
			serviceUrl: sandbox.serviceUrl ?? base.serviceUrl,
			apiKey: sandbox.apiKey ?? base.apiKey,
		};
	}

	/** Direct mode: Daytona credentials from env vars or admin credential. */
	private async resolveDirectDaytonaConfig(base: DaytonaSandboxConfig): Promise<SandboxConfig> {
		const daytona = await this.options.settingsService.resolveDaytonaConfig();
		const daytonaApiKey = daytona.apiKey ?? base.daytonaApiKey;
		if (!daytonaApiKey) {
			throw new OperationalError(
				'The Daytona sandbox is enabled in direct mode but no API key is configured. Set the Daytona API key environment variable or connect the Daytona credential.',
			);
		}
		return {
			...base,
			daytonaApiUrl: daytona.apiUrl ?? base.daytonaApiUrl,
			daytonaApiKey,
		};
	}

	async getOrCreateWorkspaceEntry(
		threadId: string,
		user: User,
	): Promise<RuntimeSandboxEntry | undefined> {
		let outcome = 'acquired';
		return await traceSandboxOperation(
			'acquire',
			{
				inputs: { threadId },
				processResult: (entry) => ({
					outputs: {
						outcome: entry ? outcome : 'disabled',
						sandboxId: entry?.sandbox.id,
						provider: entry?.sandbox.provider,
					},
				}),
			},
			async () => {
				const cacheGeneration = this.cacheGeneration;
				const cacheState = await traceSandboxOperation(
					'resolve-config',
					{ inputs: { threadId } },
					async () => await this.resolveSandboxCacheState(user),
				);
				if (cacheGeneration !== this.cacheGeneration) {
					return await this.getOrCreateWorkspaceEntry(threadId, user);
				}
				const existing = this.sandboxes.get(threadId);
				if (existing) {
					this.assertSandboxOwner(threadId, existing.userId, user);
					if (
						existing.configFingerprint !== cacheState.fingerprint ||
						(this.isSandboxEntryExpired(existing) && !this.isSandboxInUse(threadId))
					) {
						this.evictSandboxEntry(
							threadId,
							existing,
							existing.configFingerprint !== cacheState.fingerprint ? 'config_changed' : 'idle',
						);
					} else {
						this.touchSandboxEntry(threadId, existing);
						outcome = 'cached';
						return existing;
					}
				}

				const pending = this.sandboxCreations.get(threadId);
				if (pending) this.assertSandboxOwner(threadId, pending.userId, user);
				if (pending?.fingerprint === cacheState.fingerprint) {
					outcome = 'shared_acquisition';
					return await pending.promise;
				}

				const creation = this.createWorkspaceEntry(threadId, user, cacheState);
				const pendingCreation = {
					userId: user.id,
					fingerprint: cacheState.fingerprint,
					promise: creation,
				};
				this.sandboxCreations.set(threadId, pendingCreation);
				try {
					const entry = await creation;
					if (
						entry &&
						cacheGeneration === this.cacheGeneration &&
						this.sandboxCreations.get(threadId) === pendingCreation
					) {
						this.sandboxes.set(threadId, entry);
						this.scheduleSandboxExpiry(threadId, entry);
					}
					return entry;
				} finally {
					if (this.sandboxCreations.get(threadId) === pendingCreation) {
						this.sandboxCreations.delete(threadId);
					}
				}
			},
		);
	}

	/**
	 * A thread has one owner, so its cached sandbox must belong to the caller.
	 * The entry also holds credentials of the user who created it.
	 */
	private assertSandboxOwner(threadId: string, ownerId: string, user: User): void {
		if (ownerId === user.id) return;
		throw new UnexpectedError('The cached sandbox of the thread belongs to a different user', {
			extra: { threadId },
		});
	}

	/** Get or create the shared runtime sandbox + workspace for a thread. */
	async getOrCreateWorkspace(
		threadId: string,
		user: User,
		context: InstanceAiContext,
	): Promise<RuntimeSandboxEntry | undefined> {
		const entry = await this.getOrCreateWorkspaceEntry(threadId, user);
		if (entry) await this.ensureWorkspaceSetup(entry, context);
		return entry;
	}

	private async ensureWorkspaceSetup(
		entry: RuntimeSandboxEntry,
		context: InstanceAiContext,
	): Promise<void> {
		if (entry.setupComplete) {
			// The n8n sandbox service can remove a sandbox while this entry is cached
			// (idle reaping, runner restart), and the provider recreates it empty. The
			// marker inside the sandbox is the only reliable record of setup.
			if (
				entry.sandbox.provider !== 'n8n-sandbox' ||
				(await isSandboxWorkspaceInitialized(entry.workspace))
			) {
				return;
			}
			entry.setupComplete = false;
			entry.verifiedBundles.clear();
		}

		entry.setupPromise ??= setupSandboxWorkspace(entry.workspace, context, {
			verifiedBundles: entry.verifiedBundles,
			noEgress: entry.noEgress,
		})
			.then(() => {
				entry.setupComplete = true;
			})
			.finally(() => {
				entry.setupPromise = undefined;
			});

		await entry.setupPromise;
	}

	private async createWorkspaceEntry(
		threadId: string,
		user: User,
		cacheState: SandboxCacheState,
	): Promise<RuntimeSandboxEntry | undefined> {
		const config = withThreadScopedSandboxIdentity(
			cacheState.config ?? (await this.resolveSandboxConfig(user)),
			threadId,
			this.identityScheme,
		);
		if (!config.enabled) return undefined;

		// After a failed start the sandbox is usually still starting. Later starts in the
		// same run only check on it, so each retry does not wait minutes again.
		const runId = this.options.runState.getActiveRunId(threadId);
		const quickStart =
			config.provider === 'daytona' &&
			runId !== undefined &&
			this.failedStartRuns.get(threadId) === runId;

		const sandbox = await createSandbox(quickStart ? { ...config, quickStart } : config, {
			logger: this.logger,
			errorReporter: this.options.errorReporter,
			useSnapshotFallback: true,
		});
		const workspace = createWorkspace(sandbox);
		if (!sandbox || !workspace) return undefined;
		try {
			await traceSandboxOperation(
				'start',
				{ inputs: { threadId, sandboxId: sandbox.id, provider: sandbox.provider } },
				async () => await workspace.init(),
			);
		} catch (error) {
			if (runId !== undefined) this.failedStartRuns.set(threadId, runId);
			try {
				await traceSandboxOperation(
					'cleanup-failed-start',
					{ inputs: { threadId, sandboxId: sandbox.id } },
					async () => await workspace.destroy(),
				);
			} catch {
				// Best-effort cleanup when the sandbox cannot start
			}
			// A quick check that finds the sandbox still starting is expected, so it is not reported.
			if (quickStart && error instanceof SandboxNotReadyError) {
				throw new OperationalError(
					`The sandbox is not ready yet. It can still be starting, so try again shortly. Reason: ${error.message}`,
					{ cause: error },
				);
			}
			// Only the generic transient wrap is downgraded to a non-reported warning.
			// Classified subclasses (name conflict, sandbox not ready) keep their identity
			// so they stay visible in Sentry as distinct issues.
			if (
				error instanceof SandboxAcquisitionError &&
				error.constructor === SandboxAcquisitionError
			) {
				throw new OperationalError(error.message, { cause: error });
			}
			throw error;
		}
		this.failedStartRuns.delete(threadId);

		const entry: RuntimeSandboxEntry = {
			userId: user.id,
			sandbox,
			workspace,
			configFingerprint: cacheState.fingerprint,
			noEgress: config.egress === 'none',
			verifiedBundles: new Map(),
			setupComplete: false,
			setupPromise: undefined,
			expiresAt: this.nextSandboxExpiry(),
		};
		return entry;
	}

	private async resolveSandboxCacheState(user: User): Promise<SandboxCacheState> {
		if (this.options.aiService.isProxyEnabled()) {
			return {
				fingerprint: sandboxConfigFingerprint({
					mode: 'proxy',
					config: this.getSandboxConfigFromEnv(),
				}),
			};
		}

		const config = await this.resolveSandboxConfig(user);
		return { config, fingerprint: sandboxConfigFingerprint(config) };
	}

	invalidateCachedWorkspaces(): void {
		this.cacheGeneration++;
		this.sandboxCreations.clear();
		for (const [threadId, entry] of this.sandboxes) {
			this.evictSandboxEntry(threadId, entry);
		}
	}

	private evictSandboxEntry(
		threadId: string,
		entry: RuntimeSandboxEntry,
		reason = 'settings_changed',
		detached = false,
	): void {
		if (this.sandboxes.get(threadId) !== entry) return;

		this.sandboxes.delete(threadId);
		if (entry.cleanupTimer) {
			clearTimeout(entry.cleanupTimer);
			entry.cleanupTimer = undefined;
		}
		void withSandboxLifecycleTrace(
			threadId,
			'evict-cache',
			{
				reason,
				sandboxId: entry.sandbox.id,
				provider: entry.sandbox.provider,
				occurredAt: new Date().toISOString(),
				remoteDestroyed: false,
			},
			async () => {},
			{ resolveConfig: this.lifecycleTraceConfig(threadId, entry.userId), detached },
		).catch(() => {
			// Cache eviction does not depend on trace delivery.
		});
	}

	/** Destroy and remove the shared runtime workspace for a thread. */
	async destroySandbox(
		threadId: string,
		reason = 'thread_cleanup',
		userId?: string,
	): Promise<void> {
		const entry = this.sandboxes.get(threadId);
		if (!entry?.sandbox) {
			await this.destroyUncachedSandbox(threadId, reason, userId);
			return;
		}

		this.evictSandboxEntry(threadId, entry, reason);
		try {
			await withSandboxLifecycleTrace(
				threadId,
				'destroy',
				{ reason, sandboxId: entry.sandbox.id, provider: entry.sandbox.provider },
				async () => await entry.workspace.destroy(),
				{ resolveConfig: this.lifecycleTraceConfig(threadId, entry.userId) },
			);
		} catch (error) {
			this.logger.warn('Failed to destroy sandbox', {
				threadId,
				reason,
				error: error instanceof Error ? error.message : String(error),
			});
		}
		// The thread can also have a sandbox from before the egress setting changed.
		await this.destroyUncachedSandbox(threadId, reason, userId, entry.sandbox.id);
	}

	/**
	 * Delete the remote sandboxes of a thread that are not in the cache: all of them
	 * after a restart or an idle eviction, or the one from before the egress setting
	 * changed. The identities are recomputable from the thread id, and a delete for a
	 * sandbox that never existed is a cheap not-found. Daytona needs the user id of the
	 * thread, because the assistant proxy authenticates as that user.
	 */
	private async destroyUncachedSandbox(
		threadId: string,
		reason: string,
		userId?: string,
		skipSandboxId?: string,
	): Promise<void> {
		try {
			if (!this.instanceAiConfig.sandboxEnabled) return;
			const provider = normalizeSandboxProvider(this.instanceAiConfig.sandboxProvider);
			if (provider === 'daytona' && !userId && this.options.aiService.isProxyEnabled()) return;

			await withSandboxLifecycleTrace(
				threadId,
				'destroy',
				{ reason, cached: false },
				async () => {
					const resolved = await this.resolveCleanupSandboxConfig(provider, userId);
					if (!resolved?.enabled) return;
					// The egress setting can have changed since the sandbox was created, and each
					// setting has its own identity, so delete both. A thread without a UUID can
					// only have the sandbox with egress.
					const configs: SandboxConfig[] = [
						{ ...resolved, egress: undefined },
						...(isUuid(threadId) ? [{ ...resolved, egress: 'none' as const }] : []),
					];
					for (const config of configs) {
						const identified = withThreadScopedSandboxIdentity(
							config,
							threadId,
							this.identityScheme,
						);
						if (identified.enabled && identified.id === skipSandboxId) continue;
						// Constructing the adapter makes no remote calls; destroy() issues the delete.
						const sandbox = await createSandbox(identified, {
							logger: this.logger,
							errorReporter: this.options.errorReporter,
						});
						await traceSandboxOperation(
							'destroy-remote',
							{
								inputs: { sandboxId: sandbox?.id, provider: resolved.provider },
							},
							async () => {
								// This process never started the sandbox. On Daytona, destroy() only deletes
								// a sandbox the adapter acquired, and deleteRemote() deletes it by name.
								if (sandbox?.deleteRemote) await sandbox.deleteRemote();
								else await sandbox?.destroy?.();
							},
						);
					}
				},
				{ resolveConfig: this.lifecycleTraceConfig(threadId, userId) },
			);
		} catch (error) {
			this.logger.warn('Failed to destroy sandbox', {
				threadId,
				reason,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async resolveCleanupSandboxConfig(
		provider: ReturnType<typeof normalizeSandboxProvider>,
		userId: string | undefined,
	): Promise<SandboxConfig | undefined> {
		const base = this.getSandboxConfigFromEnv();
		if (!base.enabled) return undefined;
		if (provider === 'daytona' && base.provider === 'daytona') {
			// Only the proxy needs the user: it authenticates as the thread owner.
			if (!this.options.aiService.isProxyEnabled()) {
				return await this.resolveDirectDaytonaConfig(base);
			}
			return userId ? await this.resolveSandboxConfig({ id: userId }) : undefined;
		}
		if (base.provider !== 'n8n-sandbox') return undefined;
		const settings = await this.options.settingsService.resolveN8nSandboxConfig();
		return {
			...base,
			serviceUrl: settings.serviceUrl ?? base.serviceUrl,
			apiKey: settings.apiKey ?? base.apiKey,
		};
	}

	private lifecycleTraceConfig(threadId: string, userId?: string) {
		const resolve = this.options.resolveTracingConfig;
		return resolve ? async () => await resolve(threadId, userId) : undefined;
	}

	private get sandboxTtlMs(): number {
		return this.instanceAiConfig?.builderSandboxTtlMs ?? DEFAULT_SANDBOX_TTL_MS;
	}

	private nextSandboxExpiry(): number {
		return Date.now() + this.sandboxTtlMs;
	}

	private isSandboxEntryExpired(entry: RuntimeSandboxEntry): boolean {
		return this.sandboxTtlMs > 0 && entry.expiresAt <= Date.now();
	}

	private touchSandboxEntry(threadId: string, entry: RuntimeSandboxEntry): void {
		if (this.sandboxTtlMs <= 0) return;
		entry.expiresAt = this.nextSandboxExpiry();
		this.scheduleSandboxExpiry(threadId, entry);
	}

	private isSandboxInUse(threadId: string): boolean {
		return Boolean(
			this.options.runState.getActiveRunId(threadId) ||
				this.options.runState.hasSuspendedRun(threadId) ||
				this.options.backgroundTasks.getRunningTasks(threadId).length > 0,
		);
	}

	private scheduleSandboxExpiry(threadId: string, entry: RuntimeSandboxEntry): void {
		if (this.sandboxTtlMs <= 0) return;
		if (entry.cleanupTimer) clearTimeout(entry.cleanupTimer);

		// The provider reclaims the remote sandbox (Daytona auto-stop, sandbox-service
		// idle reaping), and the deterministic identity lets a later request reattach
		// while it is still alive. This timer only drops our in-process cache entry
		// so the map cannot grow indefinitely.
		const delay = Math.max(0, entry.expiresAt - Date.now());
		entry.cleanupTimer = setTimeout(() => {
			const current = this.sandboxes.get(threadId);
			if (current !== entry) return;
			if (this.isSandboxInUse(threadId)) {
				this.touchSandboxEntry(threadId, entry);
				return;
			}
			this.evictSandboxEntry(threadId, entry, 'idle', true);
		}, delay);
		entry.cleanupTimer.unref();
	}

	stopSandboxExpiryTimers(): void {
		for (const entry of this.sandboxes.values()) {
			if (!entry.cleanupTimer) continue;
			clearTimeout(entry.cleanupTimer);
			entry.cleanupTimer = undefined;
		}
	}
}
