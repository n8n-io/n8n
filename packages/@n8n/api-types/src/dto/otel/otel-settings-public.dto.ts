import { z } from 'zod';

import {
	otelSettingsPublicDescription,
	otelSettingsPublicFieldDocs as docs,
} from './otel-settings-public.openapi';
import { OTLP_PROTOCOLS, UpdateOtelSettingsDto } from './update-otel-settings.dto';
import { Z } from '../../zod-class';

export class OtelSettingsPublicDto extends Z.class(
	{
		enabled: z.boolean().meta(docs.enabled),
		exporterProtocol: z.string().meta({ ...docs.exporterProtocol, enum: [...OTLP_PROTOCOLS] }),
		exporterEndpoint: z.string().meta(docs.exporterEndpoint),
		exporterTracingPath: z.string().meta(docs.exporterTracingPath),
		exporterServiceName: z.string().meta(docs.exporterServiceName),
		exporterHeaders: z.string().meta(docs.exporterHeaders),
		tracesSampleRate: z.number().meta(docs.tracesSampleRate),
		startupConnectivityTimeoutMs: z.number().meta(docs.startupConnectivityTimeoutMs),
		includeNodeSpans: z.boolean().meta(docs.includeNodeSpans),
		emitWorkflowStartSpan: z.boolean().meta(docs.emitWorkflowStartSpan),
		emitNodeStartSpan: z.boolean().meta(docs.emitNodeStartSpan),
		injectOutbound: z.boolean().meta(docs.injectOutbound),
		productionExecutionsOnly: z.boolean().meta(docs.productionExecutionsOnly),
	},
	{ strict: true },
) {
	static schema = super.schema.meta({ description: otelSettingsPublicDescription });
}

const fields = UpdateOtelSettingsDto.schema.shape;

export class UpdateOtelSettingsPublicDto extends Z.class(
	{
		enabled: fields.enabled.meta(docs.enabled),
		exporterProtocol: fields.exporterProtocol.meta(docs.exporterProtocol),
		exporterEndpoint: fields.exporterEndpoint.meta(docs.exporterEndpoint),
		exporterTracingPath: fields.exporterTracingPath.meta(docs.exporterTracingPath),
		exporterServiceName: fields.exporterServiceName.meta(docs.exporterServiceName),
		exporterHeaders: fields.exporterHeaders.meta(docs.exporterHeaders),
		tracesSampleRate: fields.tracesSampleRate.meta(docs.tracesSampleRate),
		startupConnectivityTimeoutMs: fields.startupConnectivityTimeoutMs.meta(
			docs.startupConnectivityTimeoutMs,
		),
		includeNodeSpans: fields.includeNodeSpans.meta(docs.includeNodeSpans),
		emitWorkflowStartSpan: fields.emitWorkflowStartSpan.meta(docs.emitWorkflowStartSpan),
		emitNodeStartSpan: fields.emitNodeStartSpan.meta(docs.emitNodeStartSpan),
		injectOutbound: fields.injectOutbound.meta(docs.injectOutbound),
		productionExecutionsOnly: fields.productionExecutionsOnly.meta(docs.productionExecutionsOnly),
	},
	{ strict: true },
) {
	static schema = super.schema.meta({ description: otelSettingsPublicDescription });
}

export class OtelSettingsQueryPublicDto extends Z.class({}, { strict: true }) {}
