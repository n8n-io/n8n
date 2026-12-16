import type { Plugin } from 'vue';
import { AxiosError } from 'axios';
import { NO_NETWORK_ERROR_CODE, ResponseError } from '@n8n/rest-api-client';
import * as Sentry from '@sentry/vue';
import { getAndParseConfigFromMetaTag } from '@n8n/stores/metaTagConfig';
import { isRecord } from '@n8n/utils/is-record';
import { SUPPORTED_PII_CATEGORIES } from '@n8n/utils/redaction/pii-patterns';
import { DEFAULT_PLACEHOLDER, redactDeep, redactText } from '@n8n/utils/redaction/redact-text';
import type { RedactionOptions } from '@n8n/utils/redaction/redact-text';
import { ALWAYS_SENSITIVE_HEADERS } from '@n8n/utils/redaction/sensitive-headers';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';

const SENTRY_MAX_VALUE_LENGTH = 500;
const SENTRY_MAX_BREADCRUMBS = 30;
const MAX_TEXT_REDACTION_INPUT_LENGTH = 2_000;
const RELATIVE_URL_ORIGIN = 'https://n8n.invalid';

const BROWSER_EXTENSION_DENY_URLS = [
	/^chrome-extension:\/\//i,
	/^moz-extension:\/\//i,
	/^safari-extension:\/\//i,
	/^safari-web-extension:\/\//i,
];

const BREADCRUMB_URL_KEYS: ReadonlySet<string> = new Set(['url', 'from', 'to']);

const SENSITIVE_HEADERS = new Set(ALWAYS_SENSITIVE_HEADERS);

const REDACTION_OPTIONS: RedactionOptions = {
	secrets: true,
	detect: SUPPORTED_PII_CATEGORIES,
	preserveUrlStructure: true,
	redactSensitiveKeys: true,
};

const HOST_REDACTION_OPTIONS: RedactionOptions = {
	...REDACTION_OPTIONS,
	placeholder: 'redacted',
};

const ignoredErrors = [
	{ instanceof: AxiosError },
	{ instanceof: ResponseError, message: /ECONNREFUSED/ },
	{ instanceof: ResponseError, message: "Can't connect to n8n." },
	{ instanceof: ResponseError, message: 'Unauthorized' },
	{ instanceof: ResponseError, message: 'Session not found' },
	{ instanceof: ResponseError, message: /Your most recent changes may be lost/ },
	{ instanceof: RangeError, message: /Position \d+ is out of range for changeset of length \d+/ },
	{ instanceof: RangeError, message: /Invalid change range \d+ to \d+/ },
	{ instanceof: RangeError, message: /Selection points outside of document$/ },
	{ instanceof: Error, message: /ResizeObserver/ },
	// Stale-chunk preload errors after a deploy — the page auto-reloads to recover.
	// Known blind spot: a broken deploy (chunk missing for everyone) produces the same
	// message and is also suppressed; rely on CI / smoke checks for that signal.
	{ instanceof: TypeError, message: /Failed to fetch dynamically imported module/ },
	{ instanceof: TypeError, message: /error loading dynamically imported module/ },
	{ instanceof: TypeError, message: /Importing a module script failed/ },
] as const;

type SentryConfig = {
	dsn?: string;
	environment?: string;
	serverName?: string;
	release?: string;
	releaseExpiresAt?: number;
};

type SentryQueryParams = NonNullable<NonNullable<Sentry.ErrorEvent['request']>['query_string']>;

let activeReleaseExpiresAt: number | undefined;

function isReleaseExpired(releaseExpiresAt: number | undefined): boolean {
	return typeof releaseExpiresAt === 'number' && Date.now() >= releaseExpiresAt;
}

function isNonReportableResponseError(error: unknown): boolean {
	if (!(error instanceof ResponseError)) {
		return false;
	}

	const { httpStatusCode, errorCode } = error;
	if (httpStatusCode === NO_NETWORK_ERROR_CODE || errorCode === NO_NETWORK_ERROR_CODE) {
		return true;
	}

	// Stryker disable next-line ConditionalExpression,BlockStatement: TypeScript narrowing guard; undefined >= 400 is already false
	if (httpStatusCode === undefined) {
		return false;
	}

	return httpStatusCode >= 400 && httpStatusCode < 500;
}

function matchesEntryMessage(pattern: string | RegExp, message: string): boolean {
	return pattern instanceof RegExp ? pattern.test(message) : message === pattern;
}

