import '../../openapi-extend';

import type { ZodOpenAPIMetadata } from '@asteasolutions/zod-to-openapi';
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
import { Z } from '../../zod-class';

const logStreamingEventTypesPublicSchema = z
	.object({
		data: z.array(z.string()).openapi(logStreamingEventTypesFieldDocs.data),
	})
	.openapi({ additionalProperties: false });

export class LogStreamingEventTypesPublicDto extends Z.class(
	logStreamingEventTypesPublicSchema.shape,
) {
	static schema = logStreamingEventTypesPublicSchema;
}

export class LogStreamingTestResultPublicDto extends Z.class(
	{ success: z.boolean().openapi(logStreamingTestResultFieldDocs.success) },
	{ strict: true },
) {}

// Only the fields the log streaming UI exposes. Credentials and auth settings stay out, so a
// read never returns them.

// These schemas come from n8n-workflow, which can load before `openapi-extend` patches zod. zod 4
// gives a schema its methods when it is created, so an earlier schema has no `.openapi()`. The
// clone is created here, after the patch.
const withDocs = <T extends z.ZodType>(schema: T, metadata: ZodOpenAPIMetadata): T =>
	schema.clone().openapi(metadata);

const commonDocs = logStreamingDestinationCommonFieldDocs;
const baseShape = MessageEventBusDestinationOptionsSchema.shape;
const circuitBreakerShape = circuitBreakerSchema.unwrap().shape;

const publicCircuitBreakerSchema = z
	.object({
		maxFailures: withDocs(
			circuitBreakerShape.maxFailures,
			logStreamingCircuitBreakerFieldDocs.maxFailures,
		),
		failureWindow: withDocs(
			circuitBreakerShape.failureWindow,
			logStreamingCircuitBreakerFieldDocs.failureWindow,
		),
	})
	.optional()
	.openapi(commonDocs.circuitBreaker);

const publicCommonShape = {
	label: withDocs(baseShape.label, commonDocs.label),
	enabled: withDocs(baseShape.enabled, commonDocs.enabled),
	subscribedEvents: withDocs(baseShape.subscribedEvents, commonDocs.subscribedEvents),
	anonymizeAuditMessages: withDocs(
		baseShape.anonymizeAuditMessages,
		commonDocs.anonymizeAuditMessages,
	),
	circuitBreaker: publicCircuitBreakerSchema,
};

const webhookShape = MessageEventBusDestinationWebhookOptionsSchema.shape;
const webhookDocs = logStreamingWebhookFieldDocs;
const optionsDocs = logStreamingWebhookOptionsFieldDocs;
const webhookOptionsShape = webhookParameterOptionsSchema.unwrap().shape;
const redirectShape = webhookOptionsShape.redirect.unwrap().shape.redirect.shape;
const proxyShape = webhookOptionsShape.proxy.unwrap().shape.proxy.shape;
const socketShape = webhookOptionsShape.socket.unwrap().shape;

const publicWebhookOptionsSchema = z
	.object({
		timeout: withDocs(webhookOptionsShape.timeout, optionsDocs.timeout),
		allowUnauthorizedCerts: withDocs(
			webhookOptionsShape.allowUnauthorizedCerts,
			optionsDocs.allowUnauthorizedCerts,
		),
		queryParameterArrays: withDocs(
			webhookOptionsShape.queryParameterArrays,
			optionsDocs.queryParameterArrays,
		),
		redirect: z
			.object({
				redirect: z.object({
					followRedirects: withDocs(redirectShape.followRedirects, optionsDocs.followRedirects),
					maxRedirects: withDocs(redirectShape.maxRedirects, optionsDocs.maxRedirects),
				}),
			})
			.optional()
			.openapi(optionsDocs.redirect),
		proxy: z
			.object({
				proxy: z.object({
					protocol: withDocs(proxyShape.protocol, optionsDocs.protocol),
					host: withDocs(proxyShape.host, optionsDocs.host),
					port: withDocs(proxyShape.port, optionsDocs.port),
				}),
			})
			.optional()
			.openapi(optionsDocs.proxy),
		socket: z
			.object({
				keepAlive: withDocs(socketShape.keepAlive, optionsDocs.keepAlive),
				maxSockets: withDocs(socketShape.maxSockets, optionsDocs.maxSockets),
				maxFreeSockets: withDocs(socketShape.maxFreeSockets, optionsDocs.maxFreeSockets),
			})
			.optional()
			.openapi(optionsDocs.socket),
	})
	.optional()
	.openapi(webhookDocs.options);

const parameterShape = webhookShape.headerParameters.unwrap().shape.parameters.element.shape;
const publicParameterListSchema = z
	.object({
		parameters: z.array(
			z.object({
				name: withDocs(parameterShape.name, logStreamingParameterFieldDocs.name),
				value: withDocs(parameterShape.value, logStreamingParameterFieldDocs.value),
			}),
		),
	})
	.optional()
	.openapi(logStreamingParameterListDocs);

