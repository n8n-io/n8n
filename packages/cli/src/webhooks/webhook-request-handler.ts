import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type express from 'express';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { type IHttpRequestMethods } from 'n8n-workflow';
import { Readable } from 'stream';

import { WebhookNotFoundError } from '@/errors/response-errors/webhook-not-found.error';
import { PrometheusWebhookAndFormMetricsService } from '@/metrics/prometheus/collectors/http/webhook-and-form-metrics.service';
import * as ResponseHelper from '@/response-helper';
import type { ExpectedWebhookNodeType } from '@/webhooks/node-type-matcher';
import type {
	WebhookStaticResponse,
	WebhookResponse,
	WebhookResponseStream,
} from '@/webhooks/webhook-response';
import {
	isWebhookNoResponse,
	isWebhookStaticResponse,
	isWebhookResponse,
	isWebhookStreamResponse,
} from '@/webhooks/webhook-response';
import {
	applySandboxCSP,
	setRouteSandboxSetting,
	WebhookResponseHeaders,
	type WebhookSandboxSetting,
} from '@/webhooks/webhook-response-headers';
import type {
	IWebhookManager,
	WebhookOptionsRequest,
	WebhookRequest,
} from '@/webhooks/webhook.types';

const WEBHOOK_METHODS: IHttpRequestMethods[] = ['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT'];

/** Allowed Origins value that allows every origin. Also the value when the option is not set. */
const ALL_ORIGINS = '*';

/** Serialized value of an opaque origin, for example a sandboxed page. */
const OPAQUE_ORIGIN = 'null';

class WebhookRequestHandler {
	constructor(
		private readonly webhookManager: IWebhookManager,
		private readonly expectedNodeType?: ExpectedWebhookNodeType,
		private readonly sandboxSetting: WebhookSandboxSetting = 'webhook',
	) {}

	/**
	 * Handles an incoming webhook request. Handles CORS and delegates the
	 * request to the webhook manager to execute the webhook.
	 */
	async handleRequest(req: WebhookRequest | WebhookOptionsRequest, res: express.Response) {
		const method = req.method;

		// Set the sandbox before any writer runs, so that every response of the route has it,
		// for all status codes and content types. Only an n8n page that must keep its origin
		// replaces or removes it. Later writers follow the same setting through `res.locals`.
		setRouteSandboxSetting(res, this.sandboxSetting);
		applySandboxCSP(res);

		if (method !== 'OPTIONS' && !WEBHOOK_METHODS.includes(method)) {
			return ResponseHelper.sendErrorResponse(
				res,
				new Error(`The method ${method} is not supported.`),
			);
		}

		// Setup CORS headers only if the incoming request has an `origin` header
		if ('origin' in req.headers) {
			const corsSetupError = await this.setupCorsHeaders(req, res);
			if (corsSetupError) {
				return ResponseHelper.sendErrorResponse(res, corsSetupError);
			}
		}

		if (method === 'OPTIONS') {
			return ResponseHelper.sendSuccessResponse(res, {}, true, 204);
		}

		try {
			const response = await this.webhookManager.executeWebhook(req, res, this.expectedNodeType);

			// Modern way of responding to webhooks
			if (isWebhookResponse(response)) {
				await this.sendWebhookResponse(res, response);
			} else if (response.noWebhookResponse !== true) {
				// Legacy way of responding to webhooks. `WebhookResponse` should be used to
				// pass the response from the webhookManager. However, we still have code
				// that doesn't use that yet. We need to keep this here until all codepaths
				// return a `WebhookResponse` instead.
				// oxlint-disable-next-line typescript/no-deprecated
				await this.sendLegacyResponse(
					res,
					response.data,
					true,
					response.responseCode,
					response.headers,
				);
			}
		} catch (e) {
			const error = ensureError(e);

			const logger = Container.get(Logger);

			if (e instanceof WebhookNotFoundError) {
				logger.error(`Received request for unknown webhook: ${e.message}`);
			} else {
				logger.error(
					`Error in handling webhook request ${req.method} ${req.path}: ${error.message}`,
					{ error },
				);
			}

			return ResponseHelper.sendErrorResponse(res, error);
		}
	}

	private async sendWebhookResponse(res: express.Response, webhookResponse: WebhookResponse) {
		if (isWebhookNoResponse(webhookResponse)) {
			return;
		}

		if (isWebhookStaticResponse(webhookResponse)) {
			this.sendStaticResponse(res, webhookResponse);
			return;
		}

		if (isWebhookStreamResponse(webhookResponse)) {
			await this.sendStreamResponse(res, webhookResponse);
			return;
		}
	}

	private async sendStreamResponse(res: express.Response, webhookResponse: WebhookResponseStream) {
		const { stream, code, headers } = webhookResponse;

		await ResponseHelper.sendStreamToResponse(res, stream, () => {
			this.setResponseStatus(res, code);
			this.setResponseHeaders(res, headers);
		});
	}

	private sendStaticResponse(res: express.Response, webhookResponse: WebhookStaticResponse) {
		const { body, code, headers } = webhookResponse;

		this.setResponseStatus(res, code);
		this.setResponseHeaders(res, headers);

		if (typeof body === 'string') {
			res.send(body);
		} else {
			res.json(body);
		}
	}

	private setResponseStatus(res: express.Response, statusCode?: number) {
		if (statusCode !== undefined) {
			res.status(statusCode);
		}
	}

