/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
	EventService,
	UrlService,
	RoleCacheService,
	JwtService,
	Publisher,
	PushProxy,
	Subscriber,
} from '@n8n/backend-services';
import { HTML_NONCE_PLACEHOLDER, LICENSE_FEATURES, Time } from '@n8n/constants';
import {
	AuthRolesService,
	DeploymentKeyRepository,
	ExecutionRepository,
	SettingsRepository,
} from '@n8n/db';
import { Command } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { McpServer } from '@n8n/n8n-nodes-langchain/mcp/core';
import { sleep } from '@n8n/utils/sleep';
import glob from 'fast-glob';
import { existsSync } from 'fs';
import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import { BinaryDataConfig } from 'n8n-core';
import { jsonParse } from 'n8n-workflow';
import path from 'path';
import { z } from 'zod/v3';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import config from '@/config';
import { EDITOR_UI_DIST_DIR, N8N_RELEASE_DATE, N8N_VERSION } from '@/constants';
import { CrashLoopRecovery } from '@/crash-loop/crash-loop-recovery';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { DeprecationService } from '@/deprecation/deprecation.service';
import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { Push } from '@/push';
import { MultiMainSetup } from '@/scaling/multi-main-setup.ee';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { DurableScheduler } from '@/scheduling/durable-scheduler';
import { PollJobProvider } from '@/scheduling/poll-trigger-node/poll-job-provider';
import { mainSystemTasks } from '@/scheduling/system-tasks/main-system-tasks';
import { Server } from '@/server';
import { CanvasOnlyLocalesService } from '@/services/locales/canvas-only-locales.service';

import { WaitTracker } from '@/wait-tracker';

import { BaseCommand } from './base-command';

// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const open = require('open');

const SIX_WEEKS_IN_MS = 6 * 7 * Time.days.toMilliseconds;

const flagsSchema = z.object({
	open: z.boolean().alias('o').describe('opens the UI automatically in browser').optional(),
});

@Command({
	name: 'start',
	description: 'Starts n8n. Makes Web-UI available and starts active workflows',
	examples: ['', '-o'],
	flagsSchema,
})
export class Start extends BaseCommand<z.infer<typeof flagsSchema>> {
	protected activeWorkflowManager: ActiveWorkflowManager;

	protected server = Container.get(Server);

	override needsCommunityPackages = true;

	override needsExpressionEngine = true;

	override needsCodeExecution = true;

	override seedsInstanceIdentity = true;

	override readonly isMainServer = true;

	private getEditorUrl = () => Container.get(UrlService).getInstanceBaseUrl();

	/**
	 * Opens the UI in browser
	 */
	private openBrowser() {
		const editorUrl = this.getEditorUrl();

		open(editorUrl, { wait: true }).catch(() => {
			this.logger.info(
				`\nWas not able to open URL in browser. Please open manually by visiting:\n${editorUrl}\n`,
			);
		});
	}

	/**
	 * Stop n8n in a graceful way.
	 * Make for example sure that all the webhooks from third party services
	 * get removed.
	 */
	async stopProcess() {
		this.logger.info('\nStopping n8n...');

		try {
			// Stop with trying to activate workflows that could not be activated
			this.activeWorkflowManager.removeAllQueuedWorkflowActivations();

			Container.get(WaitTracker).stopTracking();

			await this.externalHooks?.run('n8n.stop');

			await this.activeWorkflowManager.removeAllNonWebhookTriggerWorkflows();

			if (this.instanceSettings.isMultiMain) {
				await Container.get(MultiMainSetup).shutdown();
			}

			if (this.globalConfig.executions.mode === 'queue') {
				Container.get(Publisher).shutdown();
				Container.get(Subscriber).shutdown();
			}

			Container.get(EventService).emit('instance-stopped');

			await Container.get(ActiveExecutions).shutdown();

			// Finally shut down Event Bus
			await Container.get(MessageEventBus).close();
		} catch (error) {
			await this.exitWithCrash('There was an error shutting down n8n.', error);
		}

		await this.exitSuccessFully();
	}