const publicWebhookSchema = z.object({
	...publicCommonShape,
	type: z.literal('webhook').openapi(webhookDocs.type),
	url: withDocs(webhookShape.url, webhookDocs.url),
	method: withDocs(webhookShape.method, webhookDocs.method),
	sendHeaders: withDocs(webhookShape.sendHeaders, webhookDocs.sendHeaders),
	specifyHeaders: withDocs(webhookShape.specifyHeaders, webhookDocs.specifyHeaders),
	headerParameters: publicParameterListSchema,
	jsonHeaders: withDocs(webhookShape.jsonHeaders, webhookDocs.jsonHeaders),
	sendQuery: withDocs(webhookShape.sendQuery, webhookDocs.sendQuery),
	specifyQuery: withDocs(webhookShape.specifyQuery, webhookDocs.specifyQuery),
	queryParameters: publicParameterListSchema,
	jsonQuery: withDocs(webhookShape.jsonQuery, webhookDocs.jsonQuery),
	options: publicWebhookOptionsSchema,
});

const syslogShape = MessageEventBusDestinationSyslogOptionsSchema.shape;
const syslogDocs = logStreamingSyslogFieldDocs;

const publicSyslogSchema = z.object({
	...publicCommonShape,
	type: z.literal('syslog').openapi(syslogDocs.type),
	host: withDocs(syslogShape.host, syslogDocs.host),
	port: withDocs(syslogShape.port, syslogDocs.port),
	protocol: withDocs(syslogShape.protocol, syslogDocs.protocol),
	facility: withDocs(syslogShape.facility, syslogDocs.facility),
	app_name: withDocs(syslogShape.app_name, syslogDocs.app_name),
	tlsCa: withDocs(syslogShape.tlsCa, syslogDocs.tlsCa),
});

const sentryShape = MessageEventBusDestinationSentryOptionsSchema.shape;
const sentryDocs = logStreamingSentryFieldDocs;

const publicSentrySchema = z.object({
	...publicCommonShape,
	type: z.literal('sentry').openapi(sentryDocs.type),
	dsn: withDocs(sentryShape.dsn, sentryDocs.dsn),
});

const idSchema = z.string().openapi(commonDocs.id);

const readOnlyIdSchema = readOnlyPublicSchema(logStreamingDestinationRequestReadOnlyFieldDocs.id);

// Responses carry stored destinations, which can predate the stricter host checks.
export const logStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [
<<<<<<< HEAD
		publicWebhookSchema.extend({
			id: idSchema,
			url: storedDestinationHostSchemas.url.openapi(webhookDocs.url),
		}),
		publicSyslogSchema.extend({
			id: idSchema,
			host: storedDestinationHostSchemas.host.openapi(syslogDocs.host),
		}),
		publicSentrySchema.extend({
			id: idSchema,
			dsn: storedDestinationHostSchemas.url.openapi(sentryDocs.dsn),
		}),
=======
		publicWebhookSchema
			.extend({
				id: idSchema,
				url: withDocs(storedDestinationHostSchemas.url, webhookDocs.url),
			})
			.openapi('LogStreamingWebhookDestination'),
		publicSyslogSchema
			.extend({
				id: idSchema,
				host: withDocs(storedDestinationHostSchemas.host, syslogDocs.host),
			})
			.openapi('LogStreamingSyslogDestination'),
		publicSentrySchema
			.extend({
				id: idSchema,
				dsn: withDocs(storedDestinationHostSchemas.url, sentryDocs.dsn),
			})
			.openapi('LogStreamingSentryDestination'),
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
	])
	.openapi(logStreamingDestinationDocs);
const createLogStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [
		publicWebhookSchema.extend({ id: readOnlyIdSchema }),
		publicSyslogSchema.extend({ id: readOnlyIdSchema }),
		publicSentrySchema.extend({ id: readOnlyIdSchema }),
	])
	.openapi(logStreamingDestinationDocs);
const updateLogStreamingDestinationPublicSchema = z
	.discriminatedUnion('type', [publicWebhookSchema, publicSyslogSchema, publicSentrySchema])
	.openapi(logStreamingDestinationDocs);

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

	static safeParse(data: unknown) {
		return logStreamingDestinationPublicSchema.safeParse(data);
	}

	static parse(data: unknown): LogStreamingDestinationPublic {
		return logStreamingDestinationPublicSchema.parse(data);
	}
}

export type CreateLogStreamingDestinationPublicDto = CreateLogStreamingDestinationPublic;
export const CreateLogStreamingDestinationPublicDto = class {
	static schema = createLogStreamingDestinationPublicSchema;

	static safeParse(data: unknown) {
		return createLogStreamingDestinationPublicSchema.safeParse(data);
	}

	static parse(data: unknown): CreateLogStreamingDestinationPublic {
		return createLogStreamingDestinationPublicSchema.parse(data);
	}
};

export type UpdateLogStreamingDestinationPublicDto = UpdateLogStreamingDestinationPublic;
export const UpdateLogStreamingDestinationPublicDto = class {
	static schema = updateLogStreamingDestinationPublicSchema;

	static safeParse(data: unknown) {
		return updateLogStreamingDestinationPublicSchema.safeParse(data);
	}

	static parse(data: unknown): UpdateLogStreamingDestinationPublic {
		return updateLogStreamingDestinationPublicSchema.parse(data);
	}
};

const logStreamingDestinationListPublicSchema = z
	.object({
		data: z
			.array(logStreamingDestinationPublicSchema)
			.openapi(logStreamingDestinationListFieldDocs.data),
	})
	.openapi({ additionalProperties: false });

export class LogStreamingDestinationListPublicDto extends Z.class(
	logStreamingDestinationListPublicSchema.shape,
) {
	static schema = logStreamingDestinationListPublicSchema;
}
