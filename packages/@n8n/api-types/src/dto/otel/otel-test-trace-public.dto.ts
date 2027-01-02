import { z } from 'zod';

import {
	otelTestTraceRequestFieldDocs,
	otelTestTraceRequestDocs,
	otelTestTraceResultFieldDocs,
	otelTestTraceResultDocs,
} from './otel-test-trace-public.openapi';
import { TestOtelTraceDto } from './test-otel-trace.dto';
import { Z } from '../../zod-class';

const connectionFields = TestOtelTraceDto.schema.shape;

export class OtelTestTraceRequestPublicDto extends Z.class(
	{
		exporterProtocol: connectionFields.exporterProtocol.meta(
			otelTestTraceRequestFieldDocs.exporterProtocol,
		),
		exporterEndpoint: connectionFields.exporterEndpoint.meta(
			otelTestTraceRequestFieldDocs.exporterEndpoint,
		),
		exporterTracingPath: connectionFields.exporterTracingPath.meta(
			otelTestTraceRequestFieldDocs.exporterTracingPath,
		),
		exporterServiceName: connectionFields.exporterServiceName.meta(
			otelTestTraceRequestFieldDocs.exporterServiceName,
		),
		exporterHeaders: connectionFields.exporterHeaders.meta(
			otelTestTraceRequestFieldDocs.exporterHeaders,
		),
		startupConnectivityTimeoutMs: connectionFields.startupConnectivityTimeoutMs.meta(
			otelTestTraceRequestFieldDocs.startupConnectivityTimeoutMs,
		),
	},
	{ strict: true },
) {
	static schema = super.schema.meta(otelTestTraceRequestDocs);
}

export class OtelTestTraceResultPublicDto extends Z.class(
	{
		success: z.boolean().meta(otelTestTraceResultFieldDocs.success),
		error: z.string().optional().meta(otelTestTraceResultFieldDocs.error),
	},
	{ strict: true },
) {
	static schema = super.schema.meta(otelTestTraceResultDocs);
}
