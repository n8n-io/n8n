/**
 * HttpStatus - Shared HTTP status code extraction and safe error payloads
 *
 * n8n helpers and underlying HTTP libraries surface status codes in different
 * shapes (statusCode, httpCode as string or number, response.status(Code)).
 * All status extraction must go through extractHttpStatusCode so retry and
 * error handling agree on the same value.
 */

import type { JsonObject } from 'n8n-workflow';
import { safeRegex } from 'n8n-workflow';
import { sanitizeErrorMessage } from './SecurityUtils';

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function errorChain(error: unknown): Array<Record<string, unknown>> {
	const chain: Array<Record<string, unknown>> = [];
	// n8n's NodeError keeps an Error under cause and a plain error object
	// under errorResponse, and a wrapper can carry a generic cause next to the
	// HTTP response under errorResponse, so both links are followed. Depth
	// first, cause before errorResponse, so a chain of causes is read in the
	// same order as before; bounded at 8 errors and safe against cycles.
	const pending = [record(error)];
	while (pending.length && chain.length < 8) {
		const current = pending.pop();
		if (!current || chain.includes(current)) continue;
		chain.push(current);
		pending.push(record(current.errorResponse), record(current.cause));
	}
	return chain;
}

/**
 * Extract an HTTP status code from any error shape.
 *
 * Checks, in order: statusCode, httpCode (NodeApiError stores it as string),
 * httpStatusCode (this package's extended errors), response.statusCode,
 * response.status and status, then the same fields along a bounded cause chain.
 * Only complete, valid HTTP codes (100–599) are accepted.
 */
export function extractHttpStatusCode(error: unknown): number | undefined {
	for (const err of errorChain(error)) {
		const response = record(err.response);
		for (const candidate of [
			err.statusCode,
			err.httpCode,
			err.httpStatusCode,
			response?.statusCode,
			response?.status,
			err.status,
		]) {
			const parsed =
				typeof candidate === 'string' && /^\d{3}$/.test(candidate) ? Number(candidate) : candidate;
			if (
				typeof parsed === 'number' &&
				Number.isInteger(parsed) &&
				parsed >= 100 &&
				parsed <= 599
			) {
				return parsed;
			}
		}
	}

	return undefined;
}

function errorText(value: unknown): string | undefined {
	const text = typeof value === 'string' ? value : record(value)?.value;
	return typeof text === 'string' && text.length ? sanitizeErrorMessage(text) : undefined;
}

/** One message of a SAP error container */
export interface ISapErrorMessage {
	code: string;
	message: string;
	severity: string | null;
	target: string | null;
}

const MAX_SAP_MESSAGES = 50;

// SAP sends the V4 severity as an annotation, 1 success to 4 error
const NUMERIC_SEVERITY: Record<string, string> = {
	'1': 'success',
	'2': 'info',
	'3': 'warning',
	'4': 'error',
};

function severityOf(entry: Record<string, unknown>): string | null {
	if (typeof entry.severity === 'string' && /^\w{1,20}$/.test(entry.severity))
		return entry.severity.toLowerCase();
	// The entries of the V4 sap-messages header carry it without annotation
	if (typeof entry.numericSeverity === 'number' || typeof entry.numericSeverity === 'string')
		return NUMERIC_SEVERITY[String(entry.numericSeverity)] ?? null;
	const annotation = Object.keys(entry).find(
		(key) => key.startsWith('@') && key.endsWith('numericSeverity'),
	);
	return annotation ? (NUMERIC_SEVERITY[String(entry[annotation])] ?? null) : null;
}

function sapMessage(value: unknown): ISapErrorMessage | undefined {
	const entry = record(value);
	const message = errorText(entry?.message);
	if (!entry || !message) return undefined;
	const code =
		typeof entry.code === 'string' || typeof entry.code === 'number'
			? sanitizeErrorMessage(String(entry.code))
			: '';
	const target = typeof entry.target === 'string' ? sanitizeErrorMessage(entry.target) : null;
	return { code, message, severity: severityOf(entry), target };
}

/**
 * All messages of an OData error container: the main message first, then V2
 * innererror.errordetails and V4 details, without repetitions (same code and
 * text). SAP V2 repeats the main message as first detail; its severity and
 * target then apply to the main message.
 */
function sapMessageList(container: Record<string, unknown>): ISapErrorMessage[] | undefined {
	const details = [
		...(Array.isArray(record(container.innererror)?.errordetails)
			? (record(container.innererror)!.errordetails as unknown[])
			: []),
		...(Array.isArray(container.details) ? container.details : []),
	]
		.map(sapMessage)
		.filter((entry): entry is ISapErrorMessage => entry !== undefined);
	const same = (a: ISapErrorMessage, b: ISapErrorMessage) =>
		a.code === b.code && a.message === b.message;
	const list: ISapErrorMessage[] = [];
	const main = sapMessage(container);
	if (main) {
		const repeated = details.find((detail) => same(detail, main));
		list.push(
			repeated
				? {
						...main,
						severity: repeated.severity ?? main.severity ?? 'error',
						target: repeated.target,
					}
				: { ...main, severity: main.severity ?? 'error' },
		);
	}
	for (const detail of details) {
		if (!list.some((entry) => same(entry, detail))) list.push(detail);
	}
	return list.length ? list.slice(0, MAX_SAP_MESSAGES) : undefined;
}

