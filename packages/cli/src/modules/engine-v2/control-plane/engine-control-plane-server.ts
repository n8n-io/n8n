import { inTest, Logger } from '@n8n/backend-common';
import { EngineConfig, PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import express, { type Application } from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Registry } from 'prom-client';

import { bodyParser, rawBodyReader } from '@/middlewares';
import { send } from '@/response-helper';

import { createEngineControlPlaneAuthMiddleware } from './engine-control-plane-auth.middleware';
import {
	createEngineControlPlaneMetrics,
	type EngineControlPlaneMetrics,
} from './engine-control-plane-metrics';
import { EngineCredentialsController } from '../credentials/engine-credentials.controller';
import { EngineDataTablesController } from '../data-tables/engine-data-tables.controller';
import { EngineMtls } from '../engine-mtls';
import {
	CREDENTIALS_RESOLVE_PATH,
	DATA_TABLES_CALL_PATH,
	WORKFLOWS_RESOLVE_PATH,
} from '../engine-v2.constants';
import { EngineWorkflowResolveController } from '../workflow-resolve/engine-workflow-resolve.controller';

export interface EngineControlPlaneServerOptions {
	/** Where the control plane series register. Without it, none register. */
	metricsRegistry?: Registry;
}

/**
 * Provides services for the engine in the data plane: credentials, data tables,
 * and the resolution of sub-workflows and error workflows. It listens on its own host and port, separate
 * from the REST API server, so an operator can restrict these internal routes
 * to the network that the data plane uses without touching the editor's routes.
 */
@Service()
export class EngineControlPlaneServer {
	private server: Server | undefined;

	private metrics: EngineControlPlaneMetrics | undefined;

	/** The bound port, which differs from the configured one when that is `0`. */
	get port(): number | undefined {
		return (this.server?.address() as AddressInfo | null)?.port;
	}

	constructor(
		private readonly engineConfig: EngineConfig,
		private readonly metricsConfig: PrometheusMetricsConfig,
		private readonly mtls: EngineMtls,
		private readonly credentialsController: EngineCredentialsController,
		private readonly dataTablesController: EngineDataTablesController,
		private readonly workflowResolveController: EngineWorkflowResolveController,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('engine-v2');
	}

	async start({ metricsRegistry }: EngineControlPlaneServerOptions = {}): Promise<void> {
		const app = express();
		app.disable('x-powered-by');
		if (metricsRegistry) {
			this.metrics = createEngineControlPlaneMetrics({
				registry: metricsRegistry,
				prefix: this.metricsConfig.prefix,
			});
			app.use(this.metrics.middleware);
		}
		this.configureRoutes(app);

		const { controlPlaneHost: host, controlPlanePort: port } = this.engineConfig;

		this.server = this.mtls.createServer(app);
		this.server.on('error', (error: NodeJS.ErrnoException) => {
			if (error.code !== 'EADDRINUSE') {
				// Nothing else handles these, so an unlogged one is a silent failure.
				this.logger.error('Engine v2 control plane server error', { error });
				return;
			}

			this.logger.error(`Engine v2 control plane port ${port} is already in use`);
			// Skipped in tests, where exiting would kill the vitest worker.
			if (!inTest) process.exit(1);
		});

		try {
			await new Promise<void>((resolve, reject) => {
				// Detached once listening: a later error is not a failed bind.
				const onBindError = (error: Error) => reject(error);
				this.server!.once('error', onBindError);
				this.server!.listen(port, host, () => {
					this.server!.off('error', onBindError);
					resolve();
				});
			});
		} catch (error) {
			// `stop()` cannot close a server that never listened, so the series go here.
			this.unregisterMetrics();
			throw error;
		}

		// An IPv6 literal needs brackets to read as a URL.
		const shownHost = host.includes(':') ? `[${host}]` : host;
		// The bound port, not the configured one, which is `0` when the OS picks it.
		this.logger.info(
			`Engine v2 control plane listening on ${this.mtls.enabled ? 'https' : 'http'}://${shownHost}:${this.port}`,
		);
	}

	async stop(): Promise<void> {
		if (!this.server) return;

		await new Promise<void>((resolve, reject) => {
			this.server!.close((error) => (error ? reject(error) : resolve()));
		});

		// Dropped only on success, so a failed close is retried next time.
		this.server = undefined;
		this.unregisterMetrics();
	}

	private unregisterMetrics(): void {
		this.metrics?.unregister();
		this.metrics = undefined;
	}

	private configureRoutes(app: Application): void {
		// Open: a liveness probe reveals nothing.
		app.get('/healthz', (_req, res) => {
			res.status(200).json({ status: 'ok' });
		});

		// Auth is per route, because each route requires its own token scope. It
		// runs before the body parser, so an unauthenticated body is never read.
		// n8n's parser bounds the body by `N8N_PAYLOAD_SIZE_MAX`.
		app.post(
			CREDENTIALS_RESOLVE_PATH,
			createEngineControlPlaneAuthMiddleware(this.engineConfig, this.logger, 'credentials:read'),
			rawBodyReader,
			bodyParser,
			send(async (req, res) => await this.credentialsController.resolveCredential(req, res)),
		);

		app.post(
			DATA_TABLES_CALL_PATH,
			createEngineControlPlaneAuthMiddleware(this.engineConfig, this.logger, 'data-tables:use'),
			rawBodyReader,
			bodyParser,
			send(async (req, res) => await this.dataTablesController.call(req, res)),
		);

		app.post(
			WORKFLOWS_RESOLVE_PATH,
			createEngineControlPlaneAuthMiddleware(this.engineConfig, this.logger, 'workflows:resolve'),
			rawBodyReader,
			bodyParser,
			send(async (req, res) => await this.workflowResolveController.resolveWorkflow(req, res)),
		);
	}
}
