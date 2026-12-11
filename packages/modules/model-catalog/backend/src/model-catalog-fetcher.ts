import {
	HttpResponseSizeLimitError,
	httpStatusFromError,
	OutboundHttp,
	type HttpRequestClient,
} from '@n8n/backend-network';
import { Service } from '@n8n/di';

import type { Result } from './result';

const POINTER_LIMITS = { timeoutMs: 5_000, maxBytes: 1024 };

/** About ten times the size of the catalog today, so that growth needs no n8n release. */
const CATALOG_LIMITS = { timeoutMs: 30_000, maxBytes: 16 * 1024 * 1024 };

/** Gets the published files as text. Never throws: a failure is a short reason for the log. */
@Service()
export class ModelCatalogFetcher {
	private readonly http: HttpRequestClient;

	constructor(outboundHttp: OutboundHttp) {
		this.http = outboundHttp.requests();
	}

	async fetchPointer(baseUrl: string): Promise<Result<string>> {
		return await this.fetchText(baseUrl, 'v1/current', POINTER_LIMITS);
	}

	/** `revision` must come from a validated pointer: it becomes part of the URL path. */
	async fetchCatalog(baseUrl: string, revision: string): Promise<Result<string>> {
		return await this.fetchText(baseUrl, `v1/revisions/${revision}/catalog.json`, CATALOG_LIMITS);
	}

	private async fetchText(
		baseUrl: string,
		path: string,
		limits: { timeoutMs: number; maxBytes: number },
	): Promise<Result<string>> {
		// `timeout` only limits a quiet socket. The signal also ends a body that arrives too slowly.
		const deadline = AbortSignal.timeout(limits.timeoutMs);
		try {
			const body = await this.http.request<unknown>({
				method: 'GET',
				url: new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString(),
				headers: { Accept: 'application/json' },
				encoding: 'text',
				timeout: limits.timeoutMs,
				abortSignal: deadline,
				maxResponseBodyBytes: limits.maxBytes,
				disableFollowRedirect: true,
			});
			if (typeof body !== 'string') return { ok: false, reason: `${path}: the body is not text` };
			return { ok: true, value: body };
		} catch (error) {
			return { ok: false, reason: `${path}: ${reasonOf(error, deadline)}` };
		}
	}
}

function reasonOf(error: unknown, deadline: AbortSignal): string {
	if (deadline.aborted) return 'timed out';
	if (error instanceof HttpResponseSizeLimitError) return 'the response is too large';
	const status = httpStatusFromError(error);
	if (status !== undefined) return `HTTP ${status}`;
	if (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		typeof error.code === 'string'
	) {
		return error.code;
	}
	return 'the request failed';
}
