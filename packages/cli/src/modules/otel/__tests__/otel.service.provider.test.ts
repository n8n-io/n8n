import type { UpdateOtelSettingsDto } from '@n8n/api-types';
import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { TracingSourcesConfig } from '@n8n/config';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	context,
	type Context,
	diag,
	metrics,
	propagation,
	ROOT_CONTEXT,
	trace,
	TraceFlags,
} from '@opentelemetry/api';
import { isTracingSuppressed } from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import { withExecutionIdentity } from '../execution-identity';
import { OtelConfigureHook } from '../otel-configure-hook';
import { OtelExporterFactory } from '../otel-exporter.factory';
import { OtelSettingsController } from '../otel-settings.controller';
import type { OtelSettingsService } from '../otel-settings.service';
import type { OtelConfig } from '../otel.config';
import { ATTR } from '../otel.constants';
import { OtelService } from '../otel.service';

import { N8N_VERSION } from '@/constants';
import type { ExternalHooks } from '@/external-hooks';
import type { InternalSentryTraces } from '@/observability/internal-sentry-traces.service';
import { OtelSdk } from '@/observability/otel-sdk';
import type { Publisher } from '@n8n/backend-services';

const {
	exportedSpans,
	urlsWithFailingFlush,
	urlsWithHeldExports,
	heldExports,
	exportsInsideSuppressTracing,
} = vi.hoisted(() => ({
	exportedSpans: [] as { url: string; span: ReadableSpan }[],
	urlsWithFailingFlush: new Set<string>(),
	urlsWithHeldExports: new Set<string>(),
	heldExports: [] as (() => void)[],
	exportsInsideSuppressTracing: [] as boolean[],
}));

vi.mock('@opentelemetry/exporter-trace-otlp-proto', () => ({
	OTLPTraceExporter: vi.fn().mockImplementation(function ({ url }: { url: string }) {
		const pendingExports: Promise<void>[] = [];
		return {
			export: (spans: ReadableSpan[], resultCallback: (result: { code: number }) => void) => {
				exportsInsideSuppressTracing.push(isTracingSuppressed(context.active()));
				const finish = () => {
					exportedSpans.push(...spans.map((span) => ({ url, span })));
					resultCallback({ code: 0 });
				};
				if (!urlsWithHeldExports.has(url)) return finish();

				pendingExports.push(
					new Promise((resolve) =>
						heldExports.push(() => {
							finish();
							resolve();
						}),
					),
				);
			},
			shutdown: async () => {
				await Promise.all(pendingExports);
				if (urlsWithFailingFlush.has(url)) throw new Error('ECONNREFUSED');
			},
			forceFlush: async () => {},
		};
	}),
}));

vi.mock('@opentelemetry/sdk-trace-base', async (importActual) => {
	const actual = await importActual<typeof import('@opentelemetry/sdk-trace-base')>();
	return { ...actual, BatchSpanProcessor: actual.SimpleSpanProcessor };
});