/**
 * Messages of the sap-message or sap-messages response header of a
 * successful write. SAP Gateway V2 answers for example a PATCH with 204 and
 * sap-message, a JSON object {code, message, severity, target, details:[…]}
 * in the shape of the error container. OData V4 sends sap-messages, plural,
 * a JSON array of {code, message, numericSeverity, target}. Parsed as JSON
 * first; a URL-encoded header is decoded once when that fails. Same element
 * shape and order as the error list; a missing severity stays null (these
 * are warnings and infos, not errors).
 */
export function sapMessagesFromHeader(
	headers: Record<string, unknown> | undefined,
): ISapErrorMessage[] | undefined {
	if (!headers) return undefined;
	const entry = Object.entries(headers).find(([name]) =>
		['sap-message', 'sap-messages'].includes(name.toLowerCase()),
	);
	const raw = Array.isArray(entry?.[1]) ? entry?.[1][0] : entry?.[1];
	if (typeof raw !== 'string' || !raw.trim()) return undefined;
	let parsed: unknown;
	for (const text of [raw, decodeOnce(raw)]) {
		if (text === undefined) continue;
		try {
			parsed = JSON.parse(text);
		} catch {
			continue;
		}
		if (Array.isArray(parsed) || record(parsed)) break;
	}
	const container = record(parsed);
	// The V4 array holds the messages; the V2 object its main message and details
	const entries: unknown[] = Array.isArray(parsed)
		? parsed
		: container
			? [container, ...(Array.isArray(container.details) ? container.details : [])]
			: [];
	const same = (a: ISapErrorMessage, b: ISapErrorMessage) =>
		a.code === b.code && a.message === b.message;
	const list: ISapErrorMessage[] = [];
	for (const value of entries) {
		const message = sapMessage(value);
		// SAP sends target: "" when a message has no target; the item says null
		const normalized = message && { ...message, target: message.target || null };
		if (normalized && !list.some((known) => same(known, normalized))) list.push(normalized);
	}
	return list.length ? list.slice(0, MAX_SAP_MESSAGES) : undefined;
}

function decodeOnce(text: string): string | undefined {
	try {
		return decodeURIComponent(text);
	} catch {
		return undefined;
	}
}

/** Longest plain-text diagnostic kept from a 403 body, after masking */
const MAX_PLAIN_TEXT_LENGTH = 300;
/** Server texts that name a CSRF rejection (SAP Gateway, ICF) */
const CSRF_REJECTION_TEXT = /csrf (token )?validation failed|csrf token (is )?(missing|invalid)/i;

/**
 * OData error document in XML, any namespace prefix: SAP Gateway answers in
 * XML where the request asked for it, as $metadata does, e.g. 403 "No
 * service found for namespace ..." for a wrong or inactive service
 */
const XML_ERROR_ROOT = /^\s*(?:<\?xml[^>]*\?>\s*)?<(?:[\w.-]+:)?error\b/;
const XML_ERROR_CODE = /<(?:[\w.-]+:)?code>([^<]*)<\//;
/**
 * Searched through safeRegex: with many <message openings and no closing >
 * the search rescans the rest of the text for each of them
 */
const XML_ERROR_MESSAGE = '<(?:[\\w.-]+:)?message\\b[^>]*>([^<]*)<\\/';
const XML_ENTITIES: Record<string, string> = {
	lt: '<',
	gt: '>',
	amp: '&',
	quot: '"',
	apos: "'",
};

/** Text content of an XML element with the five predefined entities decoded */
function xmlText(text: string | undefined): string | undefined {
	return text?.replace(/&(lt|gt|amp|quot|apos);/g, (_, name: string) => XML_ENTITIES[name]).trim();
}

/**
 * Message of an XML error document. Undefined when the search hits the
 * safeRegex time limit: the error then keeps its status without the SAP
 * text, instead of failing with the regex timeout
 */
function xmlErrorMessage(body: string): string | undefined {
	try {
		return safeRegex.exec(XML_ERROR_MESSAGE, body)?.[1];
	} catch {
		return undefined;
	}
}

/** A one-line plain-text body without markup or control characters, masked
 * first and bounded afterwards so that masking sees the whole text */
function plainTextDiagnostic(body: string): string | undefined {
	const text = body.trim();
	if (!text || text.length > 4000 || /[<>]/.test(text)) return undefined;
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return undefined;
	}
	const masked = sanitizeErrorMessage(text, MAX_PLAIN_TEXT_LENGTH);
	return masked.length ? masked : undefined;
}

/** Internal transport failure. Never retain the original cause, request config,
 * cookies or arbitrary response body: those can contain credentials. The one
 * exception is a one-line plain-text 403 body (see plainTextDiagnostic). */
