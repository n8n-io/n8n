import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type * as OtlpProto from '@opentelemetry/exporter-trace-otlp-proto';
import { BasicTracerProvider, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Agent as HttpAgent } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import nock from 'nock';
import { mock, mockDeep } from 'vitest-mock-extended';

import { createInternalSentryExporter } from '../internal-sentry-exporter';

const constructorFailure = vi.hoisted(() => ({ error: undefined as Error | undefined }));

vi.unmock('@sentry/node');

vi.mock('@opentelemetry/exporter-trace-otlp-proto', async (importOriginal) => {
	const original = await importOriginal<typeof OtlpProto>();
	return {
		OTLPTraceExporter: class extends original.OTLPTraceExporter {
			constructor(config: ConstructorParameters<typeof original.OTLPTraceExporter>[0]) {
				super(config);
				if (constructorFailure.error) throw constructorFailure.error;
			}
		},
	};
});

const DSN = 'https://publickey@sentry.test/42';
const SENTRY_HOST = 'https://sentry.test';
const SENTRY_PATH = '/api/42/integration/otlp/v1/traces/';

const CUSTOMER_ENV = {
	OTEL_EXPORTER_OTLP_HEADERS: 'x-customer-key=abc',
	OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-customer-trace-key=def',
	OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
};

function createExporter(dsn: string = DSN) {
	const logger = mock<Logger>();
	const outboundHttp = mockDeep<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(
		mock<ReturnType<OutboundHttp['transport']>>({
			getNodeAgent: () => ({ httpAgent: new HttpAgent(), httpsAgent: new HttpsAgent() }),
		}),
	);
	return { exporter: createInternalSentryExporter(dsn, outboundHttp, logger), logger };
}

describe('createInternalSentryExporter', () => {
	beforeAll(() => {
		nock.disableNetConnect();
		// The exporter loads `https` with `import()`, which sees the nock patch only after this call.
		syncBuiltinESMExports();
	});

	beforeEach(() => {
		for (const [name, value] of Object.entries(CUSTOMER_ENV)) vi.stubEnv(name, value);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		nock.cleanAll();
		constructorFailure.error = undefined;
	});

	it("sends to the project's OTLP endpoint with the Sentry key and without the customer's settings", async () => {
		let headers: Record<string, unknown> = {};
		const sentry = nock(SENTRY_HOST)
			.post(SENTRY_PATH)
			.reply(function () {
				headers = this.req.headers;
				return [200];
			});
		const { exporter } = createExporter();
		const provider = new BasicTracerProvider({
			spanProcessors: [new SimpleSpanProcessor(exporter!)],
		});

		provider.getTracer('n8n-mcp').startSpan('mcp.request').end();
		await provider.shutdown();

		expect(sentry.isDone()).toBe(true);
		expect(headers['x-sentry-auth']).toBe('Sentry sentry_version=7, sentry_key=publickey');
		expect(headers).not.toHaveProperty('x-customer-key');
		expect(headers).not.toHaveProperty('x-customer-trace-key');
		expect(headers).not.toHaveProperty('content-encoding');
		expect({ ...process.env }).toMatchObject(CUSTOMER_ENV);
	});

	it('restores the variables when the exporter cannot be built, and warns', () => {
		constructorFailure.error = new Error('no exporter');

		const { exporter, logger } = createExporter();

		expect(exporter).toBeUndefined();
		expect({ ...process.env }).toMatchObject(CUSTOMER_ENV);
		expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { error: 'no exporter' });
	});

	it('returns no exporter and warns for a DSN that is not valid', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});

		const { exporter, logger } = createExporter('not-a-dsn');

		expect(exporter).toBeUndefined();
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});
});
