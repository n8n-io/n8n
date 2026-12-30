import {
	circuitBreakerSchema,
	MessageEventBusDestinationOptionsSchema,
	MessageEventBusDestinationSentryOptionsSchema,
	MessageEventBusDestinationSyslogOptionsSchema,
	MessageEventBusDestinationWebhookOptionsSchema,
	storedDestinationHostSchemas,
	webhookParameterOptionsSchema,
} from 'n8n-workflow';
import { z } from 'zod';

import {
	logStreamingCircuitBreakerFieldDocs,
	logStreamingDestinationCommonFieldDocs,
	logStreamingDestinationDocs,
	logStreamingDestinationListFieldDocs,
	logStreamingDestinationRequestReadOnlyFieldDocs,
	logStreamingEventTypesFieldDocs,
	logStreamingParameterFieldDocs,
	logStreamingParameterListDocs,
	logStreamingSentryFieldDocs,
	logStreamingSyslogFieldDocs,
	logStreamingTestResultFieldDocs,
	logStreamingWebhookFieldDocs,
	logStreamingWebhookOptionsFieldDocs,
} from './log-streaming-public.openapi';
import { readOnlyPublicSchema } from '../../schemas/read-only-public.schema';
import { Z, type DtoParseParams } from '../../zod-class';

const logStreamingEventTypesPublicSchema = z
	.object({
		data: z.array(z.string()).meta(logStreamingEventTypesFieldDocs.data),
	})
	.meta({ additionalProperties: false });

export class LogStreamingEventTypesPublicDto extends Z.class(
	logStreamingEventTypesPublicSchema.shape,
) {
	static schema = logStreamingEventTypesPublicSchema;
}

export class LogStreamingTestResultPublicDto extends Z.class(
	{ success: z.boolean().meta(logStreamingTestResultFieldDocs.success) },
	{ strict: true },
) {}

// Only the fields the log streaming UI exposes. Credentials and auth settings stay out, so a
// read never returns them.

const commonDocs = logStreamingDestinationCommonFieldDocs;
const baseShape = MessageEventBusDestinationOptionsSchema.shape;
const circuitBreakerShape = circuitBreakerSchema.unwrap().shape;

const publicCircuitBreakerSchema = z
	.object({
		maxFailures: circuitBreakerShape.maxFailures.meta(
			logStreamingCircuitBreakerFieldDocs.maxFailures,
		),
		failureWindow: circuitBreakerShape.failureWindow.meta(
			logStreamingCircuitBreakerFieldDocs.failureWindow,
		),
	})
	.optional()
	.meta(commonDocs.circuitBreaker);

const publicCommonShape = {
	label: baseShape.label.meta(commonDocs.label),
	enabled: baseShape.enabled.meta(commonDocs.enabled),
	subscribedEvents: baseShape.subscribedEvents.meta(commonDocs.subscribedEvents),
	anonymizeAuditMessages: baseShape.anonymizeAuditMessages.meta(commonDocs.anonymizeAuditMessages),
	circuitBreaker: publicCircuitBreakerSchema,
};

const webhookShape = MessageEventBusDestinationWebhookOptionsSchema.shape;
const knownOrAnyString = (values: [string, ...string[]]) =>
	z.union([z.enum(values), z.string()]).optional();
const webhookDocs = logStreamingWebhookFieldDocs;
const optionsDocs = logStreamingWebhookOptionsFieldDocs;
const webhookOptionsShape = webhookParameterOptionsSchema.unwrap().shape;
const redirectShape = webhookOptionsShape.redirect.unwrap().shape.redirect.shape;
const proxyShape = webhookOptionsShape.proxy.unwrap().shape.proxy.shape;
const socketShape = webhookOptionsShape.socket.unwrap().shape;

