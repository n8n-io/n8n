import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import type { EventService } from '@n8n/backend-services';
import { PostHogClient } from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import type { NextFunction, Request, Response } from 'express';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { AuthService } from '@/auth/auth.service';
import { ControllerRegistry } from '@/controller.registry';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { Push } from '@/push';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { PrometheusMetricsService } from '@/metrics/prometheus';
import { Server } from '@/server';
import { ApiKeyAuthStrategy } from '@/services/api-key-auth.strategy';
import { SessionCookieAuthStrategy } from '@/services/session-cookie-auth.strategy';

const mcpMetricsCollectorLoaded = vi.hoisted(() => vi.fn());

vi.mock('@/modules/mcp/prometheus-mcp-post-save-metrics.service', () => {
	mcpMetricsCollectorLoaded();
	return {
		PrometheusMcpPostSaveMetricsService: class PrometheusMcpPostSaveMetricsService {},
	};
});

vi.mock('@/public-api', () => ({
	loadPublicApiVersions: async () => ({
		apiRouters: [(_req: Request, _res: Response, next: NextFunction) => next()],
		apiLatestVersion: 1,
	}),
}));

vi.mock('@/mfa/helpers', () => ({
	handleMfaDisable: async () => {},
	isMfaFeatureEnabled: () => false,
}));

describe('Server', () => {
	const logger = mockLogger();

	beforeEach(() => {
		Container.reset();
		Container.set(Logger, logger);
		mockInstance(PostHogClient);
		mockInstance(Push, { isBidirectional: true });
		mockInstance(AuthService, { createAuthMiddleware: () => async (_req, _res, next) => next() });
		mockInstance(ApiKeyAuthStrategy);
		mockInstance(SessionCookieAuthStrategy);
		mockInstance(PubSubRegistry);
		mockInstance(MessageEventBus);
		mockInstance(LogStreamingEventRelay);
		mockInstance(CredentialsOverwrites);
		mockInstance(ControllerRegistry, { activate: () => ['/mcp-server/http'] });

		const config = Container.get(GlobalConfig);
		config.endpoints.disableUi = true;
		config.endpoints.metrics.enable = false;
		config.diagnostics.enabled = false;
		config.credentials.overwrite.endpoint = '';
	});

	const configure = async () =>
		await new Server(
			mock<LoadNodesAndCredentials>(),
			Container.get(PostHogClient),
			mock<EventService>(),
			mock<InstanceSettings>({ isMultiMain: false }),
		).configure();

	it('does not load the active ledger collector when Prometheus is disabled', async () => {
		Container.get(GlobalConfig).endpoints.metrics.includeExecutionLedgerMetrics = true;
		mockInstance(DataSource, { manager: mock() });
		Container.get(ModuleMetadata).register('execution-ledger', { class: ExecutionLedgerModule });
		const registry = Container.get(ModuleRegistry);
		const loadCollector = vi.spyOn(ExecutionLedgerModule.prototype, 'prometheusMetrics');
		await registry.initModules('main', ['execution-ledger']);

		await configure();

		expect(registry.isActive('execution-ledger')).toBe(true);
		expect(loadCollector).not.toHaveBeenCalled();
	});

	it('does not load the MCP metrics collector when Prometheus is disabled', async () => {
		await configure();

		expect(mcpMetricsCollectorLoaded).not.toHaveBeenCalled();
	});

	it('fails startup if Prometheus discovery fails', async () => {
		Container.get(GlobalConfig).endpoints.metrics.enable = true;
		const prometheusMetricsService = mockInstance(PrometheusMetricsService);
		prometheusMetricsService.init.mockRejectedValueOnce(new Error('Discovery failed'));

		await expect(configure()).rejects.toThrow('Discovery failed');
	});

	it('warns when a webhook path hides a route that a root-level controller registered', async () => {
		Container.get(GlobalConfig).endpoints.mcp = 'mcp-server';

		await configure();

		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining(
				'N8N_ENDPOINT_MCP="mcp-server" overlaps the n8n path "/mcp-server/http"',
			),
		);
	});
});
