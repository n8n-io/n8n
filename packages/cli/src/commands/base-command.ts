import 'reflect-metadata';
import {
	inDevelopment,
	inTest,
	LicenseState,
	LockService,
	Logger,
	ModuleRegistry,
	ModulesConfig,
} from '@n8n/backend-common';
import { installGlobalProxyAgent } from '@n8n/backend-network';
import { NodeTypesProxy, PostHogClient, ExecutionDataJsonStore } from '@n8n/backend-services';
import { AzureBlobConfig, AzureByteStore, ObjectStoreConfig, S3ByteStore } from '@n8n/blob-storage';
import { GlobalConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import { DbConnection, DeploymentKeyRepository } from '@n8n/db';
import { SystemTaskMetadata } from '@n8n/decorators';
import type { SystemTaskClass } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { Tournament } from '@n8n/tournament';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import {
	BinaryDataBlobManager,
	BinaryDataConfig,
	BinaryDataService,
	InstanceSettings,
	DataDeduplicationService,
	ErrorReporter,
	ExecutionContextHookRegistry,
	StorageConfig,
} from 'n8n-core';
import { sleep } from '@n8n/utils/sleep';
import { Expression } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type { NativeVerifyMismatch } from 'n8n-workflow';

import type { AbstractServer } from '@/abstract-server';
import * as CrashJournal from '@/crash-journal';
import { getDataDeduplicationService } from '@/deduplication';
import { EncryptionBootstrapService } from '@/encryption/encryption-bootstrap.service';
import { TestRunCleanupService } from '@/evaluation.ee/test-runner/test-run-cleanup.service.ee';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { ActivityEventRelay } from '@/events/relays/activity.event-relay';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { WorkflowFailureNotificationEventRelay } from '@/events/relays/workflow-failure-notification.event-relay';
import { ExpressionObservabilityProvider } from '@/expression-observability/expression-observability.provider';
import { ExternalHooks } from '@/external-hooks';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CommunityPackagesConfig } from '@/modules/community-packages/community-packages.config';
import { NodeTypes } from '@/node-types';
import { POLICY_MODULES } from '@/policy/policy-modules';
import { instanceSystemTasks } from '@/scheduling/system-tasks/instance-system-tasks';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { UserAvatarStore } from '@/user-avatar/user-avatar-store';

export abstract class BaseCommand<F = never> {
	readonly flags: F;

	protected logger = Container.get(Logger);

	protected dbConnection: DbConnection;

	protected errorReporter: ErrorReporter;

	protected externalHooks?: ExternalHooks;

	protected nodeTypes: NodeTypes;

	protected instanceSettings: InstanceSettings = Container.get(InstanceSettings);

	protected server?: AbstractServer;

	protected shutdownService: ShutdownService = Container.get(ShutdownService);

	protected license: License;

	protected readonly globalConfig = Container.get(GlobalConfig);

	protected readonly modulesConfig = Container.get(ModulesConfig);

	protected readonly moduleRegistry = Container.get(ModuleRegistry);

	protected readonly executionContextHookRegistry = Container.get(ExecutionContextHookRegistry);

	/**
	 * How long to wait for graceful shutdown before force killing the process.
	 */
	protected gracefulShutdownTimeoutInS =
		Container.get(GlobalConfig).generic.gracefulShutdownTimeout;

	/** Whether to init community packages (if enabled) */
	protected needsCommunityPackages = false;

	/**
	 * Whether to connect to the control plane database. The engine data plane
	 * process runs without one, so it also skips the migrations, the persisted
	 * instance identity and the encryption bootstrap that need it.
	 */
	protected needsDb = true;

	/** Whether to init the code execution backend, either task runners or the code sandbox. */
	protected needsCodeExecution = false;

	/** Whether to init the expression engine. Only commands that evaluate workflow expressions need it. */
	protected needsExpressionEngine = false;

	/** Whether to load the node and credential types. */
	protected needsNodeTypes = true;

	/**
	 * Whether to seed missing `instance.id` / `signing.hmac` deployment-key rows.
	 * Only server processes hold the encryption key these are derived from.
	 */
	protected seedsInstanceIdentity = false;

	/** Whether this command runs the main server process (`n8n start`). */
	protected readonly isMainServer: boolean = false;

