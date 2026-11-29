import {
	boundPayload,
	resolveBoundedPayload,
	type BoundedPayload,
	type PayloadBlobStore,
	type PayloadRedactor,
} from '../common';

/**
 * Engine v2 oversized webhook response relay envelope (CET-1246).
 *
 * Small responses stay inline; oversized responses offload to `PayloadBlobStore`
 * after mandatory redaction so Redis Pub/Sub and live channels never carry raw
 * multi-megabyte bodies.
 */
export interface BoundedWebhookResponseEnvelope {
	readonly statusCode: number;
	readonly headers: Record<string, string>;
	readonly body: BoundedPayload<unknown>;
}

export interface BoundedWebhookRelayOptions {
	readonly inlineMaxBytes: number;
	readonly hardMaxBytes: number;
	readonly ttlSeconds?: number;
}

const DEFAULT_RELAY_OPTIONS: BoundedWebhookRelayOptions = {
	inlineMaxBytes: 1024 * 1024, // 1 MiB
	hardMaxBytes: 64 * 1024 * 1024, // 64 MiB
	ttlSeconds: 3600,
};

export async function encodeBoundedWebhookResponse(
	response: { statusCode: number; headers: Record<string, string>; body: unknown },
	redactor: PayloadRedactor,
	blobStore: PayloadBlobStore,
	options: BoundedWebhookRelayOptions = DEFAULT_RELAY_OPTIONS,
): Promise<BoundedWebhookResponseEnvelope> {
	const body = await boundPayload(response.body, redactor, blobStore, {
		inlineMaxBytes: options.inlineMaxBytes,
		hardMaxBytes: options.hardMaxBytes,
		contentType: response.headers['content-type'] ?? 'application/json',
		ttlSeconds: options.ttlSeconds,
	});

	return {
		statusCode: response.statusCode,
		headers: response.headers,
		body,
	};
}

export async function decodeBoundedWebhookResponse<T = unknown>(
	envelope: BoundedWebhookResponseEnvelope,
	blobStore: PayloadBlobStore,
): Promise<{ statusCode: number; headers: Record<string, string>; body: T }> {
	const body = await resolveBoundedPayload<T>(envelope.body as BoundedPayload<T>, blobStore);
	return {
		statusCode: envelope.statusCode,
		headers: envelope.headers,
		body,
	};
}
