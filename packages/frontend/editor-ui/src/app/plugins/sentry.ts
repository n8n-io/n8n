import type { Plugin } from 'vue';
import type { RouteLocationNormalized, Router } from 'vue-router';
import { AxiosError } from 'axios';
import { NO_NETWORK_ERROR_CODE, ResponseError } from '@n8n/rest-api-client';
import * as Sentry from '@sentry/vue';
import { getAndParseConfigFromMetaTag } from '@n8n/stores/metaTagConfig';
import { isRecord } from '@n8n/utils/is-record';
import { SUPPORTED_PII_CATEGORIES } from '@n8n/utils/redaction/pii-patterns';
import { DEFAULT_PLACEHOLDER, redactDeep, redactText } from '@n8n/utils/redaction/redact-text';
import type { RedactionOptions } from '@n8n/utils/redaction/redact-text';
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

// The server could not connect to a service that the user configured, for example a database
// that a node reads its options from. The server reports this failure itself.
const CONNECTION_REFUSED_PATTERN = /ECONNREFUSED/;

const ignoredErrors = [
	// A 5xx status takes precedence over the `ResponseError` messages below, but not over a
	// refused connection. The REST client sets a status or the no-network code on each
	// `ResponseError`, and the 4xx and offline cases are filtered before this list. Thus the
	// other `ResponseError` entries apply mostly to events without an original exception.
	{ instanceof: ResponseError, message: CONNECTION_REFUSED_PATTERN },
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
	return ignoredErrors.some(
		(entry) =>
			error instanceof entry.instanceof &&
			// Stryker disable next-line StringLiteral: No ignored pattern matches the fallback for a missing message.
			matchesEntryMessage(entry.message, error.message ?? ''),
	);
}

function matchesIgnoredMessage(message: string): boolean {
	return ignoredErrors.some((entry) => matchesEntryMessage(entry.message, message));
}

function isServerErrorStatus(status: number | undefined): boolean {
	return status !== undefined && status >= 500 && status < 600;
}

export function shouldReportError(error: unknown): boolean {
	if (isReleaseExpired(activeReleaseExpiresAt) || isNonReportableResponseError(error)) {
		return false;
	}

	if (error instanceof AxiosError) {
		return isServerErrorStatus(error.response?.status);
	}

	if (error instanceof ResponseError && isServerErrorStatus(error.httpStatusCode)) {
		return !CONNECTION_REFUSED_PATTERN.test(error.message);
	}

	return !isIgnoredError(error);
}

function redactSearchParams(params: URLSearchParams): string {
	return [...params.keys()]
		.map((key) => `${encodeURIComponent(redactText(key, REDACTION_OPTIONS).text)}=REDACTED`)
		.join('&');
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
		const { url, method } = event.request;
		event.request = { url, method };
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
	if (!shouldReportError(originalException)) {
		return null;
	}

	if (!originalException) {
		const message = event.message?.trim();
		if (!message || matchesIgnoredMessage(message)) {
			return null;
		}
	}

	return scrubEvent(event);
}

export type SentryPluginOptions = {
	/** When set, each event gets an `area` tag from the current route, so issues can go to the owning team. */
	router?: Router;
};

function getRouteArea(route: RouteLocationNormalized): string | undefined {
	for (let index = route.matched.length - 1; index >= 0; index--) {
		const { name } = route.matched[index];
		if (typeof name === 'string') {
			return name;
		}
	}

	return undefined;
}

export const SentryPlugin: Plugin<[SentryPluginOptions?]> = {
	install: (app, { router }: SentryPluginOptions = {}) => {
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

		router?.afterEach((to, _from, failure) => {
			// vue-router also calls this hook when a guard stops the navigation. The user stays on the same page, so keep the tag.
			if (failure) return;

			// An undefined value removes the tag, so a page without a name does not keep the tag of the page before
			Sentry.setTag('area', getRouteArea(to));
		});
	},
};