	async init(): Promise<void> {
		// First, so any default-agent egress during init already honours the proxy
		// env vars. Sentry is unaffected either way: its transport builds its own
		// agent and reads only the lowercase http(s)_proxy / no_proxy variables.
		this.installOutboundProxyAgents();

		this.dbConnection = Container.get(DbConnection);
		this.errorReporter = Container.get(ErrorReporter);

		process.once('SIGTERM', this.onTerminationSignal('SIGTERM'));
		process.once('SIGINT', this.onTerminationSignal('SIGINT'));

		this.nodeTypes = Container.get(NodeTypes);

		if (this.needsNodeTypes) await Container.get(LoadNodesAndCredentials).init();
		Container.get(NodeTypesProxy).registerProvider(this.nodeTypes);

		const useRedisForLocking =
			this.globalConfig.executions.mode === 'queue' ||
			this.globalConfig.multiMainSetup.enabled ||
			this.globalConfig.cache.backend === 'redis';
		if (useRedisForLocking) {
			const { RedisLockService } = await import('@/scaling/redis-lock.service.js');
			Container.get(LockService).setProvider(Container.get(RedisLockService));
		}

		if (this.needsDb) {
			await this.dbConnection
				.init()
				.catch(
					async (error: Error) =>
						await this.exitWithCrash('There was an error initializing DB', error),
				);

			// This needs to happen after DB.init() or otherwise DB Connection is not
			// available via the dependency Container that services depend on.
			if (inDevelopment || inTest) {
				this.shutdownService.validate();
			}

			await this.server?.init();

			await this.dbConnection
				.migrate()
				.catch(
					async (error: Error) =>
						await this.exitWithCrash('There was an error running database migrations', error),
				);

			// Apply the persisted instance identity so every command (e.g. license:info)
			// sees the same instanceId as the running server. Non-fatal for one-off
			// commands, which must keep working with restricted DB credentials.
			try {
				await this.instanceSettings.initialize(Container.get(DeploymentKeyRepository), {
					canSeed: this.seedsInstanceIdentity,
					keepDerivedInstanceId: await this.keepsDerivedInstanceId(),
				});
			} catch (error) {
				if (this.seedsInstanceIdentity) throw error;
				this.logger.warn('Could not read the instance identity from the DB, using derived values', {
					error: ensureError(error),
				});
			}

			// Wire the encryption key provider (and seed keys on a seeding main) before
			// anything encrypts or decrypts. This must run for every entrypoint —
			// servers and one-off commands — since the cipher has no fallback path.
			await Container.get(EncryptionBootstrapService).run();
		}

		if (process.env.EXECUTIONS_PROCESS === 'own') process.exit(-1);

		if (
			this.globalConfig.executions.mode === 'queue' &&
			this.globalConfig.database.type === 'sqlite'
		) {
			this.logger.warn(
				'Scaling mode is not officially supported with sqlite. Please use PostgreSQL instead.',
			);
		}

		// Ensures that when a CLI command has a check for "instanceSettings.isMultiMainEnabled"
		// that it reflects the configuration of the n8n instance running on the server.
		const isMultiMainEnabled =
			this.globalConfig.executions.mode === 'queue' && this.globalConfig.multiMainSetup.enabled;
		this.instanceSettings.setMultiMainEnabled(isMultiMainEnabled);
		this.instanceSettings.setMultiMainLicensed(isMultiMainEnabled); // no license check here, as the start command already implements that

		if (this.needsCodeExecution) await this.initCodeExecution();

		// TODO: remove this after the cyclic dependencies around the event-bus are resolved
		Container.get(MessageEventBus);

		await Container.get(PostHogClient).init();
		await Container.get(TelemetryEventRelay).init();
		Container.get(ActivityEventRelay).init();
		Container.get(WorkflowFailureNotificationEventRelay).init();

		// On every engine: `Expression.resolveWithoutWorkflow` always uses the
		// legacy evaluator.
		Expression.registerLegacyEvaluator(Tournament);

		if (this.needsExpressionEngine) {
			const {
				engine,
				poolSize,
				maxCodeCacheSize,
				bridgeTimeout,
				bridgeMemoryLimit,
				idleTimeout,
				lazyAcquire,
				compileCache,
				nativeEvaluation,
				nativeEvaluationVerifySample,
			} = this.globalConfig.expressionEngine;
			const observability = Container.get(ExpressionObservabilityProvider);
			this.logNativeVerifyModeStatus();
			try {
				await Expression.initExpressionEngine({
					engine,
					poolSize,
					maxCodeCacheSize,
					bridgeTimeout,
					bridgeMemoryLimit,
					idleTimeoutMs: idleTimeout === undefined ? undefined : idleTimeout * 1000,
					lazyAcquire,
					compileCache,
					nativeEvaluation,
					nativeEvaluationVerifySample,
					reportNativeVerifyMismatch: this.errorReporter.isSentryActive()
						? (mismatch) => this.reportNativeVerifyMismatch(mismatch)
						: undefined,
					canReportNativeVerifyMismatch: () => this.errorReporter.isSentryActive(),
					observability,
				});
			} catch (error) {
				await this.exitWithCrash(
					'Could not initialize the vm expression engine (see errors above for details). If they point at isolated-vm, check that it installed correctly, e.g. that native build scripts were not skipped.',
					error,
				);
			}
		} else {
			// Record the configured engine so an unexpected expression evaluation on a
			// vm-configured instance fails loudly instead of silently using the legacy engine
			Expression.setExpressionEngine(this.globalConfig.expressionEngine.engine);
		}
	}

