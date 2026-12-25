import type {
	InstanceAiConnectionUpdate,
	InstanceAiVerificationFailure,
	InstanceAiVerificationResponse,
	InstanceAiVerifyModelRequest,
	InstanceAiVerifySandboxRequest,
	InstanceAiVerifySearchRequest,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { TelemetryProxy } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import type { ModelConfig, SandboxConfig } from '@n8n/instance-ai';
import { hasGlobalScope } from '@n8n/permissions';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { sanitizeErrorDetail } from '@n8n/utils/redaction/sanitize-error-detail';
import { z } from 'zod';

import { createAiProxyFetch, createWebSearchFetch } from '@/utils/ai-proxy-fetch';

import { InstanceAiModelService } from './instance-ai-model.service';
import { InstanceAiSettingsService } from './instance-ai-settings.service';

const VERIFICATION_TIMEOUT_MS = 30_000;

const MAX_ERROR_MESSAGE_LENGTH = 512;

/**
 * Providers can echo credentials back in error messages. Scrub known secret
 * shapes (API keys, bearer tokens, key=value pairs), drop URL query strings
 * (e.g. ?key=...), and cap the length.
 */
function sanitizeVerificationError(error: unknown): string {
	return sanitizeErrorDetail(ensureError(error).message, MAX_ERROR_MESSAGE_LENGTH);
}

/**
 * A draft is a connection, or the service URL of one, before it is saved. Its check needs the
 * permission that the save needs.
 */
function assertCanCheckDraft(
	user: User,
	draft: InstanceAiConnectionUpdate | string | undefined,
): void {
	if (draft !== undefined && !hasGlobalScope(user, 'credential:manageInstance')) {
		throw new ForbiddenError('You do not have permission to manage provider connections');
	}
}

function modelProviderOf(config: ModelConfig): string | null {
	if (typeof config === 'string') return config.split('/', 1)[0] || null;
	if (typeof config !== 'object') return null;
	if ('id' in config && typeof config.id === 'string') {
		return config.id.split('/', 1)[0] || null;
	}
	// Pre-built AI SDK LanguageModel instances carry `provider` like 'anthropic.messages'.
	if ('provider' in config && typeof config.provider === 'string') {
		return config.provider.split('.', 1)[0] || null;
	}
	return null;
}

function numericStatus(error: unknown): number | undefined {
	if (typeof error !== 'object' || error === null) return undefined;
	for (const key of ['status', 'statusCode', 'code']) {
		const value = Reflect.get(error, key);
		if (typeof value === 'number') return value;
		if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value);
	}
	return undefined;
}

function classifyFailure(error: unknown): InstanceAiVerificationFailure {
	const status = numericStatus(error);
	if (status === 401) return 'unauthorized';
	if (status === 403) {
		const message = ensureError(error).message.toLowerCase();
		return message.includes('quota') || message.includes('limit') ? 'quota_exceeded' : 'forbidden';
	}
	if (status === 429) return 'rate_limited';

	const errorObject = ensureError(error);
	if (errorObject.name === 'AbortError' || errorObject.name === 'TimeoutError') return 'timeout';
	const message = errorObject.message.toLowerCase();
	if (/\b401\b/.test(message)) return 'unauthorized';
	if (/\b403\b/.test(message)) {
		return message.includes('quota') || message.includes('limit') ? 'quota_exceeded' : 'forbidden';
	}
	if (/\b429\b/.test(message)) return 'rate_limited';
	if (message.includes('timeout') || message.includes('timed out')) return 'timeout';
	if (
		message.includes('econnrefused') ||
		message.includes('enotfound') ||
		message.includes('fetch failed') ||
		message.includes('network')
	)
		return 'unreachable';
	if (message.includes('json') || message.includes('response')) return 'invalid_response';
	return 'provider_error';
}