function isIgnoredError(error: unknown): boolean {
	return ignoredErrors.some((entry) => {
		if (!(error instanceof entry.instanceof)) {
			return false;
		}

		if ('message' in entry) {
			// Stryker disable next-line StringLiteral: fallback empty string when Error.message is absent; no ignoredErrors regex matches an arbitrary sentinel
			return matchesEntryMessage(entry.message, error.message ?? '');
		}

		return true;
	});
}

function matchesIgnoredMessage(message: string): boolean {
	return ignoredErrors.some(
		(entry) => 'message' in entry && matchesEntryMessage(entry.message, message),
	);
}

export function shouldReportError(error: unknown): boolean {
	if (isReleaseExpired(activeReleaseExpiresAt)) {
		return false;
	}

	return !isNonReportableResponseError(error) && !isIgnoredError(error);
}

function redactSearchParams(params: URLSearchParams): string {
	return [...params.keys()].map((key) => `${encodeURIComponent(key)}=REDACTED`).join('&');
}

function redactPathname(pathname: string): string {
	return pathname
		.split('/')
		.map((segment) =>
			segment
				? redactText(`${RELATIVE_URL_ORIGIN}/${segment}`, REDACTION_OPTIONS).text.slice(
						RELATIVE_URL_ORIGIN.length + 1,
					)
				: '',
		)
		.join('/');
}

function redactUrl(url: string): string {
	try {
		const parsed = new URL(url, RELATIVE_URL_ORIGIN);
		const redactedParams = redactSearchParams(parsed.searchParams);
		const query = redactedParams ? `?${redactedParams}` : '';
		const lowerUrl = url.toLowerCase();

		if (lowerUrl.startsWith(`${parsed.protocol}//`)) {
			const host = redactText(parsed.host, HOST_REDACTION_OPTIONS).text;
			return `${parsed.protocol}//${host}${redactPathname(parsed.pathname)}${query}`;
		}

		if (lowerUrl.startsWith(parsed.protocol)) {
			return `${parsed.protocol}${redactText(parsed.pathname, REDACTION_OPTIONS).text}${query}`;
		}

		if (url.startsWith('//')) {
			const host = redactText(parsed.host, HOST_REDACTION_OPTIONS).text;
			return `//${host}${redactPathname(parsed.pathname)}${query}`;
		}

		const pathname = redactPathname(parsed.pathname);
		const normalizedPath = url.startsWith('/') ? pathname : pathname.slice(1);
		return `${normalizedPath}${query}`;
	} catch {
		return DEFAULT_PLACEHOLDER;
	}
}

function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
	const redacted = redactDeep(record, REDACTION_OPTIONS).value;
	// Stryker disable next-line ConditionalExpression: TypeScript narrowing guard; redactDeep always returns a record for a record input
	return isRecord(redacted) ? redacted : {};
}

function redactBoundedText(value: string): string {
	// Fail closed on oversized text to bound regex redaction cost without slicing a secret before scanning.
	if (value.length > MAX_TEXT_REDACTION_INPUT_LENGTH) {
		return DEFAULT_PLACEHOLDER;
	}

	return redactText(value, REDACTION_OPTIONS).text.slice(0, SENTRY_MAX_VALUE_LENGTH);
}

function formatBreadcrumbArgument(arg: unknown): string {
	if (arg instanceof Error) {
		const formatted = arg.message ? `${arg.name}: ${arg.message}` : arg.name;
		return redactBoundedText(formatted);
	}

	if ((arg !== null && typeof arg === 'object') || typeof arg === 'function') {
		return Object.prototype.toString.call(arg);
	}

	return redactBoundedText(String(arg));
}

function redactQueryString(queryString: SentryQueryParams): SentryQueryParams {
	if (typeof queryString === 'string') {
		const hasLeadingQuestionMark = queryString.startsWith('?');
		const redacted = redactSearchParams(new URLSearchParams(queryString));
		return hasLeadingQuestionMark ? `?${redacted}` : redacted;
	}

	if (Array.isArray(queryString)) {
		return queryString.map(([key]): [string, string] => [key, DEFAULT_PLACEHOLDER]);
	}

	const redactedParams: Record<string, string> = {};
	for (const key of Object.keys(queryString)) {
		redactedParams[key] = DEFAULT_PLACEHOLDER;
	}
	return redactedParams;
}