	private logNativeVerifyModeStatus() {
		const { nativeEvaluation, nativeEvaluationVerifySample, engine } =
			this.globalConfig.expressionEngine;
		if (nativeEvaluationVerifySample > 0) {
			if (nativeEvaluation) {
				this.logger.warn(
					'Native evaluation verify mode does nothing because native evaluation is enabled',
				);
			} else if (engine === 'legacy') {
				this.logger.warn(
					'Native evaluation verify mode does nothing because the expression engine is legacy',
				);
			} else if (!this.errorReporter.isSentryActive()) {
				this.logger.warn('Native evaluation verify mode does nothing because Sentry is not active');
			} else {
				this.logger.info('Native evaluation verify mode is active', {
					sample: nativeEvaluationVerifySample,
					engine,
				});
			}
		}
	}

	private reportNativeVerifyMismatch({
		engine,
		skeleton,
		nativeResultType,
		engineResultType,
		workflowId,
	}: NativeVerifyMismatch) {
		// Not warn: it wraps the message in an Error, which is deduplicated by stack.
		this.errorReporter.info('Native evaluation result differs from the expression engine', {
			tags: { expressionEngine: engine },
			extra: { skeleton, nativeResultType, engineResultType, workflowId },
			fingerprint: ['native-evaluation-verify-mismatch', skeleton],
			shouldIsolate: true,
		});
	}

	/**
	 * Registers the system tasks this command runs and hands the registry to the
	 * runner, which routes them. `ownTasks` are the tasks only this command runs,
	 * on top of the ones every server command runs.
	 */
	protected async initSystemTasks(ownTasks: SystemTaskClass[] = []): Promise<void> {
		const metadata = Container.get(SystemTaskMetadata);
		for (const taskClass of [...(await instanceSystemTasks(this.globalConfig)), ...ownTasks]) {
			metadata.register(taskClass);
		}

		// Imported here so one-off CLI commands do not load the runner's scheduler graph.
		const { SystemTaskRunner } = await import('@/scheduling/system-tasks/system-task-runner.js');
		await Container.get(SystemTaskRunner).init();
	}

	/**
	 * Whether a new `instance.id` must be the encryption-key-derived one: one-off
	 * commands never seed, and a license certificate is bound to the derived ID.
	 */
	protected async keepsDerivedInstanceId(): Promise<boolean> {
		if (!this.seedsInstanceIdentity) return true;
		try {
			return Boolean(await Container.get(License).loadCertStr());
		} catch (error) {
			// A wrong "no" would cost the install its license, so treat an unreadable cert as present.
			this.logger.warn(
				'Could not check for a license certificate, so a new instance ID will be the derived one',
				{ error: ensureError(error) },
			);
			return true;
		}
	}

	/**
	 * Installs the env-proxy global agents so default-agent HTTP honours the proxy
	 * environment variables. In `main-only` outbound proxy mode, only the main
	 * server process installs them.
	 */
	protected installOutboundProxyAgents() {
		if (this.globalConfig.outboundProxy.mode === 'all' || this.isMainServer) {
			installGlobalProxyAgent();
		}
	}

	protected async stopProcess() {
		// This needs to be overridden
	}

	protected async initCommunityPackages() {
		// @TODO: Move to community-packages module
		const communityPackagesConfig = Container.get(CommunityPackagesConfig);
		if (communityPackagesConfig.enabled && this.needsCommunityPackages) {
			const { CommunityPackagesService } = await import(
				'@/modules/community-packages/community-packages.service.js'
			);
			await Container.get(CommunityPackagesService).init();
		}
	}