const publicWebhookOptionsSchema = z
	.object({
		timeout: webhookOptionsShape.timeout.meta(optionsDocs.timeout),
		allowUnauthorizedCerts: webhookOptionsShape.allowUnauthorizedCerts.meta(
			optionsDocs.allowUnauthorizedCerts,
		),
		queryParameterArrays: webhookOptionsShape.queryParameterArrays.meta(
			optionsDocs.queryParameterArrays,
		),
		redirect: z
			.object({
				redirect: z.object({
					followRedirects: redirectShape.followRedirects.meta(optionsDocs.followRedirects),
					maxRedirects: redirectShape.maxRedirects.meta(optionsDocs.maxRedirects),
				}),
			})
			.optional()
			.meta(optionsDocs.redirect),
		proxy: z
			.object({
				proxy: z.object({
					protocol: proxyShape.protocol.meta(optionsDocs.protocol),
					host: proxyShape.host.meta(optionsDocs.host),
					port: proxyShape.port.meta(optionsDocs.port),
				}),
			})
			.optional()
			.meta(optionsDocs.proxy),
		socket: z
			.object({
				keepAlive: socketShape.keepAlive.meta(optionsDocs.keepAlive),
				maxSockets: socketShape.maxSockets.meta(optionsDocs.maxSockets),
				maxFreeSockets: socketShape.maxFreeSockets.meta(optionsDocs.maxFreeSockets),
			})
			.optional()
			.meta(optionsDocs.socket),
	})
	.optional()
	.meta(webhookDocs.options);

const parameterShape = webhookShape.headerParameters.unwrap().shape.parameters.element.shape;
const publicParameterListSchema = z
	.object({
		parameters: z.array(
			z.object({
				name: parameterShape.name.meta(logStreamingParameterFieldDocs.name),
				value: parameterShape.value.meta(logStreamingParameterFieldDocs.value),
			}),
		),
	})
	.optional()
	.meta(logStreamingParameterListDocs);

const publicWebhookSchema = z.object({
	...publicCommonShape,
	type: z.literal('webhook').meta(webhookDocs.type),
	url: webhookShape.url.meta(webhookDocs.url),
	method: knownOrAnyString(['GET', 'POST', 'PUT']).meta(webhookDocs.method),
	sendHeaders: webhookShape.sendHeaders.meta(webhookDocs.sendHeaders),
	specifyHeaders: knownOrAnyString(['keypair', 'json']).meta(webhookDocs.specifyHeaders),
	headerParameters: publicParameterListSchema,
	jsonHeaders: webhookShape.jsonHeaders.meta(webhookDocs.jsonHeaders),
	sendQuery: webhookShape.sendQuery.meta(webhookDocs.sendQuery),
	specifyQuery: knownOrAnyString(['keypair', 'json']).meta(webhookDocs.specifyQuery),
	queryParameters: publicParameterListSchema,
	jsonQuery: webhookShape.jsonQuery.meta(webhookDocs.jsonQuery),
	options: publicWebhookOptionsSchema,
});

const syslogShape = MessageEventBusDestinationSyslogOptionsSchema.shape;
const syslogDocs = logStreamingSyslogFieldDocs;

const publicSyslogSchema = z.object({
	...publicCommonShape,
	type: z.literal('syslog').meta(syslogDocs.type),
	host: syslogShape.host.meta(syslogDocs.host),
	port: syslogShape.port.meta(syslogDocs.port),
	protocol: syslogShape.protocol.meta(syslogDocs.protocol),
	facility: syslogShape.facility.meta(syslogDocs.facility),
	app_name: syslogShape.app_name.meta(syslogDocs.app_name),
	tlsCa: syslogShape.tlsCa.meta(syslogDocs.tlsCa),
});

const sentryShape = MessageEventBusDestinationSentryOptionsSchema.shape;
const sentryDocs = logStreamingSentryFieldDocs;

const publicSentrySchema = z.object({
	...publicCommonShape,
	type: z.literal('sentry').meta(sentryDocs.type),
	dsn: sentryShape.dsn.meta(sentryDocs.dsn),
});