	/**
	 * Generates meta tags with base64-encoded configuration values
	 * for REST endpoint path and Sentry config.
	 */
	generateConfigTags() {
		const { frontendDsn, environment, deploymentName } = this.globalConfig.sentry;
		const releaseExpiresAt = N8N_RELEASE_DATE.getTime() + SIX_WEEKS_IN_MS;
		const isReleaseExpired = releaseExpiresAt <= Date.now();
		const frontendSentryConfig = JSON.stringify({
			...(isReleaseExpired ? {} : { dsn: frontendDsn, releaseExpiresAt }),
			environment: environment || 'development',
			serverName: deploymentName || undefined,
			release: `n8n@${N8N_VERSION}`,
		});
		const b64Encode = (value: string) => Buffer.from(value).toString('base64');

		// Base64 encode the configuration values
		const restEndpointEncoded = b64Encode(this.globalConfig.endpoints.rest);
		const sentryConfigEncoded = b64Encode(frontendSentryConfig);

		const configMetaTags = [
			`<meta name="n8n:config:rest-endpoint" content="${restEndpointEncoded}">`,
			`<meta name="n8n:config:sentry" content="${sentryConfigEncoded}">`,
		].join('');

		return configMetaTags;
	}

	private async generateStaticAssets() {
		const n8nPath = this.globalConfig.path;
		const hooksUrls = this.globalConfig.externalFrontendHooksUrls;

		let scriptsString = '';
		if (hooksUrls) {
			// The placeholder takes the request's nonce, so `script-src` allows these scripts.
			scriptsString = hooksUrls.split(';').reduce((acc, curr) => {
				return `${acc}<script nonce="${HTML_NONCE_PLACEHOLDER}" src="${curr}"></script>`;
			}, '');
		}

		const closingTitleTag = '</title>';
		const { staticCacheDir } = this.instanceSettings;
		const replacements: [string, string][] = [
			['%CONFIG_TAGS%', this.generateConfigTags()],
			['/{{BASE_PATH}}/', n8nPath],
			['/%7B%7BBASE_PATH%7D%7D/', n8nPath],
			['/%257B%257BBASE_PATH%257D%257D/', n8nPath],
		];
		const replacePlaceholders = (content: string, pairs: [string, string][]): string =>
			pairs.reduce(
				(result, [placeholder, value]) => result.replaceAll(placeholder, () => value),
				content,
			);
		const writeCachedFile = async (fileName: string, content: string): Promise<void> => {
			const destFile = path.join(staticCacheDir, fileName);
			await mkdir(path.dirname(destFile), { recursive: true });
			await writeFile(destFile, content, 'utf-8');
		};

		const indexPath = path.join(EDITOR_UI_DIST_DIR, 'index.html');
		if (existsSync(indexPath)) {
			const source = await readFile(indexPath, 'utf-8');
			const content = replacePlaceholders(source, [
				...replacements,
				['{{REST_ENDPOINT}}', this.globalConfig.endpoints.rest],
				[closingTitleTag, closingTitleTag + scriptsString],
			]);
			await writeCachedFile('index.html', content);
		}

		const files = await glob('**/*.{css,js}', { cwd: EDITOR_UI_DIST_DIR });
		for (const fileName of files) {
			const source = await readFile(path.join(EDITOR_UI_DIST_DIR, fileName), 'utf-8');
			const content = replacePlaceholders(source, replacements);
			if (content === source) {
				await rm(path.join(staticCacheDir, fileName), { force: true });
			} else {
				await writeCachedFile(fileName, content);
			}
		}
	}