	private setResponseHeaders(res: express.Response, headers?: WebhookResponseHeaders) {
		headers?.applyToResponse(res);
		applySandboxCSP(res);
	}

	/**
	 * Sends a legacy response to the client, i.e. when the webhook response is not a `WebhookResponse`.
	 * @deprecated Use `sendWebhookResponse` instead.
	 */
	private async sendLegacyResponse(
		res: express.Response,
		data: any,
		raw?: boolean,
		responseCode?: number,
		responseHeader?: object,
	) {
		this.setResponseStatus(res, responseCode);
		if (responseHeader) {
			this.setResponseHeaders(res, WebhookResponseHeaders.fromObject(responseHeader));
		}

		if (data instanceof Readable) {
			await ResponseHelper.sendStreamToResponse(res, data);
			return;
		}

		if (raw === true) {
			if (typeof data === 'string') {
				res.send(data);
			} else {
				res.json(data);
			}
		} else {
			res.json({
				data,
			});
		}
	}

	private async setupCorsHeaders(
		req: WebhookRequest | WebhookOptionsRequest,
		res: express.Response,
	): Promise<Error | null> {
		const method = req.method;
		const { path } = req.params;

		if (method === 'OPTIONS' && this.webhookManager.getWebhookMethods) {
			try {
				const allowedMethods = await this.webhookManager.getWebhookMethods(path);
				res.header('Access-Control-Allow-Methods', ['OPTIONS', ...allowedMethods].join(', '));
			} catch (error) {
				return error as Error;
			}
		}

		const requestedMethod =
			method === 'OPTIONS'
				? (req.headers['access-control-request-method'] as IHttpRequestMethods)
				: method;
		if (this.webhookManager.findAccessControlOptions && requestedMethod) {
			const options = await this.webhookManager.findAccessControlOptions(path, requestedMethod);
			const allowedOrigins = options?.allowedOrigins?.trim() ?? '';

			if (allowedOrigins === '' || allowedOrigins === ALL_ORIGINS) {
				res.header('Access-Control-Allow-Origin', ALL_ORIGINS);
			} else {
				// An opaque origin serializes to `null`, so a `null` entry cannot identify a caller
				const originsList = allowedOrigins
					.split(',')
					.map((origin) => origin.trim())
					.filter((origin) => origin.length > 0 && origin !== OPAQUE_ORIGIN);
				const requestOrigin = req.headers.origin;
				const allowedOrigin =
					requestOrigin && originsList.includes(requestOrigin) ? requestOrigin : originsList[0];

				if (allowedOrigin) {
					res.header('Access-Control-Allow-Origin', allowedOrigin);
					// The value depends on the request origin, so caches must key on it
					res.vary('Origin');
				}
			}

			if (method === 'OPTIONS') {
				res.header('Access-Control-Max-Age', '300');
				const requestedHeaders = req.headers['access-control-request-headers'];
				if (requestedHeaders?.length) {
					res.header('Access-Control-Allow-Headers', requestedHeaders);
				}
			}
		}

		return null;
	}
}

function trackWebhookMetrics(
	metricsService: PrometheusWebhookAndFormMetricsService,
	req: express.Request,
	res: express.Response,
	expectedNodeType: 'form' | 'webhook',
	path: string,
): void {
	const startNs = process.hrtime.bigint();
	res.on('finish', () => {
		try {
			const durationSeconds = Number(process.hrtime.bigint() - startNs) / 1e9;
			const workflowId = (res.locals as { workflowId?: string }).workflowId ?? '';

			if (expectedNodeType === 'form') {
				// Only POST requests are form submissions; GET renders the form page.
				if (req.method === 'POST') {
					metricsService.observeFormSubmission({
						statusCode: res.statusCode,
						formPath: path,
						workflowId,
						durationSeconds,
					});
				}
			} else {
				// webhook node type
				metricsService.observeWebhookRequest({
					method: req.method,
					statusCode: res.statusCode,
					webhookPath: path,
					workflowId,
					durationSeconds,
				});
			}
		} catch {
			// intentional: metrics must never break request handling
		}
	});
}

/**
 * Creates an Express request handler for the given webhook manager.
 *
 * When `expectedNodeType` is `'webhook'` or `'form'`, metrics are automatically
 * recorded on each response: webhook requests via `observeWebhookRequest`,
 * form submissions (POST only) via `observeFormSubmission`. No metrics are
 * emitted for other node types.
 *
 * `sandboxSetting` selects the operator setting for the sandbox CSP. It defaults to the
 * form setting for form routes and to the webhook setting for all other routes.
 */
export function createWebhookHandlerFor(
	webhookManager: IWebhookManager,
	expectedNodeType?: ExpectedWebhookNodeType,
	sandboxSetting: WebhookSandboxSetting = expectedNodeType === 'form' ? 'form' : 'webhook',
): express.RequestHandler {
	const handler = new WebhookRequestHandler(webhookManager, expectedNodeType, sandboxSetting);
	const metricsService = Container.get(PrometheusWebhookAndFormMetricsService);

	return async (req, res) => {
		const webhookRequest = req as WebhookRequest | WebhookOptionsRequest;

		const { params } = webhookRequest;
		if (Array.isArray(params.path)) {
			params.path = params.path.join('/');
		}

		if (expectedNodeType === 'form' || expectedNodeType === 'webhook') {
			trackWebhookMetrics(metricsService, req, res, expectedNodeType, params.path);
		}

		await handler.handleRequest(webhookRequest, res);
	};
}