const idSchema = z.string().meta(commonDocs.id);

const readOnlyIdSchema = readOnlyPublicSchema(logStreamingDestinationRequestReadOnlyFieldDocs.id);

// Responses carry stored destinations, which can predate the stricter host checks.
export const logStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [
		publicWebhookSchema
			.extend({
				id: idSchema,
				url: storedDestinationHostSchemas.url.meta(webhookDocs.url),
			})
			.meta({ id: 'LogStreamingWebhookDestination' }),
		publicSyslogSchema
			.extend({
				id: idSchema,
				host: storedDestinationHostSchemas.host.meta(syslogDocs.host),
			})
			.meta({ id: 'LogStreamingSyslogDestination' }),
		publicSentrySchema
			.extend({
				id: idSchema,
				dsn: storedDestinationHostSchemas.url.meta(sentryDocs.dsn),
			})
			.meta({ id: 'LogStreamingSentryDestination' }),
	])
	.meta(logStreamingDestinationDocs);
const createLogStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [
		publicWebhookSchema
			.extend({ id: readOnlyIdSchema })
			.meta({ id: 'CreateLogStreamingWebhookDestination' }),
		publicSyslogSchema
			.extend({ id: readOnlyIdSchema })
			.meta({ id: 'CreateLogStreamingSyslogDestination' }),
		publicSentrySchema
			.extend({ id: readOnlyIdSchema })
			.meta({ id: 'CreateLogStreamingSentryDestination' }),
	])
	.meta(logStreamingDestinationDocs);
const updateLogStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [
		publicWebhookSchema.meta({ id: 'UpdateLogStreamingWebhookDestination' }),
		publicSyslogSchema.meta({ id: 'UpdateLogStreamingSyslogDestination' }),
		publicSentrySchema.meta({ id: 'UpdateLogStreamingSentryDestination' }),
	])
	.meta(logStreamingDestinationDocs);

export type LogStreamingDestinationPublic = z.infer<typeof logStreamingDestinationPublicSchema>;
export type CreateLogStreamingDestinationPublic = z.infer<
	typeof createLogStreamingDestinationPublicSchema
>;
export type UpdateLogStreamingDestinationPublic = z.infer<
	typeof updateLogStreamingDestinationPublicSchema
>;
export type LogStreamingDestinationPublicType = LogStreamingDestinationPublic['type'];

export class LogStreamingDestinationPublicDto {
	static schema = logStreamingDestinationPublicSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return logStreamingDestinationPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown): LogStreamingDestinationPublic {
		return logStreamingDestinationPublicSchema.parse(data);
	}
}

export type CreateLogStreamingDestinationPublicDto = CreateLogStreamingDestinationPublic;
export const CreateLogStreamingDestinationPublicDto = class {
	static schema = createLogStreamingDestinationPublicSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return createLogStreamingDestinationPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown): CreateLogStreamingDestinationPublic {
		return createLogStreamingDestinationPublicSchema.parse(data);
	}
};

export type UpdateLogStreamingDestinationPublicDto = UpdateLogStreamingDestinationPublic;
export const UpdateLogStreamingDestinationPublicDto = class {
	static schema = updateLogStreamingDestinationPublicSchema;

	static safeParse(data: unknown, params?: DtoParseParams) {
		return updateLogStreamingDestinationPublicSchema.safeParse(data, params);
	}

	static parse(data: unknown): UpdateLogStreamingDestinationPublic {
		return updateLogStreamingDestinationPublicSchema.parse(data);
	}
};

const logStreamingDestinationListPublicSchema = z
	.object({
		data: z
			.array(logStreamingDestinationPublicSchema)
			.meta(logStreamingDestinationListFieldDocs.data),
	})
	.meta({ additionalProperties: false });

export class LogStreamingDestinationListPublicDto extends Z.class(
	logStreamingDestinationListPublicSchema.shape,
) {
	static schema = logStreamingDestinationListPublicSchema;
}