	async init() {
		await this.initCrashJournal();

		this.logger.info('Initializing n8n process');
		if (this.globalConfig.executions.mode === 'queue') {
			const scopedLogger = this.logger.scoped('scaling');
			scopedLogger.debug('Starting main instance in scaling mode');
			scopedLogger.debug(`Host ID: ${this.instanceSettings.hostId}`);

			this.needsCodeExecution = false;
		}

		await super.init();

		Container.get(DeprecationService).warn();

		// Resolved lazily at activation time, so this only needs to run before the
		// first workflow activation.
		Container.get(PollJobProvider).init();

		this.activeWorkflowManager = Container.get(ActiveWorkflowManager);

		const isMultiMainEnabled =
			this.globalConfig.executions.mode === 'queue' && this.globalConfig.multiMainSetup.enabled;

		this.instanceSettings.setMultiMainEnabled(isMultiMainEnabled);

		/**
		 * We temporarily license multi-main to allow it to set instance role,
		 * which is needed by license init. Once the license is initialized,
		 * the actual value will be used for the license check.
		 */
		if (isMultiMainEnabled) this.instanceSettings.setMultiMainLicensed(true);

		if (this.globalConfig.executions.mode === 'regular') {
			this.instanceSettings.markAsLeader();
		} else {
			await this.initOrchestration();
		}

		await Container.get(JwtService).initialize(Container.get(DeploymentKeyRepository));
		await Container.get(BinaryDataConfig).initialize(Container.get(DeploymentKeyRepository));

		await this.initLicense();

		if (isMultiMainEnabled) {
			await this.ensureMultiMainLicensed();
		}

		await this.initCommunityPackages();

		// Rewire: pick up @OnPubSubEvent handlers initCommunityPackages() just registered.
		// The Subscriber is already live, so without this the window where incoming
		// community-package-* commands have no listener stays open until server.ts's
		// later PubSubRegistry.init() instead of closing here.
		Container.get(PubSubRegistry).init();

		// Initialize the auth roles service to make sure that roles are correctly setup for the instance.
		// Only run on main instance - workers should not modify auth roles/scopes as they may have
		// different code versions, and scope sync would incorrectly delete scopes they don't know about.
		// All main instances sync on startup; a Postgres advisory lock inside a transaction
		// serializes concurrent callers to prevent duplicate-key crashes.
		if (this.instanceSettings.instanceType === 'main') {
			await Container.get(AuthRolesService).init();
			this.logger.debug('Auth roles service init complete');

			// The role sync above and data migrations write role scopes straight to the
			// database, outside RoleService. In queue mode the role cache lives in Redis
			// and survives a restart, so rebuild it once the sync has committed and
			// before this main serves requests.
			await Container.get(RoleCacheService).refreshCache();
			this.logger.debug('Role cache refreshed');

			await this.initInstanceSettingsLoader();
			this.logger.debug('Instance settings loader init complete');

			const { AiPreferenceSettingsService } = await import(
				'@/services/ai-preference-settings.service.js'
			);
			await Container.get(AiPreferenceSettingsService).init();
		}

		await this.initBinaryDataService();
		this.logger.debug('Binary data service init complete');
		Container.get(WaitTracker).init();
		this.logger.debug('Wait tracker init complete');
		await this.initMemoryGuard();
		await Container.get(CredentialsOverwrites).init();
		this.logger.debug('Credentials overwrites init complete');
		await this.initDataDeduplicationService();
		this.logger.debug('Data deduplication service init complete');
		await this.initExternalHooks();
		this.logger.debug('External hooks init complete');

		if (!isMultiMainEnabled) {
			await this.cleanupTestRunner();
			this.logger.debug('Test runner cleanup complete');
		}

		if (!this.globalConfig.endpoints.disableUi) {
			await this.generateStaticAssets();
		}
		await Container.get(CanvasOnlyLocalesService).init();

		Container.get(PushProxy).registerProvider(Container.get(Push));

		// Registered before the modules init, so the ledger module sees every fold step.
		await this.registerFoldSteps();

		await this.moduleRegistry.initModules(this.instanceSettings.instanceType);

		// The skills module reads the credentials of its sources through cli.
		const { registerSkillSourceCredentials } = await import(
			'@/credentials/skill-source-credentials.js'
		);
		registerSkillSourceCredentials();

		// Initialize auth handler registry after modules are loaded
		const { AuthHandlerRegistry } = await import('@/auth/auth-handler.registry.js');
		await Container.get(AuthHandlerRegistry).init();

		if (this.instanceSettings.isMultiMain) {
			Container.get(MultiMainSetup).registerEventHandlers();
		}

		await this.executionContextHookRegistry.init();
		// After the modules registered their sources, and after pub/sub subscribed, so no reload
		// command published during startup is lost.
		await Container.get(NodeSoftExcludeService).load();
		await Container.get(LoadNodesAndCredentials).postProcessLoaders();
		await this.moduleRegistry.readyModules();
	}

	private async initMemoryGuard() {
		const { enabled } = this.globalConfig.memoryGuard;
		if (enabled && this.globalConfig.executions.mode === 'regular') {
			await this.startMemoryGuard();
			return;
		}

		if (enabled) this.logger.warn('Memory guard supports only regular mode, so it stays off');
		const { removeMemoryGuardJournal } = await import('@/memory-guard/memory-guard-journal.js');
		removeMemoryGuardJournal();
	}