export class NormalizedHttpError extends Error {
	declare statusCode?: number;
	declare networkCode?: string;
	declare description?: string;
	csrfRequired = false;
	/** Reason the CSRF token fetch for this write failed, set on a final 403 */
	declare csrfFetchFailure?: string;
	/** The token fetch succeeded but the service issued no token, set on a final 403 */
	declare csrfTokenMissing?: boolean;
	/** Recognized CSRF rejection text of a plain-text 403 body */
	declare csrfRejection?: string;
	/** A write the service rejected for CSRF reasons, set on a final 403 */
	declare csrfRejected?: boolean;
	declare sapErrorCode?: string;
	declare sapMessage?: string;
	declare sapErrorType?: string;
	/** All messages of the SAP error container, main message first */
	declare sapMessages?: ISapErrorMessage[];

	declare upstreamMessage?: string;

	declare upstreamErrorCode?: string;
}

/** Normalize NodeApiError, Axios and legacy helper errors at the request boundary.
 * Retain only the status, CSRF marker and sanitized SAP/API Management diagnostic
 * fields needed by retry and final error handling. Also accepts n8n versions
 * without cause. Unknown response bodies are deliberately not serialized. */
export function normalizeHttpError(error: unknown): NormalizedHttpError {
	if (error instanceof NormalizedHttpError) return error;
	const chain = errorChain(error);
	const result = new NormalizedHttpError(
		errorText(chain[0]?.message) ?? errorText(error) ?? 'Unknown error',
	);
	result.statusCode = extractHttpStatusCode(error);
	for (const err of chain) {
		result.description ??= errorText(err.description);
		const networkCode = [err.networkCode, err.code, err.httpCode].find(
			(value) => typeof value === 'string' && /^E[A-Z][A-Z0-9_]+$/.test(value),
		);
		result.networkCode ??= networkCode as string | undefined;
		const response = record(err.response);
		const headers = record(response?.headers) ?? record(err.headers);
		if (headers) {
			for (const [name, value] of Object.entries(headers)) {
				if (
					name.toLowerCase() === 'x-csrf-token' &&
					typeof value === 'string' &&
					value.trim().toLowerCase() === 'required'
				) {
					result.csrfRequired = true;
				}
			}
		}
		const bodies = [record(err.context)?.data, response?.data, response?.body, err.error];
		for (const body of bodies) {
			let parsed = body;
			if (typeof body === 'string') {
				try {
					parsed = JSON.parse(body);
				} catch {
					// An XML error document: its code and message, as from JSON
					if (XML_ERROR_ROOT.test(body)) {
						result.sapErrorCode ??= errorText(xmlText(XML_ERROR_CODE.exec(body)?.[1]));
						result.sapMessage ??= errorText(xmlText(xmlErrorMessage(body)));
						continue;
					}
					// A 403 with a one-line plain-text body is a gateway diagnostic
					// such as the CSRF rejection; it is masked, bounded and
					// never markup. Other raw bodies are still dropped.
					if (result.statusCode === 403) {
						const text = plainTextDiagnostic(body);
						if (text) {
							result.upstreamMessage ??= text;
							if (CSRF_REJECTION_TEXT.test(text)) result.csrfRejection ??= text;
						}
					}
					continue;
				}
			}
			const payload = record(parsed);
			const sap = record(payload?.error) ?? payload;
			result.sapErrorCode ??= errorText(sap?.code);
			result.sapMessage ??= errorText(sap?.message);
			result.sapErrorType ??= errorText(record(sap?.innererror)?.type);
			const container = record(payload?.error);
			if (container) result.sapMessages ??= sapMessageList(container);
			// SAP API Management uses a separate fault envelope. Keep its code
			// distinct from SAP/OData codes so it cannot trigger BAPI handling.
			const fault = record(payload?.fault);
			const faultMessage = fault?.faultstring;
			const faultCode = record(fault?.detail)?.errorcode;
			if (typeof faultMessage === 'string' && faultMessage.trim()) {
				result.upstreamMessage ??= errorText(faultMessage.trim());
			}
			if (typeof faultCode === 'string' && faultCode.trim()) {
				result.upstreamErrorCode ??= errorText(faultCode.trim());
			}
		}
	}
	return result;
}

const SAFE_ERROR_FIELDS = [
	'message',
	'description',
	'httpCode',
	'statusCode',
	'httpStatusCode',
	'code',
	'sapErrorCode',
] as const;

/**
 * Reduce an error to a whitelisted payload safe for NodeApiError.
 *
 * Raw errors from HTTP helpers carry the full request config including auth
 * headers and credentials — spreading them into a thrown error would leak
 * secrets into logs and the UI.
 */
export function toSafeErrorPayload(error: unknown): JsonObject {
	const payload: JsonObject = {};
	if (error === null || typeof error !== 'object') {
		return payload;
	}

	const err = error as Record<string, unknown>;
	for (const field of SAFE_ERROR_FIELDS) {
		const value = err[field];
		if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
			payload[field] = value;
		}
	}

	return payload;
}
