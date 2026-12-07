import {
	INSTANCE_AI_CLOUD_BROWSER_FLAG,
	type InstanceAiCloudBrowserLiveViewResponse,
	type InstanceAiCloudBrowserLoginToSaveResponse,
	type InstanceAiSavedLogin,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { EventService, PostHogClient } from '@n8n/backend-services';
import { UserRepository } from '@n8n/db';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import { InstanceSettings } from 'n8n-core';
import { tmpdir } from 'node:os';

import { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import {
	AiGatewayBrowserUseService,
	type AiGatewaySavedBrowserContext,
} from '@/services/ai-gateway-browser-use.service';

import {
	createBrowserCredential,
	createInMemorySecretsBuffer,
	type BrowserDomainGate,
} from './browser.helpers';
import {
	CloudBrowserLocalMcpServer,
	type CloudBrowserReturnControlResult,
} from './cloud-browser-local-mcp-server';
import type {
	CloudBrowserLoginProfile,
	CloudBrowserSessionProvider,
} from './cloud-browser-session-provider';
import type { SavedLoginPolicy } from './cloud-browser-saved-login-policy';

const TASK_NOT_RUNNING_MESSAGE = 'This browser task is not running.';

/** The country sites see a browser in for each Browserbase region, without a proxy. */
const BROWSERBASE_REGION_COUNTRIES = new Map([
	['us-west-2', 'US'],
	['us-east-1', 'US'],
	['eu-central-1', 'DE'],
	['ap-southeast-1', 'SG'],
]);

const MAX_PAGE_EVENT_ENTRIES = 1000;

/** Creates the cloud browser for a background task. Each task gets its own server. */
@Service()
export class InstanceAiCloudBrowserService {
	private readonly logger: Logger;

	private readonly serversByTaskId = new Map<
		string,
		{ userId: string; threadId: string; server: CloudBrowserLocalMcpServer }
	>();

	constructor(
		logger: Logger,
		private readonly aiGatewayBrowserUseService: AiGatewayBrowserUseService,
		private readonly userRepository: UserRepository,
		private readonly credentialsService: CredentialsService,
		private readonly postHogClient: PostHogClient,
		private readonly instanceSettings: InstanceSettings,
		private readonly eventService: EventService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
	) {
		this.logger = logger.scoped('instance-ai');
	}

	/**
	 * Whether the cloud browser is available to this instance. The admin setting decides whether
	 * it is used. Checks the following:
	 * - the instance runs a single main
	 * - AI gateway browser use is enabled
	 * - the PostHog rollout flag is on for the instance
	 */
	async isAvailable(): Promise<boolean> {
		if (this.instanceSettings.isMultiMain) return false;
		if (!this.aiGatewayBrowserUseService.isGatewayBrowserUseEnabled()) return false;

		const featureFlag = await this.postHogClient.getFeatureFlagForInstance(
			INSTANCE_AI_CLOUD_BROWSER_FLAG,
		);
		return featureFlag === true;
	}

	/**
	 * Returns the task's server, and creates it on first use. `domainGate` holds the sites the user
	 * approved and the admin's permissions. Each call replaces the gate of the task's server, so
	 * the newest permissions apply. `getSavedLoginPolicy` returns the admin's current rules for
	 * saved logins.
	 */
	async createServer(
		userId: string,
		threadId: string,
		taskId: string,
		domainGate: BrowserDomainGate,
		getSavedLoginPolicy: () => SavedLoginPolicy,
	): Promise<CloudBrowserLocalMcpServer> {
		const isAvailable = await this.isAvailable();
		if (!isAvailable) throw new UserError('The cloud browser is not available on this instance');

		const { createBrowserTools } = await import('@n8n/mcp-browser');

		const existing = this.serversByTaskId.get(taskId);
		if (existing) {
			if (existing.userId !== userId) {
				throw new UnexpectedError('Cloud browser task belongs to another user', {
					extra: { taskId },
				});
			}
			existing.server.setDomainGate(domainGate);
			return existing.server;
		}

		const server = new CloudBrowserLocalMcpServer({
			scope: { userId, threadId, taskId },
			sessionProvider: this.getSessionProvider(),
			getSavedLoginPolicy,
			createToolkit: (connectUrl) =>
				createBrowserTools(
					{ mode: 'remote' },
					{
						cdpEndpoint: connectUrl,
						maxPageEventEntries: MAX_PAGE_EVENT_ENTRIES,
						releaseConsoleHandles: true,
						trackVisitedOrigins: true,
					},
				),
			toolContext: {
				// No tool the cloud browser shows reads `dir`. Before you show a tool that reads
				// or writes files, give each user a folder of their own, as the extension browser does.
				dir: tmpdir(),
				// One buffer per task, so a task never sees secrets captured by another.
				secretsBuffer: createInMemorySecretsBuffer(),
				createCredential: async (payload) =>
					await createBrowserCredential(
						{
							userRepository: this.userRepository,
							credentialsService: this.credentialsService,
							credentialsOverwrites: this.credentialsOverwrites,
							eventService: this.eventService,
							logger: this.logger,
						},
						userId,
						payload,
					),
			},
			domainGate,
			logger: this.logger,
		});
		this.serversByTaskId.set(taskId, { userId, threadId, server });
		return server;
	}

	findServer(taskId: string): CloudBrowserLocalMcpServer | undefined {
		return this.serversByTaskId.get(taskId)?.server;
	}

	/**
	 * The live view of the task's browser, for its owner only. A task that another user or thread
	 * owns reads as not found, so the response does not tell whether it exists.
	 */
	async getLiveView(
		userId: string,
		threadId: string,
		taskId: string,
	): Promise<InstanceAiCloudBrowserLiveViewResponse> {
		const entry = this.serversByTaskId.get(taskId);
		if (entry?.userId !== userId || entry.threadId !== threadId) return { status: 'not-found' };
		return await entry.server.getLiveView();
	}

	/**
	 * Gives the user control of the task's browser, for its owner only. Returns why they cannot
	 * take over.
	 */
	giveControlToUser(userId: string, threadId: string, taskId: string): string | undefined {
		const entry = this.serversByTaskId.get(taskId);
		if (entry?.userId !== userId || entry.threadId !== threadId) return TASK_NOT_RUNNING_MESSAGE;
		return entry.server.giveControlToUser();
	}

	/**
	 * The login the user can save in the task's browser, for its owner only. No domain when they
	 * cannot save one.
	 */
	async getLoginToSave(
		userId: string,
		threadId: string,
		taskId: string,
	): Promise<InstanceAiCloudBrowserLoginToSaveResponse> {
		const entry = this.serversByTaskId.get(taskId);
		if (entry?.userId !== userId || entry.threadId !== threadId) return {};
		const loginToSave = await entry.server.getLoginToSave();
		if (!loginToSave) return {};
		const { domain, replacesSavedLoginFrom } = loginToSave;
		return { domain, replacesSavedLoginFrom: replacesSavedLoginFrom?.toISOString() };
	}

	/**
	 * Gives control of the task's browser back to its agent, for its owner only. With
	 * `shouldSaveLogin`, first saves the login the user made.
	 */
	async returnControlToAgent(
		userId: string,
		threadId: string,
		taskId: string,
		{ note, shouldSaveLogin }: { note?: string; shouldSaveLogin?: boolean } = {},
	): Promise<CloudBrowserReturnControlResult> {
		const entry = this.serversByTaskId.get(taskId);
		if (entry?.userId !== userId || entry.threadId !== threadId) {
			return { returned: false, error: TASK_NOT_RUNNING_MESSAGE };
		}
		return await entry.server.returnControlToAgent(note, shouldSaveLogin);
	}

	/** Ends the task's browser and forgets its server. Called when the task ends. */
	async release(taskId: string): Promise<void> {
		const entry = this.serversByTaskId.get(taskId);
		if (!entry) return;
		this.serversByTaskId.delete(taskId);
		await entry.server.release();
	}

	/** Ends every task's browser, so no session outlives the instance. */
	@OnShutdown()
	async shutdown(): Promise<void> {
		const entries = [...this.serversByTaskId.values()];
		this.serversByTaskId.clear();
		await Promise.allSettled(entries.map(async ({ server }) => await server.release()));
	}

	/** The user's saved logins, most recently used first. */
	async listSavedLogins(userId: string): Promise<InstanceAiSavedLogin[]> {
		await this.assertAvailable();
		const loginProfiles = await this.getSessionProvider().listSavedLoginProfiles({ userId });
		return loginProfiles.flatMap(({ id, domain, savedAt, lastUsedAt }) =>
			savedAt && lastUsedAt
				? [{ id, domain, savedAt: savedAt.toISOString(), lastUsedAt: lastUsedAt.toISOString() }]
				: [],
		);
	}

	/** Deletes one of the user's saved logins. The provider refuses a login of another user. */
	async deleteSavedLogin(userId: string, savedLoginId: string): Promise<void> {
		await this.assertAvailable();
		await this.getSessionProvider().deleteLoginProfile({ userId }, savedLoginId);
	}

	private async assertAvailable(): Promise<void> {
		if (!(await this.isAvailable())) {
			throw new UserError('The cloud browser is not available on this instance');
		}
	}

	private getSessionProvider(): CloudBrowserSessionProvider {
		if (this.aiGatewayBrowserUseService.isGatewayBrowserUseEnabled()) {
			return this.buildGatewaySessionProvider();
		}
		throw new UnexpectedError('Cloud browser use is not enabled');
	}

	private buildGatewaySessionProvider(): CloudBrowserSessionProvider {
		return {
			createSession: async ({ userId, threadId, taskId }, options) => {
				const { id, connectUrl, region } = await this.aiGatewayBrowserUseService.createSession({
					userId,
					attribution: { instanceAiThreadId: threadId, instanceAiTaskId: taskId },
					proxyCountry: options?.proxyCountry,
					proxyCity: options?.proxyCity,
					region: options?.regionId,
					contextId: options?.loginProfileId,
				});
				const regionCountry = BROWSERBASE_REGION_COUNTRIES.get(region);
				return { id, connectUrl, regionId: region, ...(regionCountry ? { regionCountry } : {}) };
			},
			releaseSession: async ({ userId, threadId, taskId }, sessionId) =>
				await this.aiGatewayBrowserUseService.releaseSession({
					userId,
					attribution: { instanceAiThreadId: threadId, instanceAiTaskId: taskId },
					sessionId,
				}),
			getSessionLiveViewUrl: async ({ userId, threadId, taskId }, sessionId, targetId) => {
				const { debuggerFullscreenUrl, pages } = await this.aiGatewayBrowserUseService.getLiveView({
					userId,
					attribution: { instanceAiThreadId: threadId, instanceAiTaskId: taskId },
					sessionId,
				});
				if (!targetId) return debuggerFullscreenUrl;
				const page = pages.find(({ id }) => id === targetId);
				if (!page) {
					this.logger.warn(
						'Cloud browser window not found in its live view, showing the first tab',
						{
							taskId,
							tabCount: pages.length,
						},
					);
				}
				return page?.debuggerFullscreenUrl ?? debuggerFullscreenUrl;
			},
			createLoginProfile: async ({ userId, threadId, taskId }) => {
				const { id } = await this.aiGatewayBrowserUseService.createContext({
					userId,
					attribution: { instanceAiThreadId: threadId, instanceAiTaskId: taskId },
				});
				return id;
			},
			saveLoginProfile: async ({ userId, threadId, taskId }, { id, domain, location }) => {
				const context = await this.aiGatewayBrowserUseService.saveContext({
					userId,
					attribution: { instanceAiThreadId: threadId, instanceAiTaskId: taskId },
					contextId: id,
					domain,
					region: location.regionId,
					proxyCountry: location.proxyCountry,
					proxyCity: location.proxyCity,
				});
				return toLoginProfile(context);
			},
			deleteLoginProfile: async ({ userId }, id) =>
				await this.aiGatewayBrowserUseService.deleteContext({ userId, contextId: id }),
			listSavedLoginProfiles: async ({ userId }, domain) =>
				(await this.aiGatewayBrowserUseService.listSavedContexts({ userId, domain })).map(
					toLoginProfile,
				),
		};
	}
}

/** A saved Browserbase context, as the login profile the browser tools use. */
function toLoginProfile({
	id,
	domain,
	region,
	proxyCountry,
	proxyCity,
	savedAt,
	lastUsedAt,
}: AiGatewaySavedBrowserContext): CloudBrowserLoginProfile {
	return {
		id,
		domain,
		savedAt,
		lastUsedAt,
		savedLocation: {
			regionId: region,
			...(proxyCountry && { proxyCountry }),
			...(proxyCity && { proxyCity }),
		},
	};
}