function connectionString(
	connection: InstanceAiConnectionUpdate | undefined,
	field: string,
): string | undefined {
	const value = connection?.data[field];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

@Service()
export class InstanceAiVerificationService {
	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly settingsService: InstanceAiSettingsService,
		private readonly modelService: InstanceAiModelService,
		private readonly outboundHttp: OutboundHttp,
		private readonly telemetry: TelemetryProxy,
	) {}

	async verifyModel(
		user: User,
		request: InstanceAiVerifyModelRequest,
	): Promise<InstanceAiVerificationResponse> {
		assertCanCheckDraft(user, request.connection);
		let provider: string | null = null;
		try {
			const connection = request.connection
				? await this.settingsService.resolveModelConnectionForVerification(request.connection, user)
				: undefined;
			const modelConfig = connection
				? this.settingsService.buildModelConfigForConnection(
						connection,
						request.modelName ?? '',
						request.modelApiFormat,
					)
				: request.credentialId
					? await this.settingsService.buildModelConfigForCredential(
							user,
							request.credentialId,
							request.modelName ?? '',
							request.modelApiFormat,
						)
					: request.modelName
						? await this.settingsService.resolveModelConfigForVerification(user, request.modelName)
						: await this.modelService.resolveAgentModelConfig(user);
			// Under the AI service proxy the resolved model is a pre-built LanguageModel
			// whose `provider` reflects the proxy transport, not the configured model —
			// attribute from the configured model id instead.
			provider =
				!connection && !request.modelName && this.settingsService.isProxyEnabled()
					? this.settingsService.getConfiguredModelId().split('/', 1)[0] || null
					: modelProviderOf(modelConfig);
			const { createModel } = await import('@n8n/agents');
			const { generateText } = await import('ai');
			const startedAt = performance.now();
			await generateText({
				model: createModel(modelConfig, createAiProxyFetch(this.outboundHttp)),
				// No output limit: on /chat/completions it becomes `max_tokens`, which GPT-5 models refuse.
				prompt: 'Reply with OK.',
				abortSignal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS),
			});
			return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
		} catch (error) {
			const failure = classifyFailure(error);
			this.logVerificationFailure('model', failure, error, provider);
			return { ok: false, failure, error: sanitizeVerificationError(error) };
		}
	}

	async verifySandbox(
		user: User,
		request: InstanceAiVerifySandboxRequest,
	): Promise<InstanceAiVerificationResponse> {
		assertCanCheckDraft(user, request.connection ?? request.serviceUrl);
		const provider = request.provider ?? this.globalConfig.instanceAi.sandboxProvider;
		let abortSignal: AbortSignal | undefined;
		let raceWithAbort: typeof import('@n8n/agents').raceWithAbort | undefined;
		let workspace:
			| Awaited<ReturnType<typeof import('@n8n/instance-ai')['createWorkspace']>>
			| undefined;
		try {
			const config = await this.resolveSandboxConfig(user, request);
			abortSignal = AbortSignal.timeout(config.timeout ?? VERIFICATION_TIMEOUT_MS);
			const [instanceAi, agents] = await Promise.all([
				import('@n8n/instance-ai'),
				import('@n8n/agents'),
			]);
			const { createSandbox, createWorkspace } = instanceAi;
			raceWithAbort = agents.raceWithAbort;
			const startedAt = performance.now();
			const sandbox = await raceWithAbort(async () => await createSandbox(config), abortSignal);
			if (!sandbox) throw new Error('Sandbox did not start');
			const activeWorkspace = createWorkspace(sandbox);
			if (!activeWorkspace) throw new Error('Sandbox workspace did not start');
			workspace = activeWorkspace;
			await raceWithAbort(async () => await activeWorkspace.init(), abortSignal);
			const startupMs = Math.round(performance.now() - startedAt);
			const result = await raceWithAbort(
				async () =>
					await activeWorkspace.sandbox?.executeCommand?.('printf', ['ok'], { abortSignal }),
				abortSignal,
			);
			if (!result || result.exitCode !== 0) throw new Error('Sandbox command failed');
			return { ok: true, startupMs };
		} catch (error) {
			const classifiedFailure = classifyFailure(error);
			const failure =
				provider === 'daytona' && classifiedFailure === 'forbidden'
					? 'quota_exceeded'
					: classifiedFailure;
			this.logVerificationFailure('sandbox', failure, error, provider, { provider });
			return {
				ok: false,
				failure,
				error: sanitizeVerificationError(error),
			};
		} finally {
			if (workspace) {
				const cleanup = workspace.destroy().catch((error: unknown) => {
					this.logger.warn('Instance AI sandbox verification cleanup failed', {
						error: ensureError(error).message,
						provider,
					});
				});
				if (!abortSignal || abortSignal.aborted || !raceWithAbort) {
					void cleanup;
				} else {
					await raceWithAbort(cleanup, abortSignal).catch(() => {});
				}
			}
		}
	}

	async verifySearch(
		user: User,
		request: InstanceAiVerifySearchRequest,
	): Promise<InstanceAiVerificationResponse> {
		assertCanCheckDraft(user, request.connection);
		let provider: string | null = null;
		try {
			const environmentProvider = this.settingsService.environmentSearchProvider;
			if (environmentProvider === 'disabled') throw new Error('Web search is disabled');
			if (
				environmentProvider &&
				(request.connection || (request.native && environmentProvider !== 'native'))
			) {
				throw new Error('The environment sets the web search provider');
			}
			if (
				environmentProvider === 'native' &&
				!(await this.settingsService.isNativeSearchEnabled())
			) {
				throw new Error('Native web search is not enabled');
			}
			if (request.native || environmentProvider === 'native') {
				if (request.connection) throw new Error('Select only one web search option');
				const model = await this.settingsService.resolveNativeSearchModel();
				if (!model) throw new Error('The selected model does not support native web search');
				provider = modelProviderOf(model);
				const { createModel, providerTools } = await import('@n8n/agents');
				const { generateText } = await import('ai');
				const search =
					provider === 'anthropic'
						? providerTools.anthropicWebSearch({ maxUses: 1 })
						: providerTools.openaiWebSearch({ searchContextSize: 'low' });
				const result = await generateText({
					model: createModel(model, createAiProxyFetch(this.outboundHttp)),
					tools: {
						web_search: {
							type: 'provider',
							id: search.name,
							args: search.args,
							inputSchema: z.unknown(),
							isProviderExecuted: true,
						},
					},
					toolChoice: { type: 'tool', toolName: 'web_search' },
					prompt: 'Search the web once for n8n workflow automation and cite one result.',
					maxRetries: 0,
					abortSignal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS),
				});
				if (
					!result.toolResults.some(
						(tool) => tool.toolName === 'web_search' && tool.providerExecuted,
					)
				) {
					throw new Error('The provider did not complete a web search');
				}
				return { ok: true, resultCount: result.sources.length };
			}
			const connection = request.connection
				? await this.settingsService.resolveSearchConnectionForVerification(
						request.connection,
						user,
					)
				: undefined;
			const saved = connection ? undefined : await this.settingsService.resolveSearchConfig();
			const braveApiKey = connectionString(connection, 'apiKey') ?? saved?.braveApiKey;
			const searxngUrl = connectionString(connection, 'apiUrl') ?? saved?.searxngUrl;
			provider = braveApiKey ? 'brave' : searxngUrl ? 'searxng' : null;
			const { braveSearch, searxngSearch } = await import('@n8n/ai-utilities');
			const options = {
				maxResults: 10,
				abortSignal: AbortSignal.timeout(VERIFICATION_TIMEOUT_MS),
			};
			const searchFetch = createWebSearchFetch(this.outboundHttp);
			const result = braveApiKey
				? await braveSearch(braveApiKey, 'n8n workflow automation', options, searchFetch)
				: searxngUrl
					? await searxngSearch(searxngUrl, 'n8n workflow automation', options, searchFetch)
					: undefined;
			if (!result) throw new Error('Search provider is not configured');
			return { ok: true, resultCount: result.results.length };
		} catch (error) {
			const failure = classifyFailure(error);
			this.logVerificationFailure('search', failure, error, provider);
			return { ok: false, failure, error: sanitizeVerificationError(error) };
		}
	}

	private logVerificationFailure(
		kind: 'model' | 'sandbox' | 'search',
		failure: InstanceAiVerificationFailure,
		error: unknown,
		provider: string | null,
		context: Record<string, unknown> = {},
	): void {
		this.logger.warn(`Instance AI ${kind} verification failed`, {
			...context,
			error: ensureError(error).message,
			failure,
		});
		this.telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.AI_ASSISTANT_CONNECTION_FAILED, {
			component: kind === 'search' ? 'web_search' : kind,
			provider,
			failure,
			error_message: sanitizeVerificationError(error),
		});
	}

	private async resolveSandboxConfig(
		user: User,
		request: InstanceAiVerifySandboxRequest,
	): Promise<SandboxConfig> {
		const instanceAi = this.globalConfig.instanceAi;
		const provider = request.provider ?? instanceAi.sandboxProvider;
		const connection = request.connection
			? await this.settingsService.resolveSandboxConnectionForVerification(request.connection, user)
			: undefined;
		if (provider === 'daytona') {
			const saved = connection ? undefined : await this.settingsService.resolveDaytonaConfig();
			return {
				enabled: true,
				provider: 'daytona',
				daytonaApiUrl:
					connectionString(connection, 'apiUrl') ?? saved?.apiUrl ?? instanceAi.daytonaApiUrl,
				daytonaApiKey: connection
					? connectionString(connection, 'apiKey')
					: (saved?.apiKey ?? instanceAi.daytonaApiKey),
				image: instanceAi.sandboxImage,
				timeout: instanceAi.sandboxTimeout,
				ephemeral: true,
			};
		}

		const saved = connection ? undefined : await this.settingsService.resolveN8nSandboxConfig();
		return {
			enabled: true,
			provider: 'n8n-sandbox',
			serviceUrl: request.serviceUrl ?? saved?.serviceUrl ?? instanceAi.n8nSandboxServiceUrl,
			apiKey:
				connection || request.serviceUrl
					? connectionString(connection, 'value')
					: (saved?.apiKey ?? instanceAi.n8nSandboxServiceApiKey),
			timeout: instanceAi.sandboxTimeout,
			ephemeral: true,
		};
	}
}
