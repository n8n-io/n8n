import { inTest, Logger } from '@n8n/backend-common';
import { isAxiosError } from '@n8n/backend-network';
import { type InstanceType } from '@n8n/constants';
import { Service } from '@n8n/di';
import type { ErrorLevel, ReportingOptions } from '@n8n/errors';
import type { DataCollection, ErrorEvent, EventHint, Integration, QueryParams } from '@sentry/core';
import type Sentry from '@sentry/node';
import { ApplicationError, ExecutionCancelledError } from 'n8n-workflow';
import { BaseError, UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { LruCache } from '@n8n/utils/lru-cache';
import {
	DEFAULT_PLACEHOLDER,
	redactDeep,
	redactText,
	redactUrlPath,
	type RedactionOptions,
} from '@n8n/utils/redaction/redact-text';
import { ALWAYS_SENSITIVE_HEADERS } from '@n8n/utils/redaction/sensitive-headers';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';
import { createHash } from 'node:crypto';

import {
	Tracing,
	SentryTracing,
	buildBeforeSendTransaction,
	REPLACED_TRANSACTION_ATTRIBUTE,
	buildTracesSampler,
	shouldIgnoreIncomingRequest,
	shouldIgnoreOutgoingRequest,
	DEFAULT_SLOW_SPAN_THRESHOLD_MS,
} from '@/observability';

import { getErrorTrace } from './error-trace';

type SentryIntegration = 'Redis' | 'Postgres' | 'Http' | 'Express';

type ErrorReporterInitOptions = {
	serverType: InstanceType | 'task_runner';
	dsn: string;
	release: string;
	environment: string;
	serverName: string;
	releaseDate?: Date;

	/** Whether to enable event loop block detection, if Sentry is enabled. */
	withEventLoopBlockDetection: boolean;

	/** Threshold in ms for event loop block detection. Only used if `withEventLoopBlockDetection` is true. */
	eventLoopBlockThreshold?: number;

	/** Max event loop block events per hour per instance. Only used if `withEventLoopBlockDetection` is true. */
	eventLoopBlockMaxEventsPerHour?: number;

	/** Sample rate for Sentry traces (0.0 to 1.0). 0 means disabled */
	tracesSampleRate: number;

	/** Threshold in ms below which non-errored `db`/`http.client` spans are dropped. */
	slowSpanThresholdMs?: number;

	/** Production webhook endpoint path segment (e.g. `webhook`), used to sample webhook traces. */
	webhookEndpoint?: string;

	/** Sample rate (0.0 to 1.0) for successful production webhook transaction traces. */
	webhookTracesSampleRate?: number;

	/** Whether to profile every traced request. */
	profilingEnabled: boolean;

	/**
	 * Function to allow filtering out errors before they are sent to Sentry.
	 * Return true if the error should be filtered out.
	 */
	beforeSendFilter?: (event: ErrorEvent, hint: EventHint) => boolean;

	/**
	 * Integrations eligible for enablement. `tracesSampleRate` still determines
	 * whether they are actually enabled or not.
	 */
	eligibleIntegrations?: Partial<Record<SentryIntegration, boolean>>;

	/** Health endpoint path */
	healthEndpoint?: string;
};

const ONE_DAY_IN_MS = 24 * 60 * 60 * 1000;
const SIX_WEEKS_IN_MS = 6 * 7 * ONE_DAY_IN_MS;
const RELEASE_EXPIRATION_WARNING =
	'Error tracking disabled because this release is older than 6 weeks.';

const SENTRY_MAX_VALUE_LENGTH = 500;
const MAX_TEXT_REDACTION_INPUT_LENGTH = 2_000;

export const MAX_SEEN_ERRORS = 1000;

const TRACING_INTEGRATIONS: Array<{
	name: SentryIntegration;
	injectsChannels: boolean;
	create: (sentry: typeof Sentry) => Integration;
}> = [
	{
		name: 'Http',
		injectsChannels: false,
		create: (sentry) =>
			sentry.httpIntegration({
				ignoreIncomingRequests: shouldIgnoreIncomingRequest,
				ignoreOutgoingRequests: shouldIgnoreOutgoingRequest,
			}),
	},
	{ name: 'Postgres', injectsChannels: true, create: (sentry) => sentry.postgresIntegration() },
	{ name: 'Redis', injectsChannels: true, create: (sentry) => sentry.redisIntegration() },
	{ name: 'Express', injectsChannels: true, create: (sentry) => sentry.expressIntegration() },
];

const SENSITIVE_QUERY_PARAM_SNIPPETS = [
	'token',
	'secret',
	'key',
	'code',
	'password',
	'email',
	'auth',
	'session',
	'sig',
];

const PII_KEY_SNIPPETS = [
	...new Set([
		'forwarded',
		'-ip',
		'remote-',
		'via',
		'-user',
		...ALWAYS_SENSITIVE_HEADERS,
		...SENSITIVE_QUERY_PARAM_SNIPPETS,
	]),
];

const EVENT_REDACTION_OPTIONS: RedactionOptions = {
	secrets: true,
	detect: ['email', 'url'],
	preserveUrlStructure: true,
	redactSensitiveKeys: true,
};

const TAG_REDACTION_OPTIONS = { ...EVENT_REDACTION_OPTIONS, redactSensitiveKeys: false };

const URL_PLACEHOLDER = 'REDACTED';
const URL_QUERY_REDACTION_OPTIONS = { ...EVENT_REDACTION_OPTIONS, placeholder: URL_PLACEHOLDER };

const MAX_QUERY_SCRUB_DEPTH = 8;

const DATA_COLLECTION_WITHOUT_PII: DataCollection = {
	userInfo: false,
	cookies: false,
	httpHeaders: {
		request: { deny: PII_KEY_SNIPPETS },
		response: { deny: PII_KEY_SNIPPETS },
	},
	httpBodies: [],
	urlQueryParams: { deny: PII_KEY_SNIPPETS },
	genAI: { inputs: false, outputs: false },
	databaseQueryData: false,
	queues: false,
	graphQL: { document: false, variables: false },
	frameContextLines: 7,
};

const PNPM_NESTED_FRAME_RE = /.*\/node_modules\/\.pnpm\/[^/]+\/node_modules\//;
const N8N_CLI_INSTALL_PREFIX = '/usr/local/lib/node_modules/n8n/';

type ErrorReportingOptions = ReportingOptions & {
	/**
	 * Capture in a forked Sentry isolation scope, dropping any ambient HTTP
	 * request context. Use for errors reported from background work, which would
	 * otherwise inherit whatever unrelated request is active at capture time.
	 */
	shouldIsolate?: boolean;
	/** Groups the event into the Sentry issue for this key, instead of Sentry's default grouping. */
	fingerprint?: string[];
};

/**
 * Normalises a Sentry stack-frame filename so that pnpm-nested dependency
 * paths and the n8n CLI install prefix become stable `app:///` roots. This
 * lets Sentry code mappings match `n8n-core`, `n8n-nodes-base`, and cli
 * frames without depending on the per-release pnpm peer-deps hash segment.
 */
export function normalizeFrameFilename(filename: string): string {
	return filename
		.replace(PNPM_NESTED_FRAME_RE, 'app:///')
		.replace(N8N_CLI_INSTALL_PREFIX, 'app:///');
}

function scrubExceptionValues(event: Sentry.Event) {
	for (const exception of event.exception?.values ?? []) {
		const { value } = exception;
		if (typeof value !== 'string') continue;

		exception.value =
			value.length > MAX_TEXT_REDACTION_INPUT_LENGTH
				? DEFAULT_PLACEHOLDER
				: redactText(value, EVENT_REDACTION_OPTIONS).text.slice(0, SENTRY_MAX_VALUE_LENGTH);
	}
}

function isIgnoredSqliteError(error: unknown) {
	return (
		error instanceof Error &&
		error.name === 'QueryFailedError' &&
		typeof error.message === 'string' &&
		['SQLITE_FULL', 'SQLITE_IOERR'].some((errMsg) => error.message.includes(errMsg))
	);
}

/**
 * Whether Sentry should receive this error. `ErrorReporter.beforeSend` and
 * callers that report a modified copy of an error share these drop rules.
 */
export function shouldReportError(error: unknown): boolean {
	if (error instanceof ExecutionCancelledError) return false;
	// oxlint-disable-next-line typescript/no-deprecated
	if (isAxiosError(error)) return false;
	if (error instanceof BaseError && !error.shouldReport) return false;
	if (isIgnoredSqliteError(error)) return false;

	if (
		(error instanceof ApplicationError || error instanceof BaseError) &&
		(error.level === 'warning' || error.level === 'info')
	) {
		return false;
	}

	// Underlying errors propagating from dependencies like ai-assistant-sdk
	if (
		error instanceof Error &&
		'cause' in error &&
		error.cause instanceof Error &&
		'level' in error.cause &&
		(error.cause.level === 'warning' || error.cause.level === 'info')
	) {
		return false;
	}

	return true;
}

function extractStackFrames(stack: string): string {
	const framesStart = stack.indexOf('\n    at ');
	if (framesStart !== -1) {
		return stack.slice(framesStart + 1);
	}
	const firstNewline = stack.indexOf('\n');
	return firstNewline !== -1 ? stack.slice(firstNewline + 1) : stack;
}

/** Sentry prefers this trace context to the one of its own scope. */
function withErrorTrace(options?: ErrorReportingOptions) {
	const errorTrace = getErrorTrace();
	if (!errorTrace) return options;
	const { traceId, spanId, onError } = errorTrace;
	onError?.();
	return { ...options, contexts: { trace: { trace_id: traceId, span_id: spanId } } };
}

@Service()
export class ErrorReporter {
	private expirationTimer?: NodeJS.Timeout;

	/** Bounded cache of error stack-frame hashes, to deduplicate error reports. */
	private seenErrors = new LruCache<string, symbol>(MAX_SEEN_ERRORS);

	/**
	 * Errors reserved in `seenErrors` before `captureException`, mapped to their hash and token.
	 * Lets `beforeSend` skip re-checking deduplication for them and roll back the reservation if
	 * the event is dropped before being sent.
	 */
	private capturedByReporter = new WeakMap<Error, { hash: string; token: symbol }>();

	private report: (error: Error | string, options?: ErrorReportingOptions) => void;

	private beforeSendFilter?: (event: ErrorEvent, hint: EventHint) => boolean;

	private sentryActive = false;

	private sentry?: Pick<typeof Sentry, 'getActiveSpan' | 'getRootSpan'>;

	/** Root spans of the transactions that another trace of n8n replaces. */
	private readonly replacedRootSpans = new WeakSet<Sentry.Span>();

	constructor(
		private readonly logger: Logger,
		private readonly tracing: Tracing,
	) {
		// eslint-disable-next-line @typescript-eslint/unbound-method
		this.report = this.defaultReport;
	}

	private defaultReport(error: Error | string, options?: ReportingOptions) {
		if (error instanceof Error) {
			let e = error;

			const { executionId } = options ?? {};
			const context = executionId ? ` (execution ${executionId})` : '';
			const log = this.getLogMethod(this.resolveReportLevel(error, options));

			// Prevent infinite loops in cyclic cause chains.
			const seen = new Set<Error>();

			do {
				seen.add(e);
				let stack = '';
				let meta = undefined;
				if (e instanceof ApplicationError || e instanceof BaseError) {
					if (e.level === 'error' && e.stack) {
						stack = `\n${e.stack}\n`;
					}
					meta = e.extra;
				} else if (e.stack) {
					stack = `\n${e.stack}\n`;
				}
				const msg = [e.message + context, stack].join('');
				// Default to logging the error if option is not specified
				if (options?.shouldBeLogged ?? true) {
					log(msg, meta);
				}
				e = e.cause as Error;
			} while (e && !seen.has(e));
		}
	}

	/** Matches the level that the Sentry path assigns to the event. */
	private resolveReportLevel(error: Error, options?: ReportingOptions): ErrorLevel {
		if (options?.level && options.level !== 'error') return options.level;
		if (error instanceof ApplicationError || error instanceof BaseError) return error.level;
		return 'error';
	}

	private getLogMethod(level: ErrorLevel) {
		switch (level) {
			case 'info':
				return this.logger.info.bind(this.logger);
			case 'warning':
				return this.logger.warn.bind(this.logger);
			default:
				return this.logger.error.bind(this.logger);
		}
	}

	async shutdown(timeoutInMs = 1000) {
		clearTimeout(this.expirationTimer);
		const { close } = await import('@sentry/node');
		await close(timeoutInMs);
	}

	async init({
		beforeSendFilter,
		dsn,
		serverType,
		release,
		environment,
		serverName,
		releaseDate,
		withEventLoopBlockDetection,
		eventLoopBlockThreshold,
		eventLoopBlockMaxEventsPerHour,
		profilingEnabled,
		tracesSampleRate,
		slowSpanThresholdMs = DEFAULT_SLOW_SPAN_THRESHOLD_MS,
		webhookEndpoint,
		webhookTracesSampleRate,
		eligibleIntegrations = {},
		healthEndpoint = '/healthz',
	}: ErrorReporterInitOptions) {
		if (inTest) return;

		process.on('uncaughtException', (error) => {
			this.error(error);
		});

		if (releaseDate) {
			const releaseExpiresAtMs = releaseDate.getTime() + SIX_WEEKS_IN_MS;
			const releaseExpiresInMs = () => releaseExpiresAtMs - Date.now();
			if (releaseExpiresInMs() <= 0) {
				this.logger.warn(RELEASE_EXPIRATION_WARNING);
				return;
			}
			const checkForExpiration = () => {
				// Once this release expires, reject all events
				if (releaseExpiresInMs() <= 0) {
					this.logger.warn(RELEASE_EXPIRATION_WARNING);
					// eslint-disable-next-line @typescript-eslint/unbound-method
					this.report = this.defaultReport;
					this.sentryActive = false;
				} else {
					this.expirationTimer = setTimeout(checkForExpiration, ONE_DAY_IN_MS).unref();
				}
			};
			checkForExpiration();
		}

		if (!dsn) return;

		// Collect longer stacktraces
		Error.stackTraceLimit = 50;

		const sentry = await import('@sentry/node');
		this.sentry = sentry;
		const {
			init,
			captureException,
			setTag,
			setUser,
			requestDataIntegration,
			rewriteFramesIntegration,
			withIsolationScope,
		} = sentry;

		const isTracingEnabled = tracesSampleRate > 0;
		const tracingIntegrations = isTracingEnabled
			? TRACING_INTEGRATIONS.filter(({ name }) => !!eligibleIntegrations[name])
			: [];
		if (isTracingEnabled) {
			this.tracing.setTracingImplementation(new SentryTracing(sentry));
		}

		const shouldInjectChannels = tracingIntegrations.some(({ injectsChannels }) => injectsChannels);

		if (profilingEnabled && !isTracingEnabled) {
			this.logger.warn('Profiling is enabled but tracing is disabled. Profiling will not work.');
		}

		const eventLoopBlockIntegration = withEventLoopBlockDetection
			? // The EventLoopBlockIntegration doesn't automatically include the
				// same tags, so we set them explicitly.
				await this.getEventLoopBlockIntegration(
					{
						server_name: serverName,
						server_type: serverType,
					},
					eventLoopBlockThreshold,
					eventLoopBlockMaxEventsPerHour,
				)
			: [];

		const profilingIntegration = profilingEnabled ? await this.getProfilingIntegration() : [];

		const client = init({
			dsn,
			release,
			environment,
			serverName,
			maxValueLength: SENTRY_MAX_VALUE_LENGTH,
			dataCollection: DATA_COLLECTION_WITHOUT_PII,
			enableRuntimeChannelInjection: shouldInjectChannels,
			enableOpenTelemetrySetup: false,
			tracePropagationTargets: [],
			...(isTracingEnabled
				? {
						traceLifecycle: 'static',
						tracesSampler: buildTracesSampler(tracesSampleRate),
						// oxlint-disable-next-line typescript/no-deprecated -- This hook filters transactions in the static trace lifecycle.
						beforeSendTransaction: buildBeforeSendTransaction(
							slowSpanThresholdMs,
							webhookEndpoint && webhookTracesSampleRate !== undefined
								? { endpoint: webhookEndpoint, sampleRate: webhookTracesSampleRate }
								: undefined,
						),
					}
				: {}),
			...(profilingEnabled ? { profileSessionSampleRate: 1, profileLifecycle: 'trace' } : {}),
			beforeSend: this.beforeSend.bind(this),
			ignoreSpans: [
				`GET ${healthEndpoint}`,
				'GET /metrics',
				'SET search_path TO',
				{ op: /^(middleware|router|handler)$/ },
			],
			defaultIntegrations: false,
			integrations: [
				sentry.eventFiltersIntegration(),
				sentry.functionToStringIntegration(),
				sentry.linkedErrorsIntegration(),
				sentry.onUnhandledRejectionIntegration(),
				sentry.contextLinesIntegration(),
				...tracingIntegrations.map(({ create }) => create(sentry)),
				rewriteFramesIntegration({
					root: '/',
					iteratee: (frame) => {
						if (frame.filename) {
							frame.filename = normalizeFrameFilename(frame.filename);
						}
						return frame;
					},
				}),
				requestDataIntegration({
					// oxlint-disable-next-line typescript/no-deprecated -- Keep explicit request-data exclusions for this integration.
					include: {
						cookies: false,
						data: false,
						headers: false,
						query_string: false,
						url: true,
					},
				}),
				...eventLoopBlockIntegration,
				...profilingIntegration,
			],
		});

		// Scrub complete values before Sentry truncates them. beforeSend also covers later changes.
		client?.on('preprocessEvent', scrubExceptionValues);

		// Sentry sends a span that ends after its transaction as a transaction of its own.
		client?.on('spanEnd', (span) => {
			if (this.replacedRootSpans.has(sentry.getRootSpan(span))) {
				span.setAttribute(REPLACED_TRANSACTION_ATTRIBUTE, true);
			}
		});

		setTag('server_type', serverType);

		if (serverName) {
			setUser({ id: serverName });
		}

		this.report = (error, reportingOptions) => {
			if (!shouldReportError(error)) return;
			if (error instanceof Error && !this.reserveError(error)) return;

			const options = withErrorTrace(reportingOptions);

			try {
				if (options?.shouldIsolate) {
					// The fork is a clone of the ambient isolation scope, so instance-level
					// tags and user identity survive while request metadata is dropped.
					withIsolationScope((isolationScope) => {
						isolationScope.clearBreadcrumbs();
						isolationScope.setSDKProcessingMetadata({
							normalizedRequest: undefined,
							ipAddress: undefined,
						});
						captureException(error, options);
					});
					return;
				}
				captureException(error, options);
			} catch (captureError) {
				this.releaseReservedError(error);
				throw captureError;
			}
		};
		this.sentryActive = true;
		this.beforeSendFilter = beforeSendFilter;
	}

	/** Sentry does not send the transaction of the current request, because another trace of n8n replaces it. */
	skipActiveTransaction() {
		const span = this.sentry?.getActiveSpan();
		const rootSpan = span && this.sentry?.getRootSpan(span);
		if (!rootSpan) return;
		rootSpan.setAttribute(REPLACED_TRANSACTION_ATTRIBUTE, true);
		this.replacedRootSpans.add(rootSpan);
	}

	isSentryActive() {
		return this.sentryActive;
	}

	async beforeSend(event: ErrorEvent, hint: EventHint) {
		let { originalException } = hint;

		if (!originalException) return null;

		if (originalException instanceof Promise) {
			originalException = await originalException.catch((error) => error as Error);
		}

		try {
			if (
				this.beforeSendFilter?.(event, {
					...hint,
					originalException,
				})
			) {
				this.releaseReservedError(originalException);
				return null;
			}
		} catch (error) {
			this.releaseReservedError(originalException);
			throw error;
		}

		if (!shouldReportError(originalException)) {
			this.releaseReservedError(originalException);
			return null;
		}

		if (originalException instanceof ApplicationError || originalException instanceof BaseError) {
			this.extractEventDetailsFromN8nError(event, originalException);
		}

		if (originalException instanceof Error) {
			const alreadyDeduplicated = this.capturedByReporter.delete(originalException);
			if (!alreadyDeduplicated && this.isDuplicateError(originalException)) return null;
		}

		this.scrubEvent(event);

		return event;
	}

	error(e: unknown, options?: ErrorReportingOptions) {
		if (e instanceof ExecutionCancelledError) return;
		const toReport = this.wrap(e);
		if (toReport) this.report(toReport, options);
	}

	warn(warning: Error | string, options?: ReportingOptions) {
		this.error(warning, { ...options, level: 'warning' });
	}

	info(msg: string, options?: ErrorReportingOptions) {
		this.report(msg, { ...options, level: 'info' });
	}

	private wrap(e: unknown) {
		if (e instanceof Error) return e;
		if (typeof e === 'string') return new UnexpectedError(e);
		return;
	}

	private getStackHash(error: Error): string | undefined {
		if (!error.stack) return undefined;
		const frames = extractStackFrames(error.stack);
		return createHash('sha1').update(`${error.name}\n${frames}`).digest('base64');
	}

	private reserveError(error: Error): boolean {
		const eventHash = this.getStackHash(error);
		if (!eventHash) return true;
		if (this.seenErrors.get(eventHash) !== undefined) return false;
		const token = Symbol();
		this.seenErrors.set(eventHash, token);
		this.capturedByReporter.set(error, { hash: eventHash, token });
		return true;
	}

	private releaseReservedError(error: unknown): void {
		if (!(error instanceof Error)) return;
		const reservation = this.capturedByReporter.get(error);
		if (!reservation) return;
		this.capturedByReporter.delete(error);
		if (this.seenErrors.peek(reservation.hash) === reservation.token) {
			this.seenErrors.delete(reservation.hash);
		}
	}

	private isDuplicateError(error: Error): boolean {
		const eventHash = this.getStackHash(error);
		if (!eventHash) return false;
		if (this.seenErrors.get(eventHash) !== undefined) return true;
		this.seenErrors.set(eventHash, Symbol());
		return false;
	}

	private extractEventDetailsFromN8nError(
		event: ErrorEvent,
		originalException: ApplicationError | BaseError,
	) {
		const { level, extra, tags } = originalException;
		// Sentry initializes exception events at `error`. A different level was
		// explicitly supplied in the capture context and must take precedence.
		if (event.level === undefined || event.level === 'error') event.level = level;
		if (extra) event.extra = { ...event.extra, ...extra };
		if (tags) event.tags = { ...event.tags, ...tags };
	}

	private isDeniedKey(key: string): boolean {
		if (isSensitiveKey(key)) return true;
		const lowerKey = key.toLowerCase();
		return PII_KEY_SNIPPETS.some((snippet) => lowerKey.includes(snippet));
	}

	private safeDecodeQueryComponent(component: string): string {
		try {
			return decodeURIComponent(component.replaceAll('+', ' '));
		} catch {
			return component;
		}
	}

	private scrubQueryString(query: string): string {
		// Keep bare flags and the original encoding of safe fields.
		const scrub = (raw: string, decoded = this.safeDecodeQueryComponent(raw)) => {
			const { text } = redactText(decoded, URL_QUERY_REDACTION_OPTIONS);
			return text === decoded ? raw : encodeURIComponent(text);
		};
		const prefix = query.startsWith('?') ? '?' : '';
		const pairs = query
			.slice(prefix.length)
			.split('&')
			.map((pair) => {
				const separator = pair.indexOf('=');
				if (separator === -1) return scrub(pair);
				const rawKey = pair.slice(0, separator);
				const key = this.safeDecodeQueryComponent(rawKey);
				const value = this.isDeniedKey(key) ? URL_PLACEHOLDER : scrub(pair.slice(separator + 1));
				return `${scrub(rawKey, key)}=${value}`;
			});
		return prefix + pairs.join('&');
	}

	private scrubQuery(value: Record<string, string>): Record<string, string>;
	private scrubQuery(value: QueryParams): QueryParams;
	private scrubQuery(value: unknown, depth?: number): unknown;
	private scrubQuery(value: unknown, depth = 0): unknown {
		if (typeof value === 'string') {
			return depth === 0
				? this.scrubQueryString(value)
				: redactText(value, EVENT_REDACTION_OPTIONS).text;
		}

		if (depth >= MAX_QUERY_SCRUB_DEPTH) {
			return value !== null && typeof value === 'object' ? DEFAULT_PLACEHOLDER : value;
		}

		if (value instanceof URLSearchParams) {
			return this.scrubQueryString(value.toString());
		}

		const scrubEntry = (key: string, item: unknown) => [
			redactText(key, EVENT_REDACTION_OPTIONS).text,
			this.isDeniedKey(key) ? DEFAULT_PLACEHOLDER : this.scrubQuery(item, depth + 1),
		];
		if (Array.isArray(value)) {
			return value.map((entry) => {
				if (
					depth === 0 &&
					Array.isArray(entry) &&
					entry.length === 2 &&
					typeof entry[0] === 'string'
				) {
					return scrubEntry(entry[0], entry[1]);
				}
				return this.scrubQuery(entry, depth + 1);
			});
		}

		if (isRecord(value)) {
			return Object.fromEntries(Object.entries(value).map(([key, item]) => scrubEntry(key, item)));
		}

		return value;
	}

	private scrubUrl(rawUrl: string): string {
		const url = rawUrl.trim();
		const schemeRelative = url.startsWith('//');
		let origin = '';
		let pathname: string;
		let searchParams: URLSearchParams;
		if (!schemeRelative && url.startsWith('/')) {
			const [path, ...query] = url.split('#', 1)[0].split('?');
			pathname = path;
			searchParams = new URLSearchParams(query.join('?'));
		} else {
			const parsed = URL.parse(schemeRelative ? `https:${url}` : url);
			if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
				if (schemeRelative || /^https?:/i.test(url)) return DEFAULT_PLACEHOLDER;
				return redactText(rawUrl, EVENT_REDACTION_OPTIONS).text;
			}
			origin = schemeRelative ? `//${parsed.host}` : parsed.origin;
			({ pathname, searchParams } = parsed);
		}

		const path = redactText(redactUrlPath(pathname, URL_PLACEHOLDER), {
			detect: ['email'],
			placeholder: URL_PLACEHOLDER,
		}).text;
		const query = [...searchParams.keys()].map((name) => {
			const { text } = redactText(name, URL_QUERY_REDACTION_OPTIONS);
			return `${encodeURIComponent(text)}=${URL_PLACEHOLDER}`;
		});
		return origin + path + (query.length ? `?${query.join('&')}` : '');
	}

	private scrubEvent(event: ErrorEvent) {
		if (typeof event.message === 'string') {
			event.message = redactText(event.message, EVENT_REDACTION_OPTIONS).text;
		}

		if (typeof event.logentry?.message === 'string') {
			event.logentry.message = redactText(event.logentry.message, EVENT_REDACTION_OPTIONS).text;
		}

		scrubExceptionValues(event);

		if (event.tags) {
			event.tags = redactDeep(event.tags, TAG_REDACTION_OPTIONS).value as ErrorEvent['tags'];
		}

		if (isRecord(event.extra)) {
			const { value } = redactDeep(event.extra, EVENT_REDACTION_OPTIONS);
			if (isRecord(value)) {
				event.extra = value;
			}
		}

		if (event.request) {
			if (typeof event.request.url === 'string') {
				event.request.url = this.scrubUrl(event.request.url);
			}

			if (isRecord(event.request.headers)) {
				event.request.headers = this.scrubQuery(event.request.headers);
			}

			if (event.request.query_string !== undefined) {
				event.request.query_string = this.scrubQuery(event.request.query_string);
			}
		}

		if (event.breadcrumbs) {
			for (const breadcrumb of event.breadcrumbs) {
				if (typeof breadcrumb.message === 'string') {
					breadcrumb.message = redactText(breadcrumb.message, EVENT_REDACTION_OPTIONS).text;
				}

				if (isRecord(breadcrumb.data)) {
					const { url, 'url.query': query, ...rest } = breadcrumb.data;
					const { value } = redactDeep(rest, EVENT_REDACTION_OPTIONS);
					if (isRecord(value)) {
						if (url !== undefined) {
							value.url =
								typeof url === 'string'
									? this.scrubUrl(url)
									: redactDeep(url, EVENT_REDACTION_OPTIONS, 1).value;
						}
						if (query !== undefined) value['url.query'] = this.scrubQuery(query);
						breadcrumb.data = value;
					}
				}
			}
		}
	}

	private async getEventLoopBlockIntegration(
		tags: Record<string, string>,
		threshold?: number,
		maxEventsPerHour?: number,
	) {
		try {
			const { eventLoopBlockIntegration } = await import('@sentry/node-native');
			return [
				eventLoopBlockIntegration({
					...(threshold ? { threshold } : {}),
					...(maxEventsPerHour ? { maxEventsPerHour } : {}),
					staticTags: tags,
				}),
			];
		} catch {
			this.logger.warn(
				"Sentry's event loop block integration is disabled, because the native binary for `@sentry/node-native` was not found",
			);
			return [];
		}
	}

	private async getProfilingIntegration() {
		try {
			const { nodeProfilingIntegration } = await import('@sentry/profiling-node');
			return [nodeProfilingIntegration()];
		} catch {
			this.logger.warn(
				'Sentry profiling is disabled, because the `@sentry/profiling-node` package was not found',
			);
			return [];
		}
	}
}
