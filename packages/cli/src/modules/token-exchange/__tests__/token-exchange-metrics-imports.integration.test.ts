import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import express from 'express';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { AuthService } from '@/auth/auth.service';
import { ControllerRegistry } from '@/controller.registry';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { LogStreamingEventRelay } from '@/events/relays/log-streaming.event-relay';
import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';
import { Push } from '@/push';
import { PubSubRegistry } from '@/scaling/pubsub/pubsub.registry';
import { Server } from '@/server';

import { ScopedJwtStrategy } from '../services/scoped-jwt.strategy';
import { TrustedKeyService } from '../services/trusted-key.service';
import '../token-exchange.module';

vi.mock('@/public-api', () => ({
	loadPublicApiVersions: async () => ({ apiRouters: [express.Router()], apiLatestVersion: 1 }),
}));
vi.mock('@/mfa/helpers', () => ({
	handleMfaDisable: async () => {},
	isMfaFeatureEnabled: () => false,
}));
vi.mock('../token-exchange-metrics.collector', () => {
	throw new Error('Unexpected import of the token exchange metrics collector');
});

const metadata = Container.get(ModuleMetadata);

beforeEach(() => {
	Container.reset();
	Container.set(ModuleMetadata, metadata);
	mockInstance(AuthService, { createAuthMiddleware: () => async (_req, _res, next) => next() });
	mockInstance(ControllerRegistry, { activate: () => [] });
	mockInstance(LogStreamingEventRelay);
	mockInstance(Push, { isBidirectional: false });
	mockInstance(MessageEventBus);
	mockInstance(PubSubRegistry);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const config = Container.get(GlobalConfig);
	config.endpoints.disableUi = true;
	config.endpoints.metrics.includeDefaultMetrics = false;
	config.diagnostics.enabled = false;
	config.credentials.overwrite.endpoint = '';
});

async function configure() {
	const server = new Server(mock(), mock(), mock(), mock());
	await server.configure();
	return request(server.app);
}

afterEach(() => {
	vi.unstubAllEnvs();
	promClient.register.clear();
});

it('starts the licensed module without importing the collector when Prometheus is off', async () => {
	vi.stubEnv('N8N_ENV_FEAT_TOKEN_EXCHANGE', 'true');
	Container.get(GlobalConfig).endpoints.metrics.enable = false;
	mockInstance(LicenseState).isLicensed.mockReturnValue(true);
	mockInstance(TrustedKeyService);
	mockInstance(ScopedJwtStrategy);
	const registry = Container.get(ModuleRegistry);
	await registry.initModules('main', ['token-exchange']);

	const server = await configure();
	await server.get('/metrics').expect(404);
	expect(registry.isActive('token-exchange')).toBe(true);
});

it.each([
	{ reason: 'unlicensed', licensed: false, flag: 'true' },
	{ reason: 'disabled', licensed: true, flag: 'false' },
])('does not import the collector when token exchange is $reason', async ({ licensed, flag }) => {
	vi.stubEnv('N8N_ENV_FEAT_TOKEN_EXCHANGE', flag);
	mockInstance(LicenseState).isLicensed.mockReturnValue(licensed);
	Container.get(GlobalConfig).endpoints.metrics.enable = true;
	await Container.get(ModuleRegistry).initModules('main', ['token-exchange']);
	const server = await configure();

	const { text } = await server.get('/metrics').expect(200);
	expect(text).toContain('version_info{');
	expect(text).not.toContain('token_exchange_');
	expect(text).not.toContain('embed_login_');
});