	protected async initCrashJournal() {
		await CrashJournal.init();
	}

	protected async exitSuccessFully() {
		try {
			await Promise.all([
				CrashJournal.cleanup(),
				this.dbConnection.close(),
				Expression.disposeExpressionEngine(),
			]);
		} finally {
			process.exit();
		}
	}

	protected async exitWithCrash(message: string, error: unknown): Promise<never> {
		// the error reporter only sends to Sentry when a DSN is configured, so also log to the console
		this.logger.error(message, { error });
		this.errorReporter.error(new Error(message, { cause: error }), { level: 'fatal' });
		await sleep(2000);
		process.exit(1);
	}

	protected log(message: string) {
		this.logger.info(message);
	}

	protected error(message: string) {
		throw new UnexpectedError(message);
	}

	/** Print an error banner, optionally preceded by a command-specific summary. */
	protected logError(error: Error, summary?: string) {
		if (summary) this.logger.error(summary);
		this.logger.error('\nGOT ERROR');
		this.logger.error('====================================');
		this.logger.error(error.message);
		this.logger.error(error.stack!);
	}

	/**
	 * The license only gates writing new data to Azure. On n8n Cloud the platform sets the
	 * mode and the user cannot change it, so instead of exiting, return and let the caller
	 * write new data to `fallbackMode`. Existing Azure data stays readable while the
	 * container is configured. After a license renewal, the instance keeps writing to
	 * `fallbackMode` until it restarts.
	 */
	private onUnlicensedAzureStorage(
		kind: 'binary data' | 'execution data',
		modeEnvVar: string,
		fallbackMode: string,
	) {
		if (this.globalConfig.deployment.type === 'cloud') {
			this.logger.warn(
				`The license does not cover Azure Blob ${kind} storage. Storing new ${kind} in \`${fallbackMode}\` mode because this is an n8n Cloud deployment. Existing ${kind} in Azure stays readable. Restart the instance after renewing the license to write new ${kind} to Azure again.`,
			);
			return;
		}

		this.logger.error(
			`Azure Blob ${kind} storage requires a valid license. Either set \`${modeEnvVar}\` to something else, or upgrade to a license that supports this feature.`,
		);
		process.exit(1);
	}

	async initBinaryDataService() {
		const binaryDataConfig = Container.get(BinaryDataConfig);
		const binaryDataService = Container.get(BinaryDataService);
		const licenseState = Container.get(LicenseState);
		const isAzureConfigured = Container.get(AzureBlobConfig).containerName !== '';
		const isS3WriteMode = binaryDataConfig.mode === 's3';
		let isAzureWriteMode = binaryDataConfig.mode === 'azure';
		const cloudAzureFallbackMode =
			this.globalConfig.executions.mode === 'queue' ? 'database' : 'filesystem';

		const { DatabaseManager } = await import('@/binary-data/database.manager.js');
		binaryDataService.setManager('database', Container.get(DatabaseManager));

		if (isS3WriteMode) {
			const isLicensed = Container.get(License).isLicensed(LICENSE_FEATURES.BINARY_DATA_S3);
			if (!isLicensed) {
				this.logger.error(
					'S3 binary data storage requires a valid license. Either set `N8N_DEFAULT_BINARY_DATA_MODE` to something else, or upgrade to a license that supports this feature.',
				);
				process.exit(1);
			}
			if (Container.get(ObjectStoreConfig).bucket.name === '') {
				this.logger.error(
					'S3 binary data storage requires `N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME` to be set.',
				);
				process.exit(1);
			}
		}

		if (isAzureWriteMode) {
			if (!licenseState.isBinaryDataAzureLicensed()) {
				this.onUnlicensedAzureStorage(
					'binary data',
					'N8N_DEFAULT_BINARY_DATA_MODE',
					cloudAzureFallbackMode,
				);
				binaryDataConfig.mode = cloudAzureFallbackMode;
				isAzureWriteMode = false;
			} else if (!isAzureConfigured) {
				this.logger.error(
					'Azure Blob binary data storage requires `N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME` to be set.',
				);
				process.exit(1);
			}
		}

		const storageConfig = Container.get(StorageConfig);
		const executionDataMode = storageConfig.mode;
		const isS3Configured = Container.get(ObjectStoreConfig).bucket.name !== '';
		const isExecutionDataS3Mode = executionDataMode === 's3';
		let isExecutionDataAzureMode = executionDataMode === 'azure';

		if (isExecutionDataS3Mode) {
			if (!licenseState.isExecutionDataS3Licensed()) {
				this.logger.error(
					'S3 execution data storage requires a valid license. Either set `N8N_EXECUTION_DATA_STORAGE_MODE` to something else, or upgrade to a license that supports this feature.',
				);
				process.exit(1);
			}
			if (!isS3Configured) {
				this.logger.error(
					'S3 execution data storage requires `N8N_EXTERNAL_STORAGE_S3_BUCKET_NAME` to be set.',
				);
				process.exit(1);
			}
		}

		if (isExecutionDataAzureMode) {
			if (!licenseState.isExecutionDataAzureLicensed()) {
				this.onUnlicensedAzureStorage(
					'execution data',
					'N8N_EXECUTION_DATA_STORAGE_MODE',
					cloudAzureFallbackMode,
				);
				storageConfig.mode = cloudAzureFallbackMode;
				isExecutionDataAzureMode = false;
			} else if (!isAzureConfigured) {
				this.logger.error(
					'Azure Blob execution data storage requires `N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME` to be set.',
				);
				process.exit(1);
			}
		}

		await this.initBinaryDataBlobManagers({
			s3: isS3WriteMode || isExecutionDataS3Mode,
			azure: isAzureWriteMode || isExecutionDataAzureMode,
		});

		await binaryDataService.init();
	}