	private async startMemoryGuard() {
		// Importing the tracker registers its lifecycle handlers. Resolve it now, so
		// that a wiring error stops startup instead of the first execution.
		const { RunDataTracker } = await import('@/memory-guard/run-data-tracker.js');
		Container.get(RunDataTracker);
		if (this.globalConfig.endpoints.metrics.enable) {
			const { PrometheusMemoryGuardMetricsService } = await import(
				'@/metrics/prometheus/memory-guard-metrics.service.js'
			);
			Container.get(PrometheusMemoryGuardMetricsService).init();
		}
		const { MemoryGuardService } = await import('@/memory-guard/memory-guard.service.js');
		Container.get(MemoryGuardService).init();
		this.logger.debug('Memory guard init complete');
	}

	private async initInstanceSettingsLoader(): Promise<void> {
		const { InstanceSettingsLoaderService } = await import(
			'@/instance-settings-loader/instance-settings-loader.service.js'
		);
		await Container.get(InstanceSettingsLoaderService).init();
	}

	async initOrchestration() {
		Container.get(Publisher);

		Container.get(PubSubRegistry).init();

		const subscriber = Container.get(Subscriber);
		await subscriber.subscribe(subscriber.getCommandChannel());
		await subscriber.subscribe(subscriber.getWorkerResponseChannel());
		await subscriber.subscribe(subscriber.getMcpRelayChannel());

		// Set up MCP relay handler for multi-main queue mode
		subscriber.setMcpRelayHandler((msg) => {
			try {
				const mcpServer = McpServer.instance(this.logger);
				mcpServer.handleWorkerResponse(msg.sessionId, msg.messageId, msg.response);
			} catch (error) {
				this.logger.error('Failed to handle MCP relay message', {
					sessionId: msg.sessionId,
					messageId: msg.messageId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		});

		if (this.instanceSettings.isMultiMain) {
			await Container.get(MultiMainSetup).init();
		} else {
			this.instanceSettings.markAsLeader();
		}
	}

	/**
	 * An expired cert can start multi-main so that a late renewal does not stop the
	 * instance. A refused renewal or a second fault must stop it.
	 * Followers retry with exponential backoff because the leader may
	 * not have written the cert to the database yet when the follower starts up.
	 */
	private async ensureMultiMainLicensed() {
		// oxlint-disable-next-line typescript/no-deprecated
		if (this.license.isMultiMainLicensed()) return;

		if (
			this.license.isCertOnlyExpired() &&
			this.license.getLastRenewalErrorKind() !== 'refused' &&
			this.license.hasFeatureInCert(LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES)
		) {
			this.logger.error(
				`Starting in multi-main on a license cert that expired at ${this.license.getExpiryDate()?.toISOString() ?? 'unknown'}. Renewal is retried in the background; paid features other than multi-main are off until it succeeds.`,
			);
			return;
		}

		if (!this.instanceSettings.isLeader) {
			const maxRetries = 5;
			for (let attempt = 1; attempt <= maxRetries; attempt++) {
				const delayMs = 2 ** attempt * 1000; // 2s, 4s, 8s, 16s, 32s (~62s total)
				this.logger.warn(
					`Instance not licensed for multi-main — retrying license check in ${delayMs / 1000}s (attempt ${attempt}/${maxRetries})`,
				);
				await sleep(delayMs);
				await this.license.reload();
				// oxlint-disable-next-line typescript/no-deprecated
				if (this.license.isMultiMainLicensed()) return;
			}
		}

		throw new FeatureNotLicensedError(LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES, {
			extra: {
				instance: {
					type: this.instanceSettings.instanceType,
					isLeader: this.instanceSettings.isLeader,
				},
				config: {
					autoRenewalEnabled: this.globalConfig.license?.autoRenewalEnabled,
					activationKeySet: !!this.globalConfig.license?.activationKey,
					usingEphemeralCert: !!this.globalConfig.license?.cert,
				},
				cert: {
					exists: (await this.license.loadCertStr()).length > 0,
					isValid: this.license.isCertValid(),
					invalidReasons: this.license.getInvalidReasons(),
					hasMultiMain: this.license.hasFeatureInCert(LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES),
					expiresAt: this.license.getExpiryDate()?.toISOString() ?? null,
					terminatesAt: this.license.getTerminationDate()?.toISOString() ?? null,
					consumerId: this.license.getConsumerId(),
				},
			},
		});
	}

	private async loadLeasedTriggerWiring() {
		if (!this.globalConfig.workflows.useWorkflowPublicationService) return undefined;
		if (!this.moduleRegistry.isActive('durable-leases')) {
			if (this.globalConfig.workflows.leasedTriggerNodeTypes.length > 0) {
				this.logger.warn(
					'N8N_WORKFLOW_LEASED_TRIGGER_NODE_TYPES is set but the durable-leases module is inactive. The leader keeps all triggers.',
				);
			}
			return undefined;
		}
		const { LeasedTriggerWiring } = await import('@/workflows/triggers/leased-trigger-wiring.js');
		return Container.get(LeasedTriggerWiring);
	}

	async run() {
		const { flags } = this;

		// Load settings from database and set them to config.
		const databaseSettings = await Container.get(SettingsRepository).findBy({
			loadOnStartup: true,
		});
		databaseSettings.forEach((setting) => {
			config.set(setting.key, jsonParse(setting.value, { fallbackValue: setting.value }));
		});

		const { type: dbType } = this.globalConfig.database;
		if (dbType === 'sqlite') {
			const shouldRunVacuum = this.globalConfig.database.sqlite.executeVacuumOnStartup;
			if (shouldRunVacuum) {
				await Container.get(ExecutionRepository).query('VACUUM;');
			}
		}

		// Before the server starts, because a publish request can drain the outbox at once.
		const leasedTriggerWiring = await this.loadLeasedTriggerWiring();
		leasedTriggerWiring?.useLeaseRegistrar();

		await this.server.start();

		// The runner provisions the durable system task jobs, so it must finish
		// before the scheduler can claim one.
		await this.initSystemTasks(await mainSystemTasks(this.globalConfig));
		// After the event bus noted the unfinished executions, and before the scheduler
		// starts, so that no job of this session is in flight yet.
		await Container.get(CrashLoopRecovery).recover();
		Container.get(DurableScheduler).start();

		if (this.globalConfig.executions.mode === 'regular') {
			const { EnqueuedExecutionRecoveryService } = await import(
				'@/executions/enqueued-execution-recovery.service.js'
			);
			await Container.get(EnqueuedExecutionRecoveryService).recoverEnqueuedExecutions();
		}

		// Start to get active workflows and run their triggers
		if (this.globalConfig.workflows.useWorkflowPublicationService) {
			// After crash-loop recovery, because a claimed lease can arm a trigger and start executions.
			leasedTriggerWiring?.registerLeaseKind();

			const { WorkflowPublicationOutboxConsumer } = await import(
				'@/workflows/publication/workflow-publication-outbox-consumer.js'
			);
			const { WorkflowPublicationReconciler } = await import(
				'@/workflows/publication/workflow-publication-reconciler.service.js'
			);

			// Import for its side effect: registering the trigger deactivator's
			// @OnLeaderStepdown and @OnShutdown handlers. Nothing else loads this module.
			await import('@/workflows/publication/published-workflow-trigger-deactivator.js');

			// The modules above register @OnPubSubEvent handlers (e.g. the outbox
			// wake-up) after the earlier PubSubRegistry.init() calls already wired
			// listeners, so rewire to pick them up.
			Container.get(PubSubRegistry).init();

			// Don't await: the immediate drain activates every trigger and can take a
			// while, so let it run in the background instead of blocking startup.
			void Container.get(WorkflowPublicationOutboxConsumer)
				.init()
				.catch((error) => {
					this.errorReporter.error(error, { shouldBeLogged: true });
				});

			Container.get(WorkflowPublicationReconciler).init();
		} else {
			await this.activeWorkflowManager.init();
		}

		Container.get(LoadNodesAndCredentials).releaseTypes();

		const editorUrl = this.getEditorUrl();

		this.log(`\nEditor is now accessible via:\n${editorUrl}`);

		// Allow to open n8n editor by pressing "o"
		if (Boolean(process.stdout.isTTY) && process.stdin.setRawMode) {
			process.stdin.setRawMode(true);
			process.stdin.resume();
			process.stdin.setEncoding('utf8');

			if (flags.open) {
				this.openBrowser();
			}
			this.log('\nPress "o" to open in Browser.');
			process.stdin.on('data', (key: string) => {
				if (key === 'o') {
					this.openBrowser();
				} else if (key.charCodeAt(0) === 3) {
					// Ctrl + c got pressed
					void this.onTerminationSignal('SIGINT')();
				} else {
					// When anything else got pressed, record it and send it on enter into the child process

					if (key.charCodeAt(0) === 13) {
						// send to child process and print in terminal
						process.stdout.write('\n');
					} else {
						// record it and write into terminal
						process.stdout.write(key);
					}
				}
			});
		}
	}

	async catch(error: Error) {
		if (error.stack) this.logger.error(error.stack);
		await this.exitWithCrash('Exiting due to an error.', error);
	}
}
