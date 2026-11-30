import { Logger } from '@n8n/backend-common';
import { EngineConfig, ExecutionsConfig, PrometheusMetricsConfig } from '@n8n/config';
import { readPoolStats } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type {
	EngineRole,
	EngineRuntime,
	EngineWorkQueues,
	ExecutionResponseSender,
	LifecycleEventCallback,
} from '@n8n/engine';
import {
	BackpressureAdmittance,
	createDataSource,
	createEngineRuntime,
	createLiveBackpressureSignalProvider,
	ENGINE_ROLES,
	mintApprovalCallback,
	mintResumeToken,
	mintStepBoundResumeToken,
	retentionPolicyFromHours,
	runMigrations,
	SharedSecretIdentityVerifier,
} from '@n8n/engine';
import type { AdditionalDataContext, V1StepExecutorDeps } from '@n8n/node-engine-compatibility';
import { createEngineStepDataLoader, V1StepExecutor } from '@n8n/node-engine-compatibility';
import { BinaryDataService, FileLocation } from 'n8n-core';
import type { IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import assert from 'node:assert';
import type { Server } from 'node:http';
import type { Registry } from 'prom-client';

import { CredentialTypes } from '@/credential-types';
import { CredentialsHelper } from '@/credentials-helper';
import { DegradedBootState } from '@/degraded-boot.state';
import { NodeTypesProxy } from '@n8n/backend-services';

import { EngineAdditionalDataBuilder } from './engine-additional-data';
import {
	ControlPlaneAgentLedgerBridge,
	type AgentLedgerSink,
} from './agent-convergence/cp-agent-ledger-bridge';
import { DataPlaneAgentStepExecutor } from './agent-convergence/dp-agent-step-executor';
import {
	BinaryDataSnapshotBlobStore,
	DefaultAgentRedactionGuard,
	DurableAgentRoundLedger,
	DurableExecutionSignalInbox,
	EngineV2AgentStepExecutorAdapter,
	type AgentStepRuntimeProviders,
} from './agent-convergence/production-agent-adapters';
import { EngineControlPlaneTransport } from './control-plane/engine-control-plane-transport';
import { EngineCredentialsClient } from './credentials/engine-credentials-client';
import { EngineWorkflowResolveClient } from './workflow-resolve/engine-workflow-resolve-client';
import { EngineMtls } from './engine-mtls';
import { RemoteCredentialsHelper } from './credentials/remote-credentials-helper';
import { RemoteDataTableProxyProvider } from './data-tables/remote-data-table-proxy-provider';

export interface EngineV2RuntimeOptions {
	/** The data plane end of the execution channel for responses. */
	responseSender: ExecutionResponseSender;
	/** Without it, the engine publishes no lifecycle events. */
	lifecycleEventSender?: { send: LifecycleEventCallback };
	/** The queues the engine runs on. The caller closes their connections. */
	queues: EngineWorkQueues;
	/** The engine roles this process runs. Without it, the process runs every role. */
	roles?: readonly EngineRole[];
	/** Where the data plane metrics register. Without it, none register. */
	metricsRegistry?: Registry;
	/** Optional overrides for durable agent step providers and model driver resolution. */
	agentStepProviders?: AgentStepRuntimeProviders;
}

/**
 * Runs the engine v2 data plane inside the n8n process.
 *
 * This is the integrated-mode composition root. It chooses the adapters the
 * engine needs — the data plane `DataSource`, the admittance policy, the v1 step
 * executor — and owns the connection and the HTTP listener. Its caller chooses
 * the work queues. The engine owns its own wiring, so this host never sees the
 * workers.
 */
@Service()
export class EngineV2Runtime {
	private dataSource?: ReturnType<typeof createDataSource>;

	private engine?: EngineRuntime;

	/** Removes the pool gauges, so a later `init()` can register them again. */
	private unregisterPoolMetrics?: () => void;

	private server?: Server;

	/**
	 * Shared by every credential request. Aborted after the engine has stopped,
	 * so no request outlives it.
	 * TODO(CAT-4526): replace with a per-step signal once the engine produces one.
	 */
	private stopping?: AbortController;

	constructor(
		private readonly engineConfig: EngineConfig,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly mtls: EngineMtls,
		private readonly nodeTypes: NodeTypesProxy,
		private readonly logger: Logger,
		private readonly credentialsClient: EngineCredentialsClient,
		private readonly transport: EngineControlPlaneTransport,
		private readonly workflowResolveClient: EngineWorkflowResolveClient,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly credentialTypes: CredentialTypes,
		private readonly additionalDataBuilder: EngineAdditionalDataBuilder,
		private readonly binaryDataService: BinaryDataService,
		private readonly metricsConfig: PrometheusMetricsConfig,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	async init(options: EngineV2RuntimeOptions): Promise<void> {
		try {
			await this.initDb();

			await this.initMetrics(options);

			this.initEngine(options);

			await this.initServer();
		} catch (error) {
			// A half-started engine holds a connection and its worker loops, and the
			// host has no handle to it, so roll back before surfacing the failure.
			await this.shutdown().catch((teardownError) => {
				this.logger.error('Failed to roll back after Engine v2 could not start', {
					teardownError,
				});
			});
			throw error;
		}
	}

	private async initDb(): Promise<void> {
		const { databaseUrl, databasePoolSize, databaseConnectionTimeoutMs } = this.engineConfig;

		if (!databaseUrl) {
			throw new UserError(
				'The engine-v2 module needs a data plane database. Set N8N_ENGINE_DATABASE_URL.',
			);
		}

		this.dataSource = createDataSource(databaseUrl, {
			poolSize: databasePoolSize,
			connectTimeoutMS: databaseConnectionTimeoutMs,
		});
		await this.dataSource.initialize();
		this.logger.info(
			'Running the engine migrations. This waits while another engine process holds the migration lock.',
		);
		await runMigrations(this.dataSource);
	}

	private async initMetrics({ metricsRegistry }: EngineV2RuntimeOptions): Promise<void> {
		const { prefix, includeDbPoolMetrics } = this.metricsConfig;
		if (!metricsRegistry || !includeDbPoolMetrics) return;

		const dataSource = this.dataSource;
		assert(dataSource, 'Engine v2 cannot report a pool without a data source');
		const { createEngineMetrics } = await import('./engine-metrics.js');
		this.unregisterPoolMetrics = createEngineMetrics({
			registry: metricsRegistry,
			prefix,
		}).registerPool(() => readPoolStats(dataSource), this.engineConfig.databasePoolSize);
	}

	private initEngine({
		responseSender,
		lifecycleEventSender,
		queues,
		roles,
		agentStepProviders,
	}: EngineV2RuntimeOptions): void {
		assert(this.dataSource, 'Engine v2 cannot start without a data source');

		const stopping = new AbortController();
		this.stopping = stopping;
		const runsApi = (roles ?? ENGINE_ROLES).includes('api');

		const retention = retentionPolicyFromHours({
			enabled: this.executionsConfig.pruneData,
			maxAgeHours: this.executionsConfig.pruneDataMaxAge,
			maxCount: this.executionsConfig.pruneDataMaxCount,
		});

		const maxPayloadBytes =
			this.executionsConfig.payloadOffloadEnabled === false ? 1_048_576 : 64 * 1024 * 1024;

		let admittance!: BackpressureAdmittance;
		admittance = new BackpressureAdmittance(
			createLiveBackpressureSignalProvider({
				queues,
				getActiveExecutions: () =>
					Math.max(0, admittance.getInFlightCount() - admittance.getPendingReservationCount()),
				isDegradedMode: () => Container.get(DegradedBootState).isDegraded,
			}),
			{
				maxHeapUsedRatio: 0.9,
				maxRssRatio: 0.9,
				maxQueueDepth: 10_000,
				maxActiveExecutions: 1_000,
				maxPayloadBytes,
				baseRetryAfterSeconds: 5,
			},
		);

		this.engine = createEngineRuntime({
			roles,
			dataSource: this.dataSource,
			admittance,
			identityVerifier: runsApi
				? new SharedSecretIdentityVerifier(this.engineConfig.authSecret)
				: undefined,
			logger: this.logger,
			responseSender,
			resumeSecret: this.engineConfig.resumeSecret,
			queues,
			retention,
			externalDependencies: ({ executionStore, stepStore }) => ({
				lifecycleEventCallback: lifecycleEventSender
					? async (events, signal) => await lifecycleEventSender.send(events, signal)
					: undefined,
				// The same call the v1 hard delete makes: one prefix per run, safe to repeat.
				deleteExecutionFiles: async ({ workflowId, executionId }) =>
					await this.binaryDataService.deleteMany([
						FileLocation.ofExecution(workflowId, executionId),
					]),
				v1StepExecutor: new V1StepExecutor({
					nodeTypes: this.nodeTypes,
					additionalDataFactory: async (context) => this.buildAdditionalData(context, stopping),
					loadStepData: createEngineStepDataLoader(executionStore, stepStore),
					...this.resumeMinters(),
					resolveSubWorkflow: async (request) =>
						await this.workflowResolveClient.resolve(
							{ kind: 'sub-workflow', ...request },
							stopping.signal,
						),
				}),
				agentStepExecutor: this.createAgentStepExecutorAdapter(
					lifecycleEventSender,
					stopping.signal,
					agentStepProviders,
				),
			}),
		});
		// Stored first, so the rollback can stop a queue that began consuming before `start()` threw.
		this.engine.start();
	}

	private createAgentStepExecutorAdapter(
		lifecycleEventSender: { send: LifecycleEventCallback } | undefined,
		abortSignal: AbortSignal,
		providers?: AgentStepRuntimeProviders,
	) {
		const dpAgentExecutor = new DataPlaneAgentStepExecutor({
			roundLedger: providers?.roundLedger ?? new DurableAgentRoundLedger(),
			signalInbox: providers?.signalInbox ?? new DurableExecutionSignalInbox(),
			blobStore:
				providers?.blobStore ??
				new BinaryDataSnapshotBlobStore(this.binaryDataService, {
					ttlMs: providers?.snapshotTtlMs,
				}),
			redactionGuard: providers?.redactionGuard ?? new DefaultAgentRedactionGuard(),
			emitLifecycleEvent: (event) => {
				if (!lifecycleEventSender || abortSignal.aborted) return;
				void lifecycleEventSender.send([event], abortSignal).catch((error) => {
					this.logger.warn('Failed to emit agent lifecycle event', {
						executionId: event.executionId,
						type: event.type,
						error,
					});
				});
			},
			clock: providers?.clock,
		});

		const ledgerSink: AgentLedgerSink = providers?.ledgerSink ?? {
			recordEnvelope: (envelope) => {
				this.logger.debug('Recorded agent execution event envelope', {
					eventId: envelope.eventId,
					cursor: envelope.cursor,
					executionId: envelope.executionId,
					round: envelope.round,
					status: envelope.status,
				});
			},
			recordLedgerEntry: (entry) => {
				this.logger.debug('Recorded agent execution ledger entry', {
					executionId: entry.executionId,
					projectId: entry.projectId,
					status: entry.status,
					roundCount: entry.roundCount,
				});
			},
		};
		const ledgerBridge = new ControlPlaneAgentLedgerBridge(
			ledgerSink,
			providers?.ledgerCursorStore,
		);

		return new EngineV2AgentStepExecutorAdapter({
			dpAgentExecutor,
			resolveModelDriver: providers?.resolveModelDriver,
			onRoundPersisted: (roundState, securityContext) => {
				ledgerBridge.onRoundPersisted(roundState, securityContext, 'graph');
				providers?.onRoundPersisted?.(roundState, securityContext);
			},
		});
	}

	private resumeMinters(): Pick<
		V1StepExecutorDeps,
		'resumeToken' | 'stepBoundResumeToken' | 'approvalCallback'
	> {
		const { resumeSecret } = this.engineConfig;
		if (!resumeSecret) return {};

		return {
			resumeToken: ({ executionId }) => mintResumeToken(resumeSecret, executionId),
			stepBoundResumeToken: ({ stepId, binding }) =>
				mintStepBoundResumeToken(resumeSecret, stepId, binding),
			approvalCallback: ({ stepId, decision }) =>
				mintApprovalCallback(resumeSecret, stepId, decision),
		};
	}

	private buildAdditionalData(
		context: AdditionalDataContext,
		stopping: AbortController,
	): IWorkflowExecuteAdditionalData {
		const credentialsHelper = new RemoteCredentialsHelper(
			this.credentialsClient,
			this.credentialsHelper,
			this.credentialTypes,
			context,
			stopping.signal,
		);
		const dataTablesHttp = this.transport.forScope('data-tables:use', {
			executionId: context.executionId,
			...(context.projectId ? { projectId: context.projectId } : {}),
		});
		const dataTableProxyProvider = new RemoteDataTableProxyProvider(
			dataTablesHttp,
			context,
			stopping.signal,
		);

		return this.additionalDataBuilder.build(context, credentialsHelper, dataTableProxyProvider);
	}

	private async initServer(): Promise<void> {
		const { host, port } = this.engineConfig;

		this.server = await new Promise<Server>((resolve, reject) => {
			assert(this.engine, 'Engine v2 cannot start without an engine runtime');

			const listener = this.mtls.createServer(this.engine.app).listen(port, host);
			listener.once('listening', () => resolve(listener));
			listener.once('error', (error) => {
				// A failed bind: closing also ends its subscription to TLS reloads.
				if (!listener.listening) listener.close();
				reject(error);
			});
		});

		// An IPv6 literal needs brackets to read as a URL.
		const shownHost = host.includes(':') ? `[${host}]` : host;
		this.logger.info(
			`Engine v2 listening on ${this.mtls.enabled ? 'https' : 'http'}://${shownHost}:${port}`,
		);
	}

	/**
	 * Releases each resource `init()` reached, in reverse order of acquisition.
	 *
	 * Each resource is released on its own, so one failure cannot leave the others
	 * holding a connection or running worker loops.
	 */
	async shutdown(): Promise<void> {
		const errors: unknown[] = [];
		const shutdownTasks = [
			async () => await this.closeServer(),
			async () => await this.stopEngine(),
			async () => await this.destroyDataSource(),
		];

		for (const release of shutdownTasks) {
			await release().catch((error) => {
				errors.push(error);
			});
		}

		if (errors.length > 0) {
			throw new AggregateError(errors, 'Engine v2 could not release every resource');
		}
	}

	private async closeServer(): Promise<void> {
		if (!this.server) return;

		await new Promise<void>((resolve, reject) => {
			this.server!.close((error) => (error ? reject(error) : resolve()));
		});

		// Each release drops its handle only after it succeeds, so a resource that
		// failed to release is tried again on the next `shutdown()`.
		this.server = undefined;
	}

	private async stopEngine(): Promise<void> {
		if (!this.engine) return;

		await this.engine.stop();
		this.engine = undefined;
		this.stopping?.abort();
		this.stopping = undefined;
	}

	private async destroyDataSource(): Promise<void> {
		this.unregisterPoolMetrics?.();
		this.unregisterPoolMetrics = undefined;

		if (!this.dataSource) return;

		if (this.dataSource.isInitialized) await this.dataSource.destroy();
		this.dataSource = undefined;
	}
}
