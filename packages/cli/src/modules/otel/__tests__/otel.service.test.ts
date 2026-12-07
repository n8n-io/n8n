import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { OutboundHttp } from '@n8n/backend-network';
import { OTLPTraceExporter as OTLPGrpcTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type http from 'node:http';
import type https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import type { OtelConfigureHook } from '../otel-configure-hook';
import { OtelExporterFactory } from '../otel-exporter.factory';
import type { OtelConnectionParams, OtelSettingsService } from '../otel-settings.service';
import type { OtelConfig } from '../otel.config';
import { ATTR, OTEL_TEST_SPAN_NAME } from '../otel.constants';
import { OtelService } from '../otel.service';

import type { ExternalHooks } from '@/external-hooks';
import type { OtelSdk } from '@/observability/otel-sdk';
import { TRACING_OFF } from '@/observability/swappable-pipeline';
import type { Publisher } from '@n8n/backend-services';

// The startup check's HEAD request. The check ignores the response and only catches network errors.
const { probeMock } = vi.hoisted(() => ({ probeMock: vi.fn() }));
vi.mock('node:http', async (importOriginal) => {
	const { EventEmitter } = await import('node:events');
	return {
		...(await importOriginal<typeof http>()),
		request: (url: string, options: unknown, onResponse: (response: object) => void) => {
			const req = Object.assign(new EventEmitter(), {
				end: () => {
					(probeMock(url, options) as Promise<unknown>).then(
						() => onResponse({ resume: () => {} }),
						(error: unknown) => req.emit('error', error),
					);
				},
			});
			return req;
		},
	};
});

const getNodeAgentMock = vi.fn();
type AgentFactory = (protocol: string) => Promise<unknown>;
const outboundHttp = {
	transport: () => ({ getNodeAgent: getNodeAgentMock }),
} as unknown as OutboundHttp;

const {
	metadataEntries,
	MetadataMock,
	ClientMock,
	newClient,
	waitForReady,
	clientClose,
	credentialsMock,
	SSL_CREDS,
	INSECURE_CREDS,
} = vi.hoisted(() => {
	const entries = new Map<string, string>();

	class MetadataMock {
		set(key: string, value: string) {
			entries.set(key, value);
		}
	}

	const sslCreds = { kind: 'ssl' };
	const insecureCreds = { kind: 'insecure' };
	const newClient = vi.fn();
	const waitForReady = vi.fn();
	const clientClose = vi.fn();

	class ClientMock {
		constructor(target: string, credentials: unknown, options: unknown) {
			newClient(target, credentials, options);
		}

		waitForReady(deadline: number, callback: (error?: Error) => void) {
			waitForReady(deadline, callback);
		}

		close() {
			clientClose();
		}
	}

	return {
		metadataEntries: entries,
		MetadataMock,
		ClientMock,
		newClient,
		waitForReady,
		clientClose,
		credentialsMock: {
			createSsl: vi.fn(() => sslCreds),
			createInsecure: vi.fn(() => insecureCreds),
		},
		SSL_CREDS: sslCreds,
		INSECURE_CREDS: insecureCreds,
	};
});

// Per-test control of what the throwaway exporter reports back, plus span/shutdown spies.
let mockExportImpl: (spans: unknown[], resultCallback: (result: { error?: Error }) => void) => void;
const mockExporterShutdown = vi.fn().mockResolvedValue(undefined);
const mockGrpcExporterShutdown = vi.fn().mockResolvedValue(undefined);
const mockProviderShutdown = vi.fn().mockResolvedValue(undefined);
const mockSpanEnd = vi.fn();
const mockStartSpan = vi.fn();
const mockGetTracer = vi.fn();

vi.mock('@opentelemetry/exporter-trace-otlp-proto', () => ({
	OTLPTraceExporter: vi.fn().mockImplementation(function () {
		return {
			export: (spans: unknown[], resultCallback: (result: { error?: Error }) => void) =>
				mockExportImpl(spans, resultCallback),
			shutdown: mockExporterShutdown,
		};
	}),
}));

vi.mock('@opentelemetry/exporter-trace-otlp-grpc', () => ({
	OTLPTraceExporter: vi.fn().mockImplementation(function () {
		return {
			export: (spans: unknown[], resultCallback: (result: { error?: Error }) => void) =>
				mockExportImpl(spans, resultCallback),
			shutdown: mockGrpcExporterShutdown,
		};
	}),
}));

vi.mock('@grpc/grpc-js', () => ({
	Metadata: MetadataMock,
	Client: ClientMock,
	credentials: credentialsMock,
}));

vi.mock('@opentelemetry/sdk-trace-base', () => ({
	AlwaysOffSampler: vi.fn(),
	AlwaysOnSampler: vi.fn().mockImplementation(function () {
		return {};
	}),
	ParentBasedSampler: vi.fn().mockImplementation(function () {
		return {};
	}),
	TraceIdRatioBasedSampler: vi.fn().mockImplementation(function () {
		return {};
	}),
	BatchSpanProcessor: vi.fn(),
	BasicTracerProvider: vi.fn().mockImplementation(function (config: {
		spanProcessors?: unknown[];
	}) {
		const processors = (config.spanProcessors ?? []) as Array<{ onEnd: (span: unknown) => void }>;
		mockSpanEnd.mockImplementation(() => {
			for (const processor of processors) processor.onEnd({ name: 'n8n.test_trace' });
		});
		mockStartSpan.mockReturnValue({ end: mockSpanEnd, isRecording: () => false });
		mockGetTracer.mockReturnValue({ startSpan: mockStartSpan });
		return { getTracer: mockGetTracer, shutdown: mockProviderShutdown };
	}),
}));

vi.mock('@opentelemetry/resources', () => ({
	resourceFromAttributes: vi.fn().mockReturnValue({ merge: () => ({}) }),
	detectResources: vi.fn().mockReturnValue({}),
	defaultResource: vi.fn().mockReturnValue({ merge: () => ({}) }),
	envDetector: {},
	processDetector: {},
	hostDetector: {},
	osDetector: {},
	serviceInstanceIdDetector: {},
}));

vi.mock('@opentelemetry/sdk-trace-node', () => ({
	TraceIdRatioBasedSampler: vi.fn().mockImplementation(function () {
		return {};
	}),
}));

const enabledSettings: OtelConfig = {
	enabled: true,
	exporterProtocol: 'http/protobuf',
	exporterEndpoint: 'http://localhost:4318',
	exporterTracingPath: '/v1/traces',
	exporterHeaders: '',
	exporterServiceName: 'n8n',
	tracesSampleRate: 1,
	startupConnectivityTimeoutMs: 2_000,
	includeNodeSpans: true,
	emitWorkflowStartSpan: false,
	emitNodeStartSpan: false,
	injectOutbound: true,
	productionExecutionsOnly: true,
};

const disabledSettings: OtelConfig = { ...enabledSettings, enabled: false };

const grpcSettings: OtelConfig = {
	...enabledSettings,
	exporterProtocol: 'grpc',
	exporterEndpoint: 'http://collector.example.com:4317',
};

async function flushPromises() {
	return await new Promise<void>((resolve) => setImmediate(resolve));
}

const newEndpointSettings: OtelConfig = {
	...enabledSettings,
	exporterEndpoint: 'http://new-collector:4318',
};

describe('OtelService', () => {
	let otelSettingsService: ReturnType<typeof mock<OtelSettingsService>>;
	let instanceSettings: ReturnType<typeof mock<InstanceSettings>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let otelSdk: ReturnType<typeof mock<OtelSdk>>;
	let exporterFactory: OtelExporterFactory;
	let moduleRegistry: ReturnType<typeof mock<ModuleRegistry>>;
	let publisher: ReturnType<typeof mock<Publisher>>;
	let externalHooks: ReturnType<typeof mock<ExternalHooks>>;
	let configureHook: ReturnType<typeof mock<OtelConfigureHook>>;
	let service: OtelService;

	const createService = (sdk: OtelSdk) =>
		new OtelService(
			otelSettingsService,
			instanceSettings,
			logger,
			exporterFactory,
			sdk,
			moduleRegistry,
			publisher,
			externalHooks,
			configureHook,
		);

	beforeEach(() => {
		vi.clearAllMocks();
		metadataEntries.clear();
		otelSettingsService = mock<OtelSettingsService>();
		instanceSettings = mock<InstanceSettings>({ instanceId: 'inst-1', instanceType: 'main' });
		logger = mock<Logger>();
		probeMock.mockResolvedValue(undefined);
		getNodeAgentMock.mockReturnValue({
			httpAgent: mock<http.Agent>(),
			httpsAgent: mock<https.Agent>(),
		});
		waitForReady.mockImplementation((_deadline: number, callback: (error?: Error) => void) =>
			callback(),
		);
		otelSdk = mock<OtelSdk>({ isRunning: true });
		otelSdk.apply.mockResolvedValue([]);
		exporterFactory = new OtelExporterFactory(logger, outboundHttp);
		moduleRegistry = mock<ModuleRegistry>();
		publisher = mock<Publisher>();
		publisher.publishCommand.mockResolvedValue();
		externalHooks = mock<ExternalHooks>();
		configureHook = mock<OtelConfigureHook>();
		service = createService(otelSdk);
	});
	afterEach(() => vi.restoreAllMocks());

	describe('init', () => {
		it('builds the HTTP exporter with the traces path and no gRPC exporter', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...enabledSettings,
				exporterHeaders: 'auth=token',
			});

			await service.init();

			expect(OTLPTraceExporter).toHaveBeenCalledWith(
				expect.objectContaining({
					url: 'http://localhost:4318/v1/traces',
					headers: { auth: 'token' },
				}),
			);
			expect(OTLPGrpcTraceExporter).not.toHaveBeenCalled();
		});

		it('warns about invalid header entries without logging their content', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...enabledSettings,
				exporterHeaders: 'auth=token,pasted-token,=secret-value',
			});

			await service.init();

			expect(OTLPTraceExporter).toHaveBeenCalledWith(
				expect.objectContaining({ headers: { auth: 'token' } }),
			);
			const warnings = logger.warn.mock.calls.map((call) => JSON.stringify(call));
			expect(warnings.some((warning) => warning.includes('entry 2'))).toBe(true);
			expect(warnings.some((warning) => warning.includes('entry 3'))).toBe(true);
			for (const warning of warnings) {
				expect(warning).not.toContain('secret-value');
				expect(warning).not.toContain('pasted-token');
			}
		});

		it('builds no exporter and sends no probe when the OpenTelemetry setup does not run', async () => {
			const stoppedSdk = mock<OtelSdk>({ isRunning: false });
			service = createService(stoppedSdk);
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);

			await service.init();
			await flushPromises();

			expect(otelSettingsService.loadSettings).toHaveBeenCalledTimes(1);
			expect(OTLPTraceExporter).not.toHaveBeenCalled();
			expect(probeMock).not.toHaveBeenCalled();
			expect(stoppedSdk.apply).not.toHaveBeenCalled();
		});

		it('logs a warning and still finishes startup when the otel.configure hook throws', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			externalHooks.run.mockRejectedValue(new Error('hook file is broken'));

			await service.init();
			await flushPromises();

			expect(configureHook.clear).toHaveBeenCalledTimes(1);
			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'The otel.configure external hook failed, so n8n starts without it',
				{ error: 'hook file is broken' },
			);
		});

		it('logs connectivity failure and still finishes startup', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			probeMock.mockRejectedValue(new Error('connect ECONNREFUSED'));

			await service.init();
			await flushPromises();

			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				expect.objectContaining({ endpoint: 'http://localhost:4318/v1/traces' }),
			);
		});
	});

	describe('gRPC protocol', () => {
		it('builds the gRPC exporter with the endpoint as-is and never the HTTP one', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(grpcSettings);

			await service.init();

			expect(OTLPGrpcTraceExporter).toHaveBeenCalledWith(
				expect.objectContaining({ url: 'http://collector.example.com:4317' }),
			);
			expect(OTLPTraceExporter).not.toHaveBeenCalled();
			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
		});

		it('lowercases only the endpoint scheme before it reaches the exporter', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'HTTP://Collector.Example.com:4317',
			});

			await service.init();

			expect(OTLPGrpcTraceExporter).toHaveBeenCalledWith(
				expect.objectContaining({ url: 'http://Collector.Example.com:4317' }),
			);
		});

		it('converts exporter headers into lowercased gRPC metadata', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterHeaders: 'Authorization=Bearer abc,x-tenant=acme',
			});

			await service.init();

			expect(OTLPGrpcTraceExporter).toHaveBeenCalledWith(
				expect.objectContaining({ metadata: expect.any(MetadataMock) }),
			);
			expect(Object.fromEntries(metadataEntries)).toEqual({
				authorization: 'Bearer abc',
				'x-tenant': 'acme',
			});
		});

		it('probes channel readiness instead of sending an HTTP request', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(grpcSettings);
			const startedAt = Date.now();

			await service.init();
			await flushPromises();

			expect(newClient).toHaveBeenCalledWith('collector.example.com:4317', INSECURE_CREDS, {});
			const [deadline] = waitForReady.mock.calls[0] as [number];
			expect(deadline).toBeGreaterThanOrEqual(startedAt + 2_000);
			expect(deadline).toBeLessThanOrEqual(Date.now() + 2_000);
			expect(probeMock).not.toHaveBeenCalled();
			expect(clientClose).toHaveBeenCalledTimes(1);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('uses SSL credentials for an https endpoint', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'https://collector.example.com:4317',
			});

			await service.init();
			await flushPromises();

			expect(newClient).toHaveBeenCalledWith('collector.example.com:4317', SSL_CREDS, {});
		});

		it('leaves the target port-less so grpc-js applies its own default port', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'https://collector.example.com',
			});

			await service.init();
			await flushPromises();

			expect(newClient).toHaveBeenCalledWith('collector.example.com', SSL_CREDS, {});
		});

		it('keeps the brackets of an IPv6 host in the channel target', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'http://[::1]:4317',
			});

			await service.init();
			await flushPromises();

			expect(newClient).toHaveBeenCalledWith('[::1]:4317', INSECURE_CREDS, {});
		});

		it('logs a single connectivity failure when the channel does not become ready', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(grpcSettings);
			waitForReady.mockImplementation((_deadline: number, callback: (error?: Error) => void) => {
				callback(new Error('Failed to connect before the deadline'));
				callback(new Error('Failed to connect before the deadline'));
			});

			await service.init();
			await flushPromises();

			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				{
					endpoint: 'http://collector.example.com:4317',
					error: expect.stringContaining(
						'gRPC channel to "collector.example.com:4317" was not ready after 2000ms',
					),
				},
			);
			expect(clientClose).toHaveBeenCalledTimes(1);
		});

		it('names the default port and the ignored TLS material in a port-less https failure', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'https://collector.example.com',
			});
			waitForReady.mockImplementation((_deadline: number, callback: (error?: Error) => void) =>
				callback(new Error('Failed to connect before the deadline')),
			);

			await service.init();
			await flushPromises();

			const [, logContext] = logger.error.mock.calls[0] as [string, { error: string }];
			expect(logContext.error).toContain('grpc-js dials its default 443, not 4317');
			expect(logContext.error).toContain('OTEL_EXPORTER_OTLP_CERTIFICATE');
			expect(logContext.error).toContain('still receive spans');
		});

		it('leaves out the TLS-material note for a plaintext endpoint', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(grpcSettings);
			waitForReady.mockImplementation((_deadline: number, callback: (error?: Error) => void) =>
				callback(new Error('Failed to connect before the deadline')),
			);

			await service.init();
			await flushPromises();

			const [, logContext] = logger.error.mock.calls[0] as [string, { error: string }];
			expect(logContext.error).not.toContain('OTEL_EXPORTER_OTLP_CERTIFICATE');
			expect(logContext.error).not.toContain('default 443');
		});

		it('logs a connectivity failure when the readiness check throws', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(grpcSettings);
			waitForReady.mockImplementation(() => {
				throw new Error('The channel has been closed');
			});

			await service.init();
			await flushPromises();

			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				expect.objectContaining({ error: 'The channel has been closed' }),
			);
			expect(clientClose).toHaveBeenCalledTimes(1);
		});

		it('logs a connectivity failure instead of throwing when the endpoint is unparseable', async () => {
			otelSettingsService.loadSettings.mockResolvedValue({
				...grpcSettings,
				exporterEndpoint: 'not a valid endpoint',
			});

			await service.init();
			await flushPromises();

			expect(newClient).not.toHaveBeenCalled();
			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				expect.objectContaining({ endpoint: 'not a valid endpoint' }),
			);
		});
	});

	describe('applySavedSettings', () => {
		it('applies concurrent saves one at a time, and the last saved settings win', async () => {
			const firstLoad = createDeferredPromise<OtelConfig>();
			otelSettingsService.loadSettings
				.mockReturnValueOnce(firstLoad.promise)
				.mockResolvedValueOnce(disabledSettings);

			const firstSave = service.applySavedSettings();
			await flushPromises();
			const laterSaves = [service.applySavedSettings(), service.applySavedSettings()];
			expect(otelSettingsService.loadSettings).toHaveBeenCalledTimes(1);

			firstLoad.resolve(enabledSettings);
			await Promise.all([firstSave, ...laterSaves]);

			expect(otelSettingsService.loadSettings).toHaveBeenCalledTimes(2);
			expect(otelSdk.apply).toHaveBeenCalledTimes(2);
			expect(otelSdk.apply).toHaveBeenLastCalledWith(TRACING_OFF);
		});

		it('runs shutdown after an apply that is still running', async () => {
			const load = createDeferredPromise<OtelConfig>();
			otelSettingsService.loadSettings.mockReturnValueOnce(load.promise);

			const save = service.applySavedSettings();
			await flushPromises();
			const shutdown = service.shutdown();
			load.resolve(enabledSettings);
			await Promise.all([save, shutdown]);

			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(otelSdk.shutdown.mock.invocationCallOrder[0]).toBeGreaterThan(
				otelSdk.apply.mock.invocationCallOrder[0],
			);
		});

		it('ignores a save that is queued behind a running apply when shutdown starts', async () => {
			const load = createDeferredPromise<OtelConfig>();
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			otelSettingsService.loadSettings.mockReturnValueOnce(load.promise);
			const runningSave = service.applySavedSettings();
			await flushPromises();
			const queuedSave = service.applySavedSettings();

			const shutdown = service.shutdown();
			load.resolve(enabledSettings);
			await Promise.all([runningSave, queuedSave, shutdown]);

			expect(otelSettingsService.loadSettings).toHaveBeenCalledTimes(1);
			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(otelSdk.shutdown).toHaveBeenCalledTimes(1);
		});

		it.each<[string, Partial<OtelConfig>, boolean]>([
			['the sample rate', { tracesSampleRate: 0.5 }, false],
			['outbound trace headers', { injectOutbound: false }, false],
			['node spans', { includeNodeSpans: false }, false],
			['start spans', { emitWorkflowStartSpan: true, emitNodeStartSpan: true }, false],
			['production only', { productionExecutionsOnly: false }, false],
			['the probe timeout', { startupConnectivityTimeoutMs: 5_000 }, false],
			['the endpoint', { exporterEndpoint: 'http://new-collector:4318' }, true],
			['the protocol', { exporterProtocol: 'grpc' }, true],
			['the traces path', { exporterTracingPath: '/custom/traces' }, true],
			['the headers', { exporterHeaders: 'auth=token' }, true],
			['the service name', { exporterServiceName: 'n8n-renamed' }, true],
		])('when only %s changes, builds a new exporter: %s', async (_, change, expectNewExporter) => {
			otelSettingsService.loadSettings
				.mockResolvedValueOnce(enabledSettings)
				.mockResolvedValueOnce({ ...enabledSettings, ...change });
			await service.init();
			const initialProcessors = otelSdk.apply.mock.calls[0][0].spanProcessors;

			await service.applySavedSettings();

			const lastApplied = otelSdk.apply.mock.lastCall?.[0];
			expect(lastApplied).not.toBe(TRACING_OFF);
			expect(lastApplied?.spanProcessors !== initialProcessors).toBe(expectNewExporter);
		});

		it('installs a trace context and baggage propagator only while outbound headers are on', async () => {
			otelSettingsService.loadSettings
				.mockResolvedValueOnce(enabledSettings)
				.mockResolvedValueOnce({ ...enabledSettings, injectOutbound: false });
			await service.init();
			const withHeaders = otelSdk.apply.mock.calls[0][0].propagator;

			await service.applySavedSettings();
			const withoutHeaders = otelSdk.apply.mock.lastCall?.[0].propagator;

			expect(withHeaders.fields()).toEqual(['traceparent', 'tracestate', 'baggage']);
			expect(withoutHeaders).toBe(TRACING_OFF.propagator);
		});

		describe('when OTEL_PROPAGATORS is set', () => {
			afterEach(() => delete process.env.OTEL_PROPAGATORS);

			const propagatorFor = async (names: string, injectOutbound: boolean) => {
				process.env.OTEL_PROPAGATORS = names;
				otelSettingsService.loadSettings.mockResolvedValue({ ...enabledSettings, injectOutbound });
				await createService(otelSdk).init();
				return otelSdk.apply.mock.lastCall?.[0].propagator;
			};

			it('sends no header while the switch is off', async () => {
				const propagator = await propagatorFor('tracecontext,baggage', false);

				expect(propagator).toBe(TRACING_OFF.propagator);
			});

			it('holds back the headers it leaves out while the switch is on', async () => {
				const propagator = await propagatorFor('tracecontext', true);

				expect(propagator?.fields()).toEqual(['traceparent', 'tracestate']);
			});

			it('sends no header for none while the switch is on', async () => {
				const propagator = await propagatorFor('none', true);

				expect(propagator?.fields()).toEqual([]);
			});

			it('warns once about a name n8n does not carry, and not again on a reload', async () => {
				process.env.OTEL_PROPAGATORS = 'tracecontext,b3';
				otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
				const started = createService(otelSdk);

				await started.init();
				await started.applySavedSettings();

				const warnings = logger.warn.mock.calls.filter(([message]) =>
					message.includes('OTEL_PROPAGATORS'),
				);
				expect(warnings).toEqual([
					[expect.stringContaining('OTEL_PROPAGATORS'), { unknown: ['b3'] }],
				]);
			});
		});

		describe('when OTEL_TRACES_SAMPLER is set', () => {
			const clearSamplerEnv = () => {
				delete process.env.OTEL_TRACES_SAMPLER;
				delete process.env.OTEL_TRACES_SAMPLER_ARG;
			};
			beforeEach(clearSamplerEnv);
			afterEach(clearSamplerEnv);

			const UNKNOWN_SAMPLER =
				'Ignored the value of OTEL_TRACES_SAMPLER, because n8n does not support it. Write the sampler name in lower case. n8n uses the default sampler parentbased_traceidratio.';
			const NO_SAMPLE_RATE =
				'The sampler from OTEL_TRACES_SAMPLER does not use a sample rate, so the trace sample rate has no effect.';

			const samplerLogs = (calls: Array<[message: string, ...rest: unknown[]]>) =>
				calls.filter(([message]) => message.includes('OTEL_TRACES_SAMPLER'));

			const startWithSampler = async (value: string | undefined) => {
				if (value !== undefined) process.env.OTEL_TRACES_SAMPLER = value;
				otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
				const started = createService(otelSdk);

				await started.init();
				await started.applySavedSettings();
			};

			it('warns once about a value n8n does not support, and not again on a reload', async () => {
				await startWithSampler('jaeger_remote');

				expect(samplerLogs(logger.warn.mock.calls)).toEqual([
					[UNKNOWN_SAMPLER, { unknown: 'jaeger_remote' }],
				]);
			});

			it.each(['always_on', 'always_off', 'parentbased_always_on', 'parentbased_always_off'])(
				'logs once that the sample rate has no effect for %s',
				async (value) => {
					await startWithSampler(value);

					expect(samplerLogs(logger.info.mock.calls)).toEqual([
						[NO_SAMPLE_RATE, { sampler: value }],
					]);
					expect(samplerLogs(logger.warn.mock.calls)).toEqual([]);
				},
			);

			it.each([undefined, 'traceidratio', 'parentbased_traceidratio'])(
				'logs nothing about the sampler for %s',
				async (value) => {
					await startWithSampler(value);

					expect(samplerLogs(logger.info.mock.calls)).toEqual([]);
					expect(samplerLogs(logger.warn.mock.calls)).toEqual([]);
				},
			);

			it.each([
				{ sampler: undefined, usesSampleRate: true },
				{ sampler: 'traceidratio', usesSampleRate: true },
				{ sampler: 'always_on', usesSampleRate: false },
				{ sampler: 'parentbased_always_off', usesSampleRate: false },
			])(
				'reports samplerUsesSampleRate $usesSampleRate for the sampler $sampler',
				({ sampler, usesSampleRate }) => {
					if (sampler !== undefined) process.env.OTEL_TRACES_SAMPLER = sampler;

					expect(createService(otelSdk).samplerUsesSampleRate).toBe(usesSampleRate);
				},
			);

			it('warns once that the export ignores OTEL_TRACES_SAMPLER_ARG', async () => {
				process.env.OTEL_TRACES_SAMPLER_ARG = '0.1';

				await startWithSampler(undefined);

				expect(samplerLogs(logger.warn.mock.calls)).toEqual([
					[
						'The n8n OpenTelemetry export ignores OTEL_TRACES_SAMPLER_ARG. It takes the sample rate from N8N_OTEL_TRACES_SAMPLE_RATE or from the OpenTelemetry settings.',
						{ value: '0.1' },
					],
				]);
			});

			it('logs nothing about the sampler when the OpenTelemetry setup does not run', async () => {
				process.env.OTEL_TRACES_SAMPLER = 'jaeger_remote';
				process.env.OTEL_TRACES_SAMPLER_ARG = '0.1';
				otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);

				await createService(mock<OtelSdk>({ isRunning: false })).init();

				expect(samplerLogs(logger.info.mock.calls)).toEqual([]);
				expect(samplerLogs(logger.warn.mock.calls)).toEqual([]);
			});
		});

		it('probes the endpoint only when a save builds a new exporter', async () => {
			otelSettingsService.loadSettings
				.mockResolvedValueOnce(enabledSettings)
				.mockResolvedValueOnce({ ...enabledSettings, tracesSampleRate: 0.5 })
				.mockResolvedValueOnce(newEndpointSettings);
			await service.init();

			await service.applySavedSettings();
			await service.applySavedSettings();
			await flushPromises();

			expect(probeMock).toHaveBeenCalledTimes(2);
			expect(probeMock).toHaveBeenLastCalledWith(
				'http://new-collector:4318/v1/traces',
				expect.anything(),
			);
		});

		it('probes through the agent that the exporter uses, so a passing check means exports can pass', async () => {
			const httpAgent = mock<http.Agent>();
			getNodeAgentMock.mockReturnValue({ httpAgent, httpsAgent: mock<https.Agent>() });
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);

			await service.init();
			await flushPromises();

			expect(probeMock).toHaveBeenCalledWith(
				'http://localhost:4318/v1/traces',
				expect.objectContaining({ method: 'HEAD', agent: httpAgent }),
			);
		});
	});

	describe('exporter build failure', () => {
		const exporterFailure = () => {
			vi.mocked(OTLPTraceExporter).mockImplementationOnce(function () {
				throw new Error('exporter unavailable');
			});
		};

		it('logs once and leaves tracing off instead of failing module init', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			exporterFailure();

			await expect(service.init()).resolves.not.toThrow();

			expect(otelSdk.apply).toHaveBeenCalledWith(TRACING_OFF);
			expect(probeMock).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to start OpenTelemetry tracing, so tracing stays off',
				{ error: 'exporter unavailable' },
			);
		});

		it('leaves tracing off when a later save cannot build the exporter', async () => {
			otelSettingsService.loadSettings.mockResolvedValueOnce(enabledSettings);
			await service.init();
			otelSettingsService.loadSettings.mockResolvedValueOnce(newEndpointSettings);
			exporterFailure();

			await expect(service.applySavedSettings()).resolves.not.toThrow();

			expect(otelSdk.apply).toHaveBeenLastCalledWith(TRACING_OFF);
		});
	});

	describe('applyAfterSave', () => {
		beforeEach(() => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
		});

		it('applies the saved settings, refreshes the module settings and tells the other processes', async () => {
			await service.applyAfterSave();

			expect(otelSdk.apply).toHaveBeenCalledTimes(1);
			expect(moduleRegistry.refreshModuleSettings).toHaveBeenCalledWith('otel');
			expect(publisher.publishCommand).toHaveBeenCalledWith({ command: 'reload-otel-config' });
		});

		it('logs one warning when it cannot tell the other processes', async () => {
			publisher.publishCommand.mockRejectedValueOnce(new Error('Redis is down'));

			await service.applyAfterSave();
			await flushPromises();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to tell other processes to reload the OpenTelemetry settings',
				{ error: 'Redis is down' },
			);
		});
	});

	describe('shutdown', () => {
		it('stops waiting for the exporter flush after 5 s and logs one warning', async () => {
			const timeout = new AbortController();
			const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
			otelSdk.shutdown.mockReturnValue(new Promise(() => {}));

			const shutdown = service.shutdown();
			await flushPromises();
			timeout.abort();
			await shutdown;

			expect(timeoutSpy).toHaveBeenCalledWith(5_000);
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to cleanly shut down an OpenTelemetry exporter (its flush may have failed)',
				{ error: 'The OpenTelemetry exporter did not finish its flush within 5000 ms' },
			);
		});

		it('does not throw when called before init', async () => {
			await expect(service.shutdown()).resolves.not.toThrow();
		});

		it('logs one warning when the exporter flush fails', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			await service.init();
			otelSdk.shutdown.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9'));

			await service.shutdown();

			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to cleanly shut down an OpenTelemetry exporter (its flush may have failed)',
				{ error: 'connect ECONNREFUSED 127.0.0.1:9' },
			);
		});
	});

	describe('connectivity failure deduplication', () => {
		it('does not log a second failure for the same exporter', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			let rejectFn!: () => void;
			probeMock.mockImplementation(
				async () =>
					await new Promise<never>((_, reject) => {
						rejectFn = () => reject(new Error('ECONNREFUSED'));
					}),
			);

			await service.init();
			rejectFn();
			rejectFn();
			await flushPromises();

			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('discards a probe of the previous exporter and still logs the current failure', async () => {
			const rejectProbes: Array<(error: Error) => void> = [];
			probeMock.mockImplementation(
				async () => await new Promise<never>((_, reject) => rejectProbes.push(reject)),
			);
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			await service.init();

			otelSettingsService.loadSettings.mockResolvedValue(newEndpointSettings);
			await service.applySavedSettings();

			rejectProbes[0](new Error('ECONNREFUSED on the old endpoint'));
			await flushPromises();

			expect(logger.error).not.toHaveBeenCalled();

			rejectProbes[1](new Error('ECONNREFUSED on the new endpoint'));
			await flushPromises();

			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				{
					endpoint: 'http://new-collector:4318/v1/traces',
					error: 'ECONNREFUSED on the new endpoint',
				},
			);
		});

		it('discards a probe that fails while the service is shutting down', async () => {
			let rejectProbe!: (error: Error) => void;
			probeMock.mockImplementation(
				async () => await new Promise<never>((_, reject) => (rejectProbe = reject)),
			);
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			await service.init();

			await service.shutdown();
			rejectProbe(new Error('ECONNREFUSED on the endpoint being left'));
			await flushPromises();

			expect(logger.error).not.toHaveBeenCalled();
		});

		it('logs string errors that are not Error instances', async () => {
			otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);
			probeMock.mockRejectedValue('string-error');

			await service.init();
			await flushPromises();

			expect(logger.error).toHaveBeenCalledWith(
				'Failed to connect to OpenTelemetry OTLP endpoint during startup',
				expect.objectContaining({ error: 'string-error' }),
			);
		});
	});

	describe('sendTestTrace', () => {
		const connection: OtelConnectionParams = {
			exporterProtocol: 'http/protobuf',
			exporterEndpoint: 'https://collector.example.com',
			exporterTracingPath: '/v1/traces',
			exporterServiceName: 'n8n-prod',
			exporterHeaders: 'auth=token',
			startupConnectivityTimeoutMs: 3_000,
		};

		beforeEach(() => {
			mockExportImpl = (_spans, resultCallback) => resultCallback({});
		});

		it('returns success when the exporter reports no error', async () => {
			const result = await service.sendTestTrace(connection);

			expect(result).toEqual({ success: true });
		});

		it("returns failure with the collector's error message", async () => {
			mockExportImpl = (_spans, resultCallback) =>
				resultCallback({ error: new Error('401 Unauthorized') });

			const result = await service.sendTestTrace(connection);

			expect(result).toEqual({ success: false, error: '401 Unauthorized' });
		});

		it('strips a trailing empty resolution note from the error message', async () => {
			mockExportImpl = (_spans, resultCallback) =>
				resultCallback({
					error: new Error(
						'14 UNAVAILABLE: No connection established. Last error: Protocol error. Resolution note: ',
					),
				});

			const result = await service.sendTestTrace(connection);

			expect(result).toEqual({
				success: false,
				error: '14 UNAVAILABLE: No connection established. Last error: Protocol error.',
			});
		});

		it('keeps a resolution note that carries text', async () => {
			mockExportImpl = (_spans, resultCallback) =>
				resultCallback({
					error: new Error('14 UNAVAILABLE: … Resolution note: DNS lookup used a proxy'),
				});

			const result = await service.sendTestTrace(connection);

			expect(result).toEqual({
				success: false,
				error: '14 UNAVAILABLE: … Resolution note: DNS lookup used a proxy',
			});
		});

		it('returns failure instead of throwing when the exporter cannot be built', async () => {
			vi.mocked(OTLPTraceExporter).mockImplementationOnce(function () {
				throw new Error('Configuration: timeoutMillis is invalid');
			});

			const result = await service.sendTestTrace(connection);

			expect(result).toEqual({ success: false, error: 'Configuration: timeoutMillis is invalid' });
		});

		it('builds the exporter with the OTLP url, parsed headers and supplied timeout', async () => {
			await service.sendTestTrace(connection);

			expect(OTLPTraceExporter).toHaveBeenCalledWith({
				url: 'https://collector.example.com/v1/traces',
				headers: { auth: 'token' },
				timeoutMillis: 3_000,
				httpAgentOptions: expect.any(Function),
			});
		});

		describe('export agents', () => {
			const agents = { httpAgent: mock<http.Agent>(), httpsAgent: mock<https.Agent>() };
			let dir: string;

			const exportAgentFactory = async () => {
				await service.sendTestTrace(connection);
				return vi.mocked(OTLPTraceExporter).mock.calls[0][0]?.httpAgentOptions as AgentFactory;
			};

			const writeTempFile = async (name: string) => {
				await writeFile(join(dir, name), name);
				return join(dir, name);
			};

			beforeEach(async () => {
				getNodeAgentMock.mockReturnValue(agents);
				dir = await mkdtemp(join(tmpdir(), 'otel-tls-'));
			});

			afterEach(async () => {
				vi.unstubAllEnvs();
				await rm(dir, { recursive: true });
			});

			it('exports through the outbound transport agents, so the proxy environment variables apply', async () => {
				const agentFor = await exportAgentFactory();

				expect(await agentFor('http:')).toBe(agents.httpAgent);
				expect(await agentFor('https:')).toBe(agents.httpsAgent);
			});

			it('gives the https agent the certificate files, preferring a non-blank TRACES variable', async () => {
				vi.stubEnv('OTEL_EXPORTER_OTLP_CERTIFICATE', '/does/not/exist');
				vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE', await writeTempFile('ca'));
				vi.stubEnv('OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE', await writeTempFile('cert'));
				vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY', ' ');
				vi.stubEnv('OTEL_EXPORTER_OTLP_CLIENT_KEY', await writeTempFile('key'));

				await (await exportAgentFactory())('https:');

				expect(getNodeAgentMock).toHaveBeenCalledWith({
					keepAlive: true,
					ca: Buffer.from('ca'),
					cert: Buffer.from('cert'),
					key: Buffer.from('key'),
				});
				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('exports without a certificate file it cannot read, and logs a warning', async () => {
				vi.stubEnv('OTEL_EXPORTER_OTLP_CERTIFICATE', '/does/not/exist');

				const agent = await (await exportAgentFactory())('https:');

				expect(agent).toBe(agents.httpsAgent);
				expect(getNodeAgentMock).toHaveBeenCalledWith({
					keepAlive: true,
					ca: undefined,
					cert: undefined,
					key: undefined,
				});
				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('/does/not/exist'),
					expect.anything(),
				);
			});

			it('reads no certificate files for an http endpoint', async () => {
				vi.stubEnv('OTEL_EXPORTER_OTLP_CERTIFICATE', '/does/not/exist');

				const agent = await (await exportAgentFactory())('http:');

				expect(agent).toBe(agents.httpAgent);
				expect(getNodeAgentMock).toHaveBeenCalledWith({ keepAlive: true });
				expect(logger.warn).not.toHaveBeenCalled();
			});
		});

		it('emits a single n8n.test_trace span flagged as a test', async () => {
			await service.sendTestTrace(connection);

			expect(mockStartSpan).toHaveBeenCalledWith(OTEL_TEST_SPAN_NAME, {
				attributes: { [ATTR.IS_TEST_TRACE]: true },
			});
		});

		it('shuts down the throwaway provider and exporter when done', async () => {
			await service.sendTestTrace(connection);

			expect(mockProviderShutdown).toHaveBeenCalledTimes(1);
			expect(mockExporterShutdown).toHaveBeenCalledTimes(1);
		});

		describe('over gRPC', () => {
			const grpcConnection: OtelConnectionParams = {
				...connection,
				exporterProtocol: 'grpc',
				exporterEndpoint: 'https://collector.example.com:4317',
			};

			it('builds the gRPC exporter with the endpoint as-is, metadata and supplied timeout', async () => {
				const result = await service.sendTestTrace(grpcConnection);

				expect(OTLPGrpcTraceExporter).toHaveBeenCalledWith({
					url: 'https://collector.example.com:4317',
					metadata: expect.any(MetadataMock),
					timeoutMillis: 3_000,
				});
				expect(Object.fromEntries(metadataEntries)).toEqual({ auth: 'token' });
				expect(OTLPTraceExporter).not.toHaveBeenCalled();
				expect(result).toEqual({ success: true });
			});

			it('shuts down the throwaway provider and gRPC exporter when done', async () => {
				await service.sendTestTrace(grpcConnection);

				expect(mockProviderShutdown).toHaveBeenCalledTimes(1);
				expect(mockGrpcExporterShutdown).toHaveBeenCalledTimes(1);
				expect(mockExporterShutdown).not.toHaveBeenCalled();
			});
		});
	});
});
