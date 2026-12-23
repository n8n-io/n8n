import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import express from 'express';
import promClient from 'prom-client';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';

import { PrometheusMetricsService } from '@/metrics/prometheus';
import { DatabaseMetricQueryService } from '@/metrics/prometheus/database-metric-query.service';

import { ScopedJwtStrategy } from '../services/scoped-jwt.strategy';
import { TrustedKeyService } from '../services/trusted-key.service';
import '../token-exchange.module';

afterEach(() => {
	vi.unstubAllEnvs();
	promClient.register.clear();
});

it('counts token exchange and embed login events once on a licensed main instance', async () => {
	vi.stubEnv('N8N_ENV_FEAT_TOKEN_EXCHANGE', 'true');
	mockInstance(LicenseState).isLicensed.mockReturnValue(true);
	mockInstance(TrustedKeyService);
	mockInstance(ScopedJwtStrategy);
	mockInstance(DbConnection);
	mockInstance(DatabaseMetricQueryService).activeWorkflowCount.mockReturnValue(mock());
	const metrics = Container.get(GlobalConfig).endpoints.metrics;
	metrics.enable = true;
	metrics.includeDefaultMetrics = false;
	metrics.prefix = 'test_';
	await Container.get(ModuleRegistry).initModules('main', ['token-exchange']);
	const app = express();
	const service = Container.get(PrometheusMetricsService);
	await service.init(app);
	await service.init(app);

	const scrape = async () => {
		const { text } = await request(app).get('/metrics').expect(200);
		return text.split('\n').filter((line) => /^test_(token_exchange|embed_login)_/.test(line));
	};

	expect(await scrape()).toEqual([
		'test_token_exchange_requests_total{result="success"} 0',
		'test_token_exchange_requests_total{result="failure"} 0',
		'test_embed_login_requests_total{result="success"} 0',
		'test_embed_login_requests_total{result="failure"} 0',
		'test_token_exchange_jit_provisioning_total 0',
		'test_token_exchange_identity_linked_total 0',
	]);

	const events = Container.get(EventService);
	events.emit('token-exchange-succeeded', mock());
	events.emit('embed-login-failed', mock({ failureReason: 'invalid_signature' }));
	events.emit('token-exchange-user-provisioned', mock());

	const first = await scrape();
	expect(first).toContain('test_token_exchange_requests_total{result="success"} 1');
	expect(first).toContain('test_embed_login_requests_total{result="failure"} 1');
	expect(first).toContain('test_token_exchange_jit_provisioning_total 1');

	events.emit('token-exchange-failed', mock({ failureReason: 'unknown_key' }));
	events.emit('embed-login', mock());
	events.emit('token-exchange-identity-linked', mock());

	expect(await scrape()).toEqual([
		'test_token_exchange_requests_total{result="success"} 1',
		'test_token_exchange_requests_total{result="failure"} 1',
		'test_token_exchange_failures_total{reason="unknown_key"} 1',
		'test_embed_login_requests_total{result="success"} 1',
		'test_embed_login_requests_total{result="failure"} 1',
		'test_embed_login_failures_total{reason="invalid_signature"} 1',
		'test_token_exchange_jit_provisioning_total 1',
		'test_token_exchange_identity_linked_total 1',
	]);
});