export function beforeBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
	const scrubbed: Sentry.Breadcrumb = { ...breadcrumb };

	if (typeof scrubbed.message === 'string') {
		scrubbed.message = redactBoundedText(scrubbed.message);
	}

	const data = breadcrumb.data;
	if (data) {
		const { arguments: rawArguments, ...nonArgumentData } = data;
		const restData: Record<string, unknown> = {};
		const urlEntries: Array<[string, string]> = [];
		for (const [key, value] of Object.entries(nonArgumentData)) {
			if (BREADCRUMB_URL_KEYS.has(key) && typeof value === 'string') {
				urlEntries.push([key, value]);
			} else {
				restData[key] = value;
			}
		}
		const redactedData = redactRecord(restData);
		if ('arguments' in data) {
			redactedData.arguments = Array.isArray(rawArguments)
				? rawArguments.map(formatBreadcrumbArgument)
				: formatBreadcrumbArgument(rawArguments);
		}
		for (const [key, value] of urlEntries) {
			redactedData[key] = redactUrl(value);
		}
		scrubbed.data = redactedData;
	}

	return scrubbed;
}

// Sentry applies maxValueLength after preprocessing. Repeat the scrub in beforeSend
// to cover fields that other integrations add later.
function scrubRequestUrlAndExceptions(event: Sentry.Event) {
	if (typeof event.request?.url === 'string') {
		event.request.url = redactUrl(event.request.url);
	}

	if (event.exception?.values) {
		for (const exception of event.exception.values) {
			if (typeof exception.value === 'string') {
				exception.value = redactBoundedText(exception.value);
			}
		}
	}
}

function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
	scrubRequestUrlAndExceptions(event);

	if (typeof event.message === 'string') {
		event.message = redactText(event.message, REDACTION_OPTIONS).text;
	}

	if (event.request) {
		if (event.request.headers) {
			const redactedHeaders: Record<string, string> = {};
			for (const [headerName, headerValue] of Object.entries(event.request.headers)) {
				if (SENSITIVE_HEADERS.has(headerName.toLowerCase())) {
					redactedHeaders[headerName] = DEFAULT_PLACEHOLDER;
				} else {
					redactedHeaders[headerName] = redactText(headerValue, REDACTION_OPTIONS).text;
				}
			}
			event.request.headers = redactedHeaders;
		}
		if (event.request.query_string !== undefined) {
			event.request.query_string = redactQueryString(event.request.query_string);
		}
		delete event.request.cookies;
		if (event.request.data !== undefined) {
			event.request.data = redactDeep(event.request.data, REDACTION_OPTIONS).value;
		}
	}

	if (event.breadcrumbs) {
		event.breadcrumbs = event.breadcrumbs.map(beforeBreadcrumb);
	}

	if (event.tags) {
		const redactedTags: NonNullable<Sentry.ErrorEvent['tags']> = {};
		for (const [key, value] of Object.entries(event.tags)) {
			if (isSensitiveKey(key)) {
				redactedTags[key] = DEFAULT_PLACEHOLDER;
			} else if (typeof value === 'string') {
				redactedTags[key] = redactText(value, REDACTION_OPTIONS).text;
			} else {
				redactedTags[key] = value;
			}
		}
		event.tags = redactedTags;
	}

	if (event.extra) {
		event.extra = redactRecord(event.extra);
	}

	return event;
}

export function beforeSend(
	event: Sentry.ErrorEvent,
	{ originalException }: Sentry.EventHint = {},
): Sentry.ErrorEvent | null {
	if (isReleaseExpired(activeReleaseExpiresAt)) {
		return null;
	}

	if (!originalException) {
		const message = event.message?.trim();
		if (!message || matchesIgnoredMessage(message)) {
			return null;
		}
	} else if (!shouldReportError(originalException)) {
		return null;
	}

	return scrubEvent(event);
}

export const SentryPlugin: Plugin = {
	install: (app) => {
		activeReleaseExpiresAt = undefined;
		const sentryConfig = getAndParseConfigFromMetaTag<SentryConfig>('sentry');
		if (!sentryConfig?.dsn || isReleaseExpired(sentryConfig.releaseExpiresAt)) {
			return;
		}

		activeReleaseExpiresAt = sentryConfig.releaseExpiresAt;
		const { dsn, release, environment, serverName } = sentryConfig;

		Sentry.init({
			app,
			dsn,
			release,
			environment,
			attachProps: false,
			sendDefaultPii: false,
			maxValueLength: SENTRY_MAX_VALUE_LENGTH,
			maxBreadcrumbs: SENTRY_MAX_BREADCRUMBS,
			denyUrls: BROWSER_EXTENSION_DENY_URLS,
			integrations: [
				{ name: 'RedactBeforeTruncation', preprocessEvent: scrubRequestUrlAndExceptions },
				Sentry.rewriteFramesIntegration({
					prefix: '',
					root: window.location.origin + '/',
				}),
			],
			beforeBreadcrumb,
			beforeSend,
		});

		if (serverName) {
			Sentry.setTag('server_name', serverName);
			Sentry.setUser({ id: serverName });
		}
	},
};
