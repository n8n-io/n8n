import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { InternalMetrics } from '@n8n/backend-services/observability';
import type { SentryConfig, TracingSourcesConfig } from '@n8n/config';
import { LOWEST_SHUTDOWN_PRIORITY, ShutdownMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import {
	ROOT_CONTEXT,
	SpanStatusCode,
	trace,
	type Span,
	type TracerProvider,
} from '@opentelemetry/api';
import { InstanceSettings, type ErrorReporter } from 'n8n-core';
import nock from 'nock';
import { syncBuiltinESMExports } from 'node:module';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { mock, mockDeep } from 'vitest-mock-extended';

import { N8N_VERSION } from '@/constants';

import { InternalSentryTraces } from '../internal-sentry-traces.service';

vi.mock('../internal-sentry-sources', () => ({
	INTERNAL_SENTRY_SOURCES: [{ tracerName: 'internal-feature', keepTrace: () => true }],
}));

const SENTRY_HOST = 'https://sentry.test';
const SENTRY_PATH = '/api/42/integration/otlp/v1/traces/';

type Setup = { enabled?: boolean; dsn?: string; active?: boolean; sentry?: Partial<SentryConfig> };

function setup({
	enabled = true,
	dsn = 'https://publickey@sentry.test/42',
	active = true,
	sentry = { environment: 'staging', deploymentName: 'instance-1' },
}: Setup = {}) {
	const logger = mock<Logger>();
	const errorReporter = mock<ErrorReporter>();
	errorReporter.isSentryActive.mockReturnValue(active);
	const outboundHttp = mockDeep<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(
		mock<ReturnType<OutboundHttp['transport']>>({
			getNodeAgent: () => ({ httpAgent: new HttpAgent(), httpsAgent: new HttpsAgent() }),
		}),
	);
	const service = new InternalSentryTraces(
		logger,
		mock<TracingSourcesConfig>({ internalSentryTracesEnabled: enabled }),
		mock<SentryConfig>({ backendDsn: dsn, ...sentry }),
		errorReporter,
		outboundHttp,
		mock<InternalMetrics>(),
	);
	return { service, logger };
}

type Export = { headers: Record<string, unknown>; body: string };

function interceptExport() {
	const exports: Export[] = [];
	nock(SENTRY_HOST)
		.persist()
		.post(SENTRY_PATH)
		.reply(function (_uri, body) {
			const raw = body as string;
			// nock gives a binary body as a hex string.
			const bytes = /^[0-9a-f]+$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw);
			exports.push({ headers: this.req.headers, body: bytes.toString('latin1') });
			return [200];
		});
	return exports;
}

function sendFailedSpan(
	providers: Map<string, TracerProvider>,
	name = 'feature.request',
	configure: (span: Span) => void = () => {},
) {
	const provider = providers.get('internal-feature');
	const span = provider!.getTracer('internal-feature').startSpan(name);
	configure(span);
	span.setStatus({ code: SpanStatusCode.ERROR });
	span.end();
}