	/**
	 * Registers the S3 and Azure binary data managers for every configured store.
	 * A store that fails to connect is skipped, unless `required` names it: then the
	 * process exits, because a mode that writes to it cannot work without it.
	 */
	protected async initBinaryDataBlobManagers(required: { s3: boolean; azure: boolean }) {
		const binaryDataService = Container.get(BinaryDataService);

		try {
			const objectStoreService = await this.initObjectStoreIfConfigured();
			if (objectStoreService) {
				binaryDataService.setManager(
					's3',
					new BinaryDataBlobManager(new S3ByteStore(objectStoreService), this.errorReporter),
				);
			}
		} catch {
			if (required.s3) {
				this.logger.error('Failed to connect to S3. Please check your S3 configuration.');
				process.exit(1);
			}
		}

		try {
			const azureBlobService = await this.initAzureStoreIfConfigured();
			if (azureBlobService) {
				binaryDataService.setManager(
					'azure',
					new BinaryDataBlobManager(new AzureByteStore(azureBlobService), this.errorReporter),
				);
			}
		} catch {
			if (required.azure) {
				this.logger.error(
					'Failed to connect to Azure Blob storage. Please check your Azure configuration.',
				);
				process.exit(1);
			}
		}
	}

	protected async initObjectStoreIfConfigured() {
		if (Container.get(ObjectStoreConfig).bucket.name === '') return undefined;

		const { ObjectStoreService } = await import('@n8n/blob-storage/object-store');
		const objectStoreService = Container.get(ObjectStoreService);
		await objectStoreService.init();

		const s3ByteStore = new S3ByteStore(objectStoreService);
		Container.get(ExecutionDataJsonStore).registerByteStore('s3', s3ByteStore);
		Container.get(UserAvatarStore).registerByteStore('s3', s3ByteStore);

		return objectStoreService;
	}

	protected async initAzureStoreIfConfigured() {
		if (Container.get(AzureBlobConfig).containerName === '') return;

		const { AzureBlobService } = await import('@n8n/blob-storage/azure-blob');
		const azureBlobService = Container.get(AzureBlobService);
		await azureBlobService.init();

		const azureByteStore = new AzureByteStore(azureBlobService);
		Container.get(ExecutionDataJsonStore).registerByteStore('az', azureByteStore);
		Container.get(UserAvatarStore).registerByteStore('az', azureByteStore);

		return azureBlobService;
	}

	protected async initDataDeduplicationService() {
		const dataDeduplicationService = getDataDeduplicationService();
		await DataDeduplicationService.init(dataDeduplicationService);
	}

	async initExternalHooks() {
		this.externalHooks = Container.get(ExternalHooks);
		await this.externalHooks.init();
	}