const enabledSettings: OtelConfig = {
	enabled: true,
	exporterProtocol: 'http/protobuf',
	exporterEndpoint: 'http://collector-a:4318',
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

const COLLECTOR_A = 'http://collector-a:4318/v1/traces';
const COLLECTOR_B = 'http://collector-b:4318/v1/traces';

async function exportedAfterFlush() {
	await new Promise<void>((resolve) => setImmediate(resolve));
	return exportedSpans;
}

function releaseHeldExports() {
	for (const release of heldExports.splice(0)) release();
}

function startWorkflowSpan(parent?: Context) {
	return trace.getTracer('n8n-workflow').startSpan('workflow.execute', {}, parent);
}

const REMOTE_PARENT = { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331' };

function remoteParentContext(sampled: boolean) {
	return trace.setSpanContext(ROOT_CONTEXT, {
		...REMOTE_PARENT,
		traceFlags: sampled ? TraceFlags.SAMPLED : TraceFlags.NONE,
		isRemote: true,
	});
}

describe('OtelService on the startup OTel setup', () => {
	const outboundHttp = mock<OutboundHttp>();
	let otelSettingsService: ReturnType<typeof mock<OtelSettingsService>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let service: OtelService;
	let createService: () => OtelService;
	let publisher: ReturnType<typeof mock<Publisher>>;
	let externalHooks: ReturnType<typeof mock<ExternalHooks>>;
	let configureHook: OtelConfigureHook;

	beforeEach(() => {
		delete process.env.OTEL_TRACES_SAMPLER;
		delete process.env.OTEL_TRACES_SAMPLER_ARG;
		process.env.OTEL_NODE_RESOURCE_DETECTORS = 'env';
		process.env.OTEL_RESOURCE_ATTRIBUTES = 'deployment.environment=repro,service.version=from-env';
		process.env.OTEL_SERVICE_NAME = 'from-otel-env';
		exportedSpans.length = 0;
		exportsInsideSuppressTracing.length = 0;
		urlsWithFailingFlush.clear();
		urlsWithHeldExports.clear();
		heldExports.length = 0;
		logger = mock<Logger>();
		otelSettingsService = mock<OtelSettingsService>();
		otelSettingsService.loadSettings.mockResolvedValue(enabledSettings);

		const otelSdk = new OtelSdk(
			mock<Logger>(),
			mock<TracingSourcesConfig>({
				daytonaTracingEnabled: false,
				microsoftAgent365TracingEnabled: false,
				microsoftAgent365ExportEnabled: false,
			}),
			mock<InternalSentryTraces>({ createProviders: () => new Map() }),
		);
		otelSdk.start();
		publisher = mock<Publisher>();
		publisher.publishCommand.mockResolvedValue();
		externalHooks = mock<ExternalHooks>();
		configureHook = new OtelConfigureHook(logger);
		const exporterFactory = new OtelExporterFactory(logger, outboundHttp);
		vi.spyOn(exporterFactory, 'probeEndpoint').mockResolvedValue();
		createService = () =>
			new OtelService(
				otelSettingsService,
				mock<InstanceSettings>({ instanceId: 'inst-1', instanceType: 'main' }),
				logger,
				exporterFactory,
				otelSdk,
				mock<ModuleRegistry>(),
				publisher,
				externalHooks,
				configureHook,
			);
		service = createService();
	});

	afterEach(async () => {
		releaseHeldExports();
		await service.shutdown();
		trace.disable();
		context.disable();
		propagation.disable();
		metrics.disable();
		diag.disable();
		delete process.env.OTEL_NODE_RESOURCE_DETECTORS;
		delete process.env.OTEL_RESOURCE_ATTRIBUTES;
		delete process.env.OTEL_SERVICE_NAME;
		delete process.env.OTEL_TRACES_SAMPLER;
	});

	it.each([
		{ parentSampled: undefined, tracesSampleRate: 1, isRecording: true },
		{ parentSampled: false, tracesSampleRate: 1, isRecording: false },
		{ parentSampled: true, tracesSampleRate: 0, isRecording: true },
	])(
		'samples as 2.47 does with parentSampled=$parentSampled at sample rate $tracesSampleRate',
		async ({ parentSampled, tracesSampleRate, isRecording }) => {
			otelSettingsService.loadSettings.mockResolvedValue({ ...enabledSettings, tracesSampleRate });
			await service.init();
			const parent =
				parentSampled === undefined ? ROOT_CONTEXT : remoteParentContext(parentSampled);

			const span = startWorkflowSpan(parent);

			expect(span.isRecording()).toBe(isRecording);
		},
	);

	it.each(['always_on', 'traceidratio'])(
		'exports a span under a parent that is not sampled when OTEL_TRACES_SAMPLER is %s',
		async (sampler) => {
			process.env.OTEL_TRACES_SAMPLER = sampler;
			service = createService();
			await service.init();

			startWorkflowSpan(remoteParentContext(false)).end();

			const [exported] = await exportedAfterFlush();
			expect(exported.span.parentSpanContext?.spanId).toBe(REMOTE_PARENT.spanId);
			expect(exported.span.spanContext().traceId).toBe(REMOTE_PARENT.traceId);
		},
	);

	it('keeps the sampler from OTEL_TRACES_SAMPLER when a save changes the sample rate', async () => {
		process.env.OTEL_TRACES_SAMPLER = 'traceidratio';
		service = createService();
		await service.init();

		expect(startWorkflowSpan(remoteParentContext(false)).isRecording()).toBe(true);

		otelSettingsService.loadSettings.mockResolvedValue({ ...enabledSettings, tracesSampleRate: 0 });
		await service.applySavedSettings();

		expect(startWorkflowSpan(remoteParentContext(true)).isRecording()).toBe(false);
	});

	it('exports workflow spans with the saved settings, keeps the startup resource attributes and lets the n8n attributes win', async () => {
		await service.init();

		startWorkflowSpan().end();

		const [exported] = await exportedAfterFlush();
		expect(exported.url).toBe(COLLECTOR_A);
		expect(exported.span.resource.attributes).toMatchObject({
			'deployment.environment': 'repro',
			'telemetry.sdk.language': 'nodejs',
			[ATTR.OTEL_SERVICE_NAME]: 'n8n',
			[ATTR.OTEL_SERVICE_VERSION]: N8N_VERSION,
			[ATTR.INSTANCE_ID]: 'inst-1',
			[ATTR.INSTANCE_ROLE]: 'main',
		});
		expect(externalHooks.run).toHaveBeenCalledExactlyOnceWith('otel.configure', [
			configureHook.api,
		]);
		expect(configureHook.buildOutboundBaggage({ [ATTR.PROJECT_ID]: 'p1' })).toEqual({});
	});

	it('exports every span field unchanged apart from the resource', async () => {
		await service.init();

		const span = startWorkflowSpan();
		span.setAttribute('n8n.workflow.id', 'wf-1');
		span.addEvent('started');
		Object.assign(span, { fieldFromANewerSdk: 'kept' });
		span.end();

		const [{ span: exportedSpan }] = await exportedAfterFlush();
		expect(exportedSpan).toMatchObject({
			name: 'workflow.execute',
			attributes: { 'n8n.workflow.id': 'wf-1' },
			events: [expect.objectContaining({ name: 'started' })],
			ended: true,
			instrumentationScope: expect.objectContaining({ name: 'n8n-workflow' }),
			fieldFromANewerSdk: 'kept',
		});
		expect(exportedSpan.spanContext()).toEqual(span.spanContext());
		expect(exportedSpan.duration).toEqual((span as unknown as ReadableSpan).duration);
		expect(exportedSpan.resource.attributes[ATTR.INSTANCE_ID]).toBe('inst-1');
	});

	it('applies a saved service name without a restart', async () => {
		await service.init();
		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			exporterServiceName: 'n8n-renamed',
		});

		await service.applySavedSettings();
		startWorkflowSpan().end();

		const [exported] = await exportedAfterFlush();
		expect(exported.span.resource.attributes[ATTR.OTEL_SERVICE_NAME]).toBe('n8n-renamed');
	});

	it('sends each span only to the endpoint that was saved when the span ended', async () => {
		await service.init();
		startWorkflowSpan().end();
		await exportedAfterFlush();

		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			exporterEndpoint: 'http://collector-b:4318',
		});
		await service.applySavedSettings();
		startWorkflowSpan().end();

		expect((await exportedAfterFlush()).map(({ url }) => url)).toEqual([
			'http://collector-a:4318/v1/traces',
			'http://collector-b:4318/v1/traces',
		]);
	});

	it('saves new settings and publishes the reload when the old exporter fails to flush', async () => {
		await service.init();
		urlsWithFailingFlush.add('http://collector-a:4318/v1/traces');
		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			exporterEndpoint: 'http://collector-b:4318',
		});
		const controller = new OtelSettingsController(otelSettingsService, service);

		await controller.updateSettings(
			mock<AuthenticatedRequest>(),
			mock<Response>(),
			mock<UpdateOtelSettingsDto>(),
		);
		startWorkflowSpan().end();

		expect(publisher.publishCommand).toHaveBeenCalledWith({ command: 'reload-otel-config' });
		expect((await exportedAfterFlush()).map(({ url }) => url)).toEqual([
			'http://collector-b:4318/v1/traces',
		]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to cleanly shut down an OpenTelemetry exporter (its flush may have failed)',
			{ error: 'ECONNREFUSED' },
		);
	});

	it('finishes a save while the old exporter still flushes, then logs one warning when that flush fails', async () => {
		await service.init();
		urlsWithHeldExports.add(COLLECTOR_A);
		urlsWithFailingFlush.add(COLLECTOR_A);
		startWorkflowSpan().end();
		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			exporterEndpoint: 'http://collector-b:4318',
		});

		await service.applySavedSettings();
		startWorkflowSpan().end();

		expect((await exportedAfterFlush()).map(({ url }) => url)).toEqual([COLLECTOR_B]);
		expect(logger.warn).not.toHaveBeenCalled();

		releaseHeldExports();
		await exportedAfterFlush();

		expect(logger.warn).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to cleanly shut down an OpenTelemetry exporter (its flush may have failed)',
			{ error: 'ECONNREFUSED' },
		);
	});

	it('waits for background flushes before shutdown finishes', async () => {
		await service.init();
		urlsWithHeldExports.add(COLLECTOR_A);
		startWorkflowSpan().end();
		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			exporterEndpoint: 'http://collector-b:4318',
		});
		await service.applySavedSettings();
		let isShutDown = false;

		const shutdown = service.shutdown().then(() => (isShutDown = true));
		await exportedAfterFlush();
		expect(isShutDown).toBe(false);

		releaseHeldExports();
		await shutdown;
		expect(exportedSpans.map(({ url }) => url)).toEqual([COLLECTOR_A]);
	});

	it('keeps the exporter when a save changes only the sample rate', async () => {
		await service.init();
		urlsWithHeldExports.add(COLLECTOR_A);
		startWorkflowSpan().end();
		vi.mocked(OTLPTraceExporter).mockClear();
		otelSettingsService.loadSettings.mockResolvedValue({
			...enabledSettings,
			tracesSampleRate: 0.5,
		});

		await service.applySavedSettings();
		releaseHeldExports();

		expect((await exportedAfterFlush()).map(({ url }) => url)).toEqual([COLLECTOR_A]);
		expect(OTLPTraceExporter).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('turns tracing on and off through saves without a restart', async () => {
		const endSpanAndInjectHeaders = () => {
			const span = startWorkflowSpan();
			const headers: Record<string, string> = {};
			propagation.inject(trace.setSpan(ROOT_CONTEXT, span), headers);
			span.end();
			return headers;
		};
		const saveSettings = async (settings: OtelConfig) => {
			otelSettingsService.loadSettings.mockResolvedValueOnce(settings);
			await service.applySavedSettings();
		};

		otelSettingsService.loadSettings.mockResolvedValueOnce(disabledSettings);
		await service.init();
		expect(endSpanAndInjectHeaders()).toEqual({});
		expect(await exportedAfterFlush()).toHaveLength(0);

		await saveSettings(enabledSettings);
		endSpanAndInjectHeaders();
		expect(await exportedAfterFlush()).toHaveLength(1);

		await saveSettings(disabledSettings);
		expect(endSpanAndInjectHeaders()).toEqual({});
		expect(await exportedAfterFlush()).toHaveLength(1);

		await saveSettings(enabledSettings);
		endSpanAndInjectHeaders();
		expect(await exportedAfterFlush()).toHaveLength(2);
	});

	it('sends nothing at a sample rate of 0', async () => {
		otelSettingsService.loadSettings.mockResolvedValue({ ...enabledSettings, tracesSampleRate: 0 });
		await service.init();

		startWorkflowSpan().end();

		expect(await exportedAfterFlush()).toEqual([]);
	});

	it.each([
		{ injectOutbound: false, headerNames: [] },
		{ injectOutbound: true, headerNames: ['traceparent'] },
	])(
		'injects only $headerNames from a library, never baggage, when injectOutbound is $injectOutbound',
		async ({ injectOutbound, headerNames }) => {
			otelSettingsService.loadSettings.mockResolvedValue({ ...enabledSettings, injectOutbound });
			await service.init();

			const headers: Record<string, string> = {};
			propagation.inject(trace.setSpan(ROOT_CONTEXT, startWorkflowSpan()), headers);

			expect(Object.keys(headers)).toEqual(headerNames);
		},
	);

	it('adds the execution identity of an n8n context to exported spans', async () => {
		await service.init();

		const identity = { [ATTR.EXECUTION_ID]: 'exec-1', [ATTR.WORKFLOW_ID]: 'wf-1' };
		trace
			.getTracer('n8n-workflow')
			.startSpan('node.execute', {}, withExecutionIdentity(ROOT_CONTEXT, identity))
			.end();

		const [exported] = await exportedAfterFlush();
		expect(exported.span.attributes).toMatchObject(identity);
	});

	it('adds the resource attributes of the otel.configure hook to matching spans and lets the n8n attributes win', async () => {
		configureHook.api.registerResourceAttributeMapper((attrs): Record<string, string> => {
			const projectId = attrs[ATTR.PROJECT_ID];
			if (typeof projectId !== 'string') return {};
			return { 'project.id': projectId, [ATTR.OTEL_SERVICE_NAME]: 'from-hook' };
		});
		await service.init();

		trace
			.getTracer('n8n-workflow')
			.startSpan('node.execute', { attributes: { [ATTR.PROJECT_ID]: 'p1' } })
			.end();
		startWorkflowSpan().end();

		const [withProject, withoutProject] = await exportedAfterFlush();
		expect(withProject.span.resource.attributes).toMatchObject({
			'project.id': 'p1',
			[ATTR.OTEL_SERVICE_NAME]: 'n8n',
			[ATTR.INSTANCE_ID]: 'inst-1',
		});
		expect(withoutProject.span.resource.attributes['project.id']).toBeUndefined();
		expect(withoutProject.span.resource.attributes[ATTR.OTEL_SERVICE_NAME]).toBe('n8n');
	});

	it('lets a dangerous override of the otel.configure hook win over the n8n values, except for n8n.* keys, and warns once for each key', async () => {
		configureHook.api.dangerouslyOverrideResourceAttributes((attrs) => ({
			[ATTR.OTEL_SERVICE_NAME]: `n8n-${String(attrs[ATTR.PROJECT_ID])}`,
			'agent.seen.by.resource.override': String(attrs['gen_ai.agent.id']),
			[ATTR.INSTANCE_ID]: 'forged',
		}));
		configureHook.api.dangerouslyOverrideSpanAttributes(() => ({
			'gen_ai.agent.id': 'from-hook',
			[ATTR.PROJECT_ID]: 'forged',
		}));
		await service.init();

		for (const projectId of ['p1', 'p2']) {
			trace
				.getTracer('n8n-workflow')
				.startSpan('node.execute', {
					attributes: { 'gen_ai.agent.id': 'node-1', [ATTR.PROJECT_ID]: projectId },
				})
				.end();
		}

		const [first, second] = await exportedAfterFlush();
		expect(first.span.resource.attributes).toMatchObject({
			[ATTR.OTEL_SERVICE_NAME]: 'n8n-p1',
			'agent.seen.by.resource.override': 'node-1',
			[ATTR.INSTANCE_ID]: 'inst-1',
		});
		expect(first.span.attributes).toMatchObject({
			'gen_ai.agent.id': 'from-hook',
			[ATTR.PROJECT_ID]: 'p1',
		});
		expect(second.span.resource.attributes[ATTR.OTEL_SERVICE_NAME]).toBe('n8n-p2');
		expect(logger.warn.mock.calls.map(([message]) => message).sort()).toEqual([
			'An otel.configure hook sets the resource attribute "agent.seen.by.resource.override" with a dangerous override.',
			`An otel.configure hook sets the resource attribute "${ATTR.OTEL_SERVICE_NAME}" with a dangerous override.`,
			'An otel.configure hook sets the span attribute "gen_ai.agent.id" with a dangerous override.',
			`Ignored the resource attribute "${ATTR.INSTANCE_ID}" from an otel.configure override, because n8n reserves the n8n. prefix.`,
			`Ignored the span attribute "${ATTR.PROJECT_ID}" from an otel.configure override, because n8n reserves the n8n. prefix.`,
		]);
	});

	it.each([
		{ register: 'registerResourceAttributeMapper', label: 'resource attribute' },
		{ register: 'dangerouslyOverrideResourceAttributes', label: 'resource attribute override' },
		{ register: 'dangerouslyOverrideSpanAttributes', label: 'span attribute override' },
	] as const)(
		'keeps exporting the span as n8n set it and warns once when a $label mapper throws',
		async ({ register, label }) => {
			configureHook.api[register](() => {
				throw new Error('boom');
			});
			await service.init();

			startWorkflowSpan().end();
			startWorkflowSpan().end();

			const [exported] = await exportedAfterFlush();
			expect(exported.span.resource.attributes[ATTR.OTEL_SERVICE_NAME]).toBe('n8n');
			expect(exported.span.name).toBe('workflow.execute');
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(`OpenTelemetry ${label} mapper failed`, {
				error: 'boom',
			});
		},
	);

	it('builds outbound baggage from the otel.configure hook and keeps only string values', async () => {
		configureHook.api.registerOutboundBaggageMapper((attrs) => ({
			'project.id': String(attrs[ATTR.PROJECT_ID]),
			count: 1 as unknown as string,
		}));
		configureHook.api.registerOutboundBaggageMapper((async () => ({ tenant: 'async' })) as never);
		await service.init();

		expect(configureHook.buildOutboundBaggage({ [ATTR.PROJECT_ID]: 'p1' })).toEqual({
			'project.id': 'p1',
		});
		expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
			'OpenTelemetry outbound baggage mapper failed',
			{ error: 'An OpenTelemetry mapper must be synchronous' },
		);
	});

	it('runs the OTLP export with OpenTelemetry tracing suppressed, so Sentry skips it', async () => {
		await service.init();

		startWorkflowSpan().end();
		await exportedAfterFlush();

		expect(exportsInsideSuppressTracing).toEqual([true]);
	});
});
