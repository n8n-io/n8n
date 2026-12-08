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

const SENTRY_MAX_VALUE_LENGTH = 500;
const SENTRY_MAX_BREADCRUMBS = 30;
const RELATIVE_URL_ORIGIN = 'https://n8n.invalid';

const BROWSER_EXTENSION_DENY_URLS = [
	/^chrome-extension:\/\//i,
	/^moz-extension:\/\//i,
	/^safari-extension:\/\//i,
	/^safari-web-extension:\/\//i,
];

const BREADCRUMB_URL_KEYS = ['url', 'from', 'to'] as const;

const SENSITIVE_HEADERS = new Set(ALWAYS_SENSITIVE_HEADERS);

const REDACTION_OPTIONS: RedactionOptions = {
	secrets: true,
	detect: SUPPORTED_PII_CATEGORIES,
	preserveUrlStructure: true,
	redactSensitiveKeys: true,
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
};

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

function isIgnoredError(error: unknown): boolean {
	return ignoredErrors.some((entry) => {
		if (!(error instanceof entry.instanceof)) {
			return false;
		}

		if ('message' in entry) {
			if (entry.message instanceof RegExp) {
				// Stryker disable next-line StringLiteral: fallback empty string when Error.message is absent; no ignoredErrors regex matches an arbitrary sentinel
				return entry.message.test(error.message ?? '');
			}
			return error.message === entry.message;
		}

		return true;
	});
}

function redactUrl(url: string): string {
	if (url.startsWith('/')) {
		const prefix = url.startsWith('//') ? 'https:' : RELATIVE_URL_ORIGIN;
		const redacted = redactText(`${prefix}${url}`, REDACTION_OPTIONS).text;
		return redacted.startsWith(prefix) ? redacted.slice(prefix.length) : redacted;
	}

	return redactText(url, REDACTION_OPTIONS).text;
}

function redactRecord(record: Record<string, unknown>): Record<string, unknown> {
	const redacted = redactDeep(record, REDACTION_OPTIONS).value;
	// Stryker disable next-line ConditionalExpression: TypeScript narrowing guard; redactDeep always returns a record for a record input
	return isRecord(redacted) ? redacted : {};
}

export function beforeBreadcrumb(breadcrumb: Sentry.Breadcrumb): Sentry.Breadcrumb {
	const scrubbed: Sentry.Breadcrumb = { ...breadcrumb };

	if (typeof scrubbed.message === 'string') {
		scrubbed.message = redactText(scrubbed.message, REDACTION_OPTIONS).text;
	}

	if (scrubbed.data) {
		const redactedData = redactRecord(scrubbed.data);
		for (const key of BREADCRUMB_URL_KEYS) {
			const rawValue = breadcrumb.data[key];
			if (typeof rawValue === 'string') {
				redactedData[key] = redactUrl(rawValue);
			}
		}
		scrubbed.data = redactedData;
	}

	return scrubbed;
}

function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
	if (typeof event.message === 'string') {
		event.message = redactText(event.message, REDACTION_OPTIONS).text;
	}

	if (event.request) {
		if (typeof event.request.url === 'string') {
			event.request.url = redactUrl(event.request.url);
		}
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
	}

	if (event.breadcrumbs) {
		event.breadcrumbs = event.breadcrumbs.map(beforeBreadcrumb);
	}

	if (event.extra) {
		event.extra = redactRecord(event.extra);
	}

	if (event.exception?.values) {
		for (const exceptionValue of event.exception.values) {
			if (typeof exceptionValue.value === 'string') {
				exceptionValue.value = redactText(exceptionValue.value, REDACTION_OPTIONS).text;
			}
		}
	}

	return event;
}

export function beforeSend(
	event: Sentry.ErrorEvent,
	{ originalException }: Sentry.EventHint = {},
): Sentry.ErrorEvent | null {
	if (!originalException) {
		if (!event.message?.trim()) {
			return null;
		}
	} else if (isNonReportableResponseError(originalException) || isIgnoredError(originalException)) {
		return null;
	}

	return scrubEvent(event);
}

export const SentryPlugin: Plugin = {
	install: (app) => {
		const sentryConfig = getAndParseConfigFromMetaTag<SentryConfig>('sentry');
		if (!sentryConfig?.dsn) {
			return;
		}

		const { dsn, release, environment, serverName } = sentryConfig;

		Sentry.init({
			app,
			dsn,
			release,
			environment,
			sendDefaultPii: false,
			maxValueLength: SENTRY_MAX_VALUE_LENGTH,
			maxBreadcrumbs: SENTRY_MAX_BREADCRUMBS,
			denyUrls: BROWSER_EXTENSION_DENY_URLS,
			integrations: [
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
