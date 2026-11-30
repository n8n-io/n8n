import {
	boundPayload,
	PayloadTooLargeError,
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
 * multi-megabyte bodies. Sensitive headers are redacted and header count/size
 * are bounded before relay.
 */
export interface BoundedWebhookResponseEnvelope {
	readonly statusCode: number;
	readonly headers: Record<string, string>;
	readonly body: BoundedPayload<unknown>;
}

export interface BoundedWebhookRelayOptions {
	readonly inlineMaxBytes?: number;
	readonly hardMaxBytes?: number;
	readonly ttlSeconds?: number;
	readonly maxHeaderCount?: number;
	readonly maxHeaderBytes?: number;
}

const DEFAULT_RELAY_OPTIONS: BoundedWebhookRelayOptions = {
	inlineMaxBytes: 1024 * 1024, // 1 MiB
	hardMaxBytes: 64 * 1024 * 1024, // 64 MiB
	ttlSeconds: 3600,
	maxHeaderCount: 100,
	maxHeaderBytes: 32 * 1024, // 32 KiB
};

const SENSITIVE_HEADER_NAMES = new Set([
	'authorization',
	'proxy-authorization',
	'cookie',
	'set-cookie',
	'x-api-key',
	'x-auth-token',
	'x-n8n-api-key',
	'api-key',
	'x-access-token',
	'x-refresh-token',
]);

function findHeaderCaseInsensitive(
	headers: Record<string, string>,
	targetName: string,
): string | undefined {
	const needle = targetName.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === needle) {
			return value;
		}
	}
	return undefined;
}

function normalizeHeaderValue(
	value: string | readonly string[] | number | undefined,
): string | undefined {
	if (value === undefined) return undefined;
	if (Array.isArray(value)) {
		return value.map((item) => String(item)).join(', ');
	}
	return typeof value === 'string' ? value : String(value);
}

function sanitizeAndBoundHeaders(
	headers: Record<string, string | readonly string[] | number | undefined>,
	redactor: PayloadRedactor,
	maxHeaderCount: number,
	maxHeaderBytes: number,
): Record<string, string> {
	if (!Number.isFinite(maxHeaderCount) || maxHeaderCount < 0) {
		throw new RangeError(`Invalid maxHeaderCount: ${maxHeaderCount}`);
	}
	if (!Number.isFinite(maxHeaderBytes) || maxHeaderBytes < 0) {
		throw new RangeError(`Invalid maxHeaderBytes: ${maxHeaderBytes}`);
	}

	const entries = Object.entries(headers).filter(([, value]) => value !== undefined);
	if (entries.length > maxHeaderCount) {
		throw new PayloadTooLargeError(entries.length, maxHeaderCount);
	}

	let totalBytes = 0;
	const redactedHeaders: Record<string, string> = {};

	for (const [key, rawValue] of entries) {
		const isSensitive = SENSITIVE_HEADER_NAMES.has(key.toLowerCase());
		let safeValue: string;
		if (isSensitive) {
			safeValue = '[REDACTED]';
		} else if (Array.isArray(rawValue)) {
			safeValue = rawValue.map((item) => String(redactor.redact(String(item)))).join(', ');
		} else {
			const normalized = normalizeHeaderValue(rawValue) ?? '';
			const redacted = redactor.redact(normalized);
			safeValue = typeof redacted === 'string' ? redacted : String(redacted);
		}
		totalBytes += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(safeValue, 'utf8') + 4;
		if (totalBytes > maxHeaderBytes) {
			throw new PayloadTooLargeError(totalBytes, maxHeaderBytes);
		}
		redactedHeaders[key] = safeValue;
	}

	return redactedHeaders;
}

export async function encodeBoundedWebhookResponse(
	response: {
		statusCode: number;
		headers: Record<string, string | readonly string[] | number | undefined>;
		body: unknown;
	},
	redactor: PayloadRedactor,
	blobStore: PayloadBlobStore,
	options: BoundedWebhookRelayOptions = DEFAULT_RELAY_OPTIONS,
): Promise<BoundedWebhookResponseEnvelope> {
	const maxHeaderCount = options.maxHeaderCount ?? DEFAULT_RELAY_OPTIONS.maxHeaderCount ?? 100;
	const maxHeaderBytes =
		options.maxHeaderBytes ?? DEFAULT_RELAY_OPTIONS.maxHeaderBytes ?? 32 * 1024;
	const inlineMaxBytes =
		options.inlineMaxBytes ?? DEFAULT_RELAY_OPTIONS.inlineMaxBytes ?? 1024 * 1024;
	const hardMaxBytes =
		options.hardMaxBytes ?? DEFAULT_RELAY_OPTIONS.hardMaxBytes ?? 64 * 1024 * 1024;
	const safeHeaders = sanitizeAndBoundHeaders(
		response.headers,
		redactor,
		maxHeaderCount,
		maxHeaderBytes,
	);
	const contentType = findHeaderCaseInsensitive(safeHeaders, 'content-type') ?? 'application/json';

	const body = await boundPayload(response.body, redactor, blobStore, {
		inlineMaxBytes,
		hardMaxBytes,
		contentType,
		ttlSeconds: options.ttlSeconds,
	});

	return {
		statusCode: response.statusCode,
		headers: safeHeaders,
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