describe('InternalSentryTraces', () => {
	beforeAll(() => {
		nock.disableNetConnect();
		// The exporter loads `https` with `import()`, which sees the nock patch only after this call.
		syncBuiltinESMExports();
	});

	afterEach(() => {
		nock.abortPendingRequests();
		nock.cleanAll();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it('sends a kept internal-feature trace to the OTLP endpoint of the DSN with the Sentry key', async () => {
		const exports = interceptExport();
		const { service } = setup();
		const providers = service.createProviders();

		sendFailedSpan(providers);
		await service.shutdown();

		expect([...providers.keys()]).toEqual(['internal-feature']);
		expect(exports).toHaveLength(1);
		expect(exports[0].headers['x-sentry-auth']).toBe(
			'Sentry sentry_version=7, sentry_key=publickey',
		);
		for (const text of [
			'feature.request',
			'service.name',
			'service.version',
			'sentry.release',
			`n8n@${N8N_VERSION}`,
			'sentry.environment',
			'staging',
			'server.address',
			'instance-1',
		]) {
			expect(exports[0].body).toContain(text);
		}
	});

	it('sends the instance ID that n8n loads from the database after tracing starts', async () => {
		const instanceSettings = mock<InstanceSettings>({ instanceId: 'derived-id' });
		Container.set(InstanceSettings, instanceSettings);
		const exports = interceptExport();
		const { service } = setup();
		const providers = service.createProviders();

		Object.assign(instanceSettings, { instanceId: 'saved-id' });
		sendFailedSpan(providers);
		await service.shutdown();

		expect(exports[0].body).toContain('n8n.instance.id');
		expect(exports[0].body).toContain('saved-id');
		expect(exports[0].body).not.toContain('derived-id');
	});

	it('sends a kept trace of more than 2,048 spans as a whole', async () => {
		// The flush must not depend on how fast this machine sends the batches.
		vi.spyOn(AbortSignal, 'timeout').mockReturnValue(new AbortController().signal);
		const exports = interceptExport();
		const { service } = setup();
		const tracer = service.createProviders().get('internal-feature')!.getTracer('internal-feature');

		tracer.startActiveSpan('bulk.root', (root) => {
			const parent = trace.setSpan(ROOT_CONTEXT, root);
			for (let index = 0; index < 3000; index++) {
				tracer.startSpan('bulk.child', {}, parent).end();
			}
			root.setStatus({ code: SpanStatusCode.ERROR });
			root.end();
		});
		await service.shutdown();

		const sent = exports.map(({ body }) => body).join('');
		expect(sent.split('bulk.child')).toHaveLength(3001);
		expect(sent.split('bulk.root')).toHaveLength(2);
	});

	it('leaves out an empty environment and instance name', async () => {
		const exports = interceptExport();
		const { service } = setup({ sentry: { environment: '', deploymentName: '' } });

		sendFailedSpan(service.createProviders());
		await service.shutdown();

		expect(exports[0].body).toContain('sentry.release');
		expect(exports[0].body).not.toContain('sentry.environment');
		expect(exports[0].body).not.toContain('server.address');
	});

	it('provides no tracer when the switch is off', () => {
		const { service, logger } = setup({ enabled: false });

		expect(service.createProviders().size).toBe(0);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('provides no tracer and warns when there is no DSN', () => {
		const { service, logger } = setup({ dsn: '' });

		expect(service.createProviders().size).toBe(0);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('provides no tracer when the DSN is not valid', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { service, logger } = setup({ dsn: 'not-a-dsn' });

		expect(service.createProviders().size).toBe(0);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('sends nothing while Sentry error reporting is inactive', async () => {
		const exports = interceptExport();
		const { service } = setup({ active: false });

		sendFailedSpan(service.createProviders());
		await service.shutdown();

		expect(exports).toEqual([]);
	});

	it('is not changed by OTEL_* variables, and does not change them', async () => {
		const customerEnv = {
			OTEL_TRACES_SAMPLER: 'always_off',
			OTEL_BSP_MAX_QUEUE_SIZE: '1',
			OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '1',
			OTEL_ATTRIBUTE_COUNT_LIMIT: '1',
			OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT: '1',
			OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT: '1',
			OTEL_SPAN_ATTRIBUTE_VALUE_LENGTH_LIMIT: '1',
			OTEL_SERVICE_NAME: 'customer-service',
			OTEL_RESOURCE_ATTRIBUTES: 'customer.attribute=customer-value',
			OTEL_EXPORTER_OTLP_ENDPOINT: 'https://customer.test',
			OTEL_EXPORTER_OTLP_HEADERS: 'x-customer-key=abc',
			OTEL_EXPORTER_OTLP_CERTIFICATE: '/no/such/certificate',
		};
		for (const [name, value] of Object.entries(customerEnv)) vi.stubEnv(name, value);
		const exports = interceptExport();
		const { service } = setup();
		const providers = service.createProviders();

		for (const name of ['first.request', 'second.request', 'third.request']) {
			sendFailedSpan(providers, name, (span) =>
				span.setAttributes({ 'first.key': 'first-value', 'second.key': 'second-value' }),
			);
		}
		await service.shutdown();

		expect(exports).toHaveLength(1);
		for (const text of [
			'first.request',
			'second.request',
			'third.request',
			'first-value',
			'second-value',
		]) {
			expect(exports[0].body).toContain(text);
		}
		expect(exports[0].body).not.toContain('customer');
		expect(exports[0].headers).not.toHaveProperty('x-customer-key');
		expect({ ...process.env }).toMatchObject(customerEnv);
	});

	it('warns and resolves when the last send fails', async () => {
		nock(SENTRY_HOST).post(SENTRY_PATH).reply(400);
		const { service, logger } = setup();
		sendFailedSpan(service.createProviders());

		await expect(service.shutdown()).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith('Failed to send the last internal traces to Sentry', {
			error: expect.any(String),
		});
	});

	it('stops waiting for the last send after 5 seconds', async () => {
		nock(SENTRY_HOST).post(SENTRY_PATH).delay(60_000).reply(200);
		const deadline = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
		const { service, logger } = setup();
		sendFailedSpan(service.createProviders());

		const shutdown = service.shutdown();
		deadline.abort();
		await shutdown;

		expect(timeout).toHaveBeenCalledWith(5000);
		expect(logger.warn).toHaveBeenCalledWith('Failed to send the last internal traces to Sentry', {
			error: 'The export of internal traces did not finish its flush within 5000 ms',
		});
	});

	it('flushes in its own shutdown step', () => {
		const handlers =
			Container.get(ShutdownMetadata).getHandlersByPriority()[LOWEST_SHUTDOWN_PRIORITY];

		expect(handlers).toContainEqual({ serviceClass: InternalSentryTraces, methodName: 'shutdown' });
	});
});