	async initLicense(): Promise<void> {
		this.license = Container.get(License);
		await this.license.init();

		Container.get(LicenseState).setLicenseProvider(this.license);

		const { activationKey } = this.globalConfig.license;

		if (activationKey) {
			const hasCert = (await this.license.loadCertStr()).length > 0;

			if (hasCert) {
				return this.logger.debug('Skipping license activation');
			}

			try {
				this.logger.debug('Attempting license activation');
				await this.license.activate(activationKey);
				this.logger.debug('License init complete');
			} catch (e: unknown) {
				const error = ensureError(e);
				this.logger.error('Could not activate license', { error });
			}
		}
	}

	/**
	 * Registers the policy checks, so a one-off command that writes or runs content is refused
	 * what the server refuses. Call after `initLicense()`: the feature module is license-gated.
	 */
	async initPolicyEnforcement() {
		await this.moduleRegistry.initModules(this.instanceSettings.instanceType, POLICY_MODULES);
	}

	/**
	 * Registers the workflow review rules, so a one-off command that publishes is refused what the
	 * server refuses. Call after `initLicense()`: the module is license-gated. Call it once per
	 * process: a second init of the module throws.
	 */
	async initWorkflowReviews() {
		await this.moduleRegistry.initModules(this.instanceSettings.instanceType, ['workflow-reviews']);
	}

	/** One-off commands that run workflows init only the modules they need. */
	async initExecutionLedger() {
		await this.moduleRegistry.initModules(this.instanceSettings.instanceType, ['execution-ledger']);
	}

	async initExecutionLimits() {
		await this.moduleRegistry.initModules(this.instanceSettings.instanceType, ['execution-limits']);
	}

	/** Registers core and module fold steps, so server startup and replay see the same set. */
	protected async registerFoldSteps(): Promise<void> {
		const { FoldStepRegistry } = await import('@n8n/db');
		const { WorkflowStatisticsFoldStep } = await import(
			'@/services/workflow-statistics.fold-step.js'
		);
		Container.get(FoldStepRegistry).register(Container.get(WorkflowStatisticsFoldStep));
		await this.moduleRegistry.registerFoldSteps?.();
	}

	/** Starts one code execution backend. An instance never loads both. */
	private async initCodeExecution() {
		const { backend } = this.globalConfig.codeExecution;

		switch (backend) {
			case 'task-runners': {
				if (this.globalConfig.taskRunners.insecureMode) {
					this.logger.warn(
						'TASK RUNNER CONFIGURED TO START IN INSECURE MODE. This is discouraged for production use. Please consider using secure mode instead.',
					);
				}

				const { TaskRunnerModule } = await import('@/task-runners/task-runner-module.js');
				await Container.get(TaskRunnerModule).start();
				return;
			}

			case 'sandbox': {
				const { CodeSandboxModule } = await import('@n8n/backend-module-code-sandbox');
				Container.get(CodeSandboxModule).start();
				return;
			}

			default: {
				const exhaustive: never = backend;
				throw new UnexpectedError(`Unknown code execution backend: ${JSON.stringify(exhaustive)}`);
			}
		}
	}

	async cleanupTestRunner() {
		await Container.get(TestRunCleanupService).cleanupIncompleteRuns();
	}

	async finally(error: Error | undefined) {
		if (error?.message) this.logger.error(error.message);
		if (inTest || this.constructor.name === 'Start') return;
		if (this.dbConnection.connectionState.connected) {
			await sleep(100); // give any in-flight query some time to finish
			await this.dbConnection.close();
		}
		const exitCode = error ? 1 : 0;
		process.exit(exitCode);
	}

	protected onTerminationSignal(signal: string) {
		return async () => {
			if (this.shutdownService.isShuttingDown()) {
				this.logger.info(`Received ${signal}. Already shutting down...`);
				return;
			}

			const forceShutdownTimer = setTimeout(async () => {
				// In case that something goes wrong with shutdown we
				// kill after timeout no matter what
				this.logger.info(`process exited after ${this.gracefulShutdownTimeoutInS}s`);
				const errorMsg = `Shutdown timed out after ${this.gracefulShutdownTimeoutInS} seconds`;
				await this.exitWithCrash(errorMsg, new Error(errorMsg));
			}, this.gracefulShutdownTimeoutInS * 1000);

			this.logger.info(`Received ${signal}. Shutting down...`);
			this.shutdownService.shutdown();

			await this.shutdownService.waitForShutdown();

			await this.errorReporter.shutdown();

			await this.stopProcess();

			clearTimeout(forceShutdownTimer);
		};
	}
}
