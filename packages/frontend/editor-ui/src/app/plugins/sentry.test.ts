import type { App } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import * as Sentry from '@sentry/vue';
import {
	beforeBreadcrumb,
	beforeSend,
	SentryPlugin,
	shouldReportError,
} from '@/app/plugins/sentry';
import { AxiosError } from 'axios';
import { NO_NETWORK_ERROR_CODE, ResponseError } from '@n8n/rest-api-client';
import { getAndParseConfigFromMetaTag } from '@n8n/stores/metaTagConfig';

vi.mock('@sentry/vue', async (importOriginal) => {
	const actual = await importOriginal<typeof Sentry>();
	return {
		...actual,
		init: vi.fn(),
		setTag: vi.fn(),
		setUser: vi.fn(),
		captureConsoleIntegration: vi.fn(() => ({ name: 'CaptureConsole' })),
		rewriteFramesIntegration: vi.fn(() => ({ name: 'RewriteFrames' })),
	};
});

vi.mock('@n8n/stores/metaTagConfig', () => ({
	getAndParseConfigFromMetaTag: vi.fn(),
}));

function createErrorEvent(overrides: Partial<Sentry.ErrorEvent> = {}): Sentry.ErrorEvent {
	return { ...overrides } as Sentry.ErrorEvent;
}

describe('SentryPlugin.install', () => {
	const app = {} as App;

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue(null);
		SentryPlugin.install?.(app);
	});

	it('should not initialize Sentry when DSN is missing', () => {
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			environment: 'production',
			release: 'n8n@2.0.0',
		});

		SentryPlugin.install?.(app);

		expect(Sentry.init).not.toHaveBeenCalled();
		expect(Sentry.setTag).not.toHaveBeenCalled();
		expect(Sentry.setUser).not.toHaveBeenCalled();
	});

	it('should initialize Sentry with hardened options and without captureConsoleIntegration', () => {
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			dsn: 'https://key@sentry.example.com/123',
			release: 'n8n@2.0.0',
			environment: 'production',
			serverName: 'cloud-instance-1',
		});

		SentryPlugin.install?.(app);

		expect(Sentry.captureConsoleIntegration).not.toHaveBeenCalled();
		expect(Sentry.rewriteFramesIntegration).toHaveBeenCalledWith({
			prefix: '',
			root: `${window.location.origin}/`,
		});
		expect(Sentry.init).toHaveBeenCalledWith(
			expect.objectContaining({
				app,
				dsn: 'https://key@sentry.example.com/123',
				release: 'n8n@2.0.0',
				environment: 'production',
				attachProps: false,
				sendDefaultPii: false,
				maxValueLength: 500,
				maxBreadcrumbs: 30,
				beforeBreadcrumb,
				beforeSend,
				integrations: [
					expect.objectContaining({ name: 'RedactBeforeTruncation' }),
					{ name: 'RewriteFrames' },
				],
			}),
		);

		const initOptions = vi.mocked(Sentry.init).mock.calls[0]?.[0];
		const denyUrls = initOptions?.denyUrls ?? [];
		for (const extensionUrl of [
			'chrome-extension://abcdef/content.js',
			'moz-extension://123456/inject.js',
			'safari-extension://com.example/script.js',
			'safari-web-extension://uuid/background.js',
		]) {
			expect(
				denyUrls.some((pattern) =>
					pattern instanceof RegExp ? pattern.test(extensionUrl) : extensionUrl.includes(pattern),
				),
			).toBe(true);
		}
		expect(
			denyUrls.some((pattern) =>
				pattern instanceof RegExp
					? pattern.test('https://app.n8n.cloud/assets/index.js')
					: 'https://app.n8n.cloud/assets/index.js'.includes(pattern),
			),
		).toBe(false);

		expect(Sentry.setTag).toHaveBeenCalledWith('server_name', 'cloud-instance-1');
		expect(Sentry.setUser).toHaveBeenCalledWith({ id: 'cloud-instance-1' });
	});

	it('redacts exception values and request URLs before the SDK cuts them at character 500', async () => {
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			dsn: 'https://key@sentry.example.com/123',
		});
		SentryPlugin.install?.(app);
		const [options] = vi.mocked(Sentry.init).mock.calls[0];
		const client = new Sentry.BrowserClient({
			...options,
			integrations: Array.isArray(options?.integrations) ? options.integrations : [],
			stackParser: Sentry.defaultStackParser,
			transport: () => ({ send: async () => ({}), flush: async () => true }),
		});
		const events: Sentry.Event[] = [];
		client.on('beforeSendEvent', (event) => events.push(event));
		client.init();

		const prefix = `${'a'.repeat(489)} `;
		const path = `${'/rest'.repeat(98)}/`;
		const error = new ResponseError(`${prefix}sk-ant-api03-aaaaaaaaaaaaaaaa`, {
			httpStatusCode: 500,
		});
		client.captureEvent(
			{
				request: { url: `${path}a1b2c3d4e5f6g7h8` },
				exception: { values: [{ type: 'ResponseError', value: error.message }] },
			},
			{ originalException: error },
		);
		await client.close();

		expect(events).toMatchObject([
			{
				request: { url: `${path}REDACTED` },
				exception: { values: [{ type: 'ResponseError', value: `${prefix}[REDACTED]` }] },
			},
		]);
	});

	describe('area tag', () => {
		const component = { render: () => null };
		const createTestRouter = () =>
			createRouter({
				history: createMemoryHistory(),
				routes: [
					{ path: '/', name: 'Homepage', component },
					{
						path: '/settings',
						name: 'Settings',
						component,
						children: [
							{ path: 'users', name: 'SettingsUsersView', component },
							{ path: 'unnamed', component },
						],
					},
					{ path: '/no-name', component },
					{ path: '/blocked', name: 'Blocked', component, beforeEnter: () => false },
				],
			});

		it('sets the area tag to the name of the current route after each navigation', async () => {
			vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
				dsn: 'https://key@sentry.example.com/123',
			});
			const router = createTestRouter();
			SentryPlugin.install?.(app, { router });

			await router.push('/settings/users');
			expect(Sentry.setTag).toHaveBeenLastCalledWith('area', 'SettingsUsersView');

			// A child route without a name uses the closest named parent
			await router.push('/settings/unnamed');
			expect(Sentry.setTag).toHaveBeenLastCalledWith('area', 'Settings');

			// A route without any name clears the tag of the page before
			await router.push('/no-name');
			expect(Sentry.setTag).toHaveBeenLastCalledWith('area', undefined);
		});

		it('keeps the area tag of the current page when a guard stops the navigation', async () => {
			vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
				dsn: 'https://key@sentry.example.com/123',
			});
			const router = createTestRouter();
			SentryPlugin.install?.(app, { router });
			await router.push('/settings/users');

			await router.push('/blocked');

			expect(router.currentRoute.value.name).toBe('SettingsUsersView');
			expect(Sentry.setTag).toHaveBeenLastCalledWith('area', 'SettingsUsersView');
			expect(Sentry.setTag).not.toHaveBeenCalledWith('area', 'Blocked');
		});
	});

	it('should not set server_name tag or user when serverName is omitted', () => {
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			dsn: 'https://key@sentry.example.com/123',
			release: 'n8n@2.0.0',
			environment: 'development',
		});

		SentryPlugin.install?.(app);

		expect(Sentry.init).toHaveBeenCalledTimes(1);
		expect(Sentry.setTag).not.toHaveBeenCalled();
		expect(Sentry.setUser).not.toHaveBeenCalled();
	});

	it.each([0, 1_000])(
		'should not initialize Sentry when releaseExpiresAt is at or past now (+%i ms)',
		(offsetMs) => {
			vi.useFakeTimers();
			const now = Date.parse('2026-12-08T00:00:00Z');
			vi.setSystemTime(now);
			vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
				dsn: 'https://key@sentry.example.com/123',
				release: 'n8n@2.0.0',
				environment: 'production',
				releaseExpiresAt: now - offsetMs,
			});

			SentryPlugin.install?.(app);

			expect(Sentry.init).not.toHaveBeenCalled();
		},
	);

	it('should ignore non-numeric releaseExpiresAt values in meta tag config', () => {
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			dsn: 'https://key@sentry.example.com/123',
			release: 'n8n@2.0.0',
			environment: 'production',
			releaseExpiresAt: null,
		});

		SentryPlugin.install?.(app);

		expect(Sentry.init).toHaveBeenCalledTimes(1);
	});

	it('should disable error reporting once an active release passes releaseExpiresAt', () => {
		vi.useFakeTimers();
		const now = Date.parse('2026-12-08T00:00:00Z');
		const releaseExpiresAt = now + 10_000;
		vi.setSystemTime(now);
		vi.mocked(getAndParseConfigFromMetaTag).mockReturnValue({
			dsn: 'https://key@sentry.example.com/123',
			release: 'n8n@2.0.0',
			environment: 'production',
			releaseExpiresAt,
		});

		SentryPlugin.install?.(app);

		expect(Sentry.init).toHaveBeenCalledTimes(1);
		const error = new Error('Unexpected failure');
		expect(shouldReportError(error)).toBe(true);
		expect(beforeSend(createErrorEvent({ message: 'Valid message' }), {})).toEqual({
			message: 'Valid message',
		});

		vi.setSystemTime(releaseExpiresAt);

		expect(shouldReportError(error)).toBe(false);
		expect(beforeSend(createErrorEvent({ message: 'Valid message' }), {})).toBeNull();
		expect(beforeSend(createErrorEvent(), { originalException: error })).toBeNull();
	});
});

describe('shouldReportError', () => {
	it.each([
		['401 ResponseError', new ResponseError('Unauthorized', { httpStatusCode: 401 })],
		['404 ResponseError', new ResponseError('Not Found', { httpStatusCode: 404 })],
		[
			'offline ResponseError (httpStatusCode)',
			new ResponseError('Network unavailable', { httpStatusCode: NO_NETWORK_ERROR_CODE }),
		],
		[
			'offline ResponseError (errorCode)',
			new ResponseError('Network unavailable', { errorCode: NO_NETWORK_ERROR_CODE }),
		],
		['offline AxiosError', new AxiosError('Network Error')],
		[
			'500 ResponseError for a refused connection',
			new ResponseError('connect ECONNREFUSED 127.0.0.1:5432', { httpStatusCode: 500 }),
		],
		[
			'600 AxiosError',
			Object.assign(new AxiosError('Invalid status'), { response: { status: 600 } }),
		],
		['ResizeObserver error', new Error('ResizeObserver loop limit exceeded')],
	])('filters %s before capture and before send', (_, error) => {
		expect(shouldReportError(error)).toBe(false);
		expect(beforeSend(createErrorEvent(), { originalException: error })).toBeNull();
	});

	it.each([
		['500 ResponseError', new ResponseError('Session not found', { httpStatusCode: 500 })],
		['502 AxiosError', Object.assign(new AxiosError('Bad Gateway'), { response: { status: 502 } })],
		['unexpected Error', new Error('Unexpected render failure')],
	])('allows %s before capture and before send', (_, error) => {
		const event = createErrorEvent({ message: error.message });
		expect(shouldReportError(error)).toBe(true);
		expect(beforeSend(event, { originalException: error })).toEqual(event);
	});
});

describe('beforeBreadcrumb', () => {
	it('should redact query values, userinfo, token segments, and fragments from full URLs', () => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'fetch',
			data: {
				method: 'GET',
				url: 'https://user:pass@app.n8n.cloud/webhook/a1b2c3d4e5f6g7h8/run?token=secret123&email=jane@example.com#section',
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.data?.url).toBe(
			'https://app.n8n.cloud/webhook/REDACTED/run?token=REDACTED&email=REDACTED',
		);
		expect(result.data?.method).toBe('GET');
	});

	it('should redact query values and fragments from relative navigation and XHR URLs', () => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'navigation',
			data: {
				from: '/oauth2/callback?code=secret-code&state=opaque#frag',
				to: '/workflow/42?invite=secret-token',
				url: '//user:pass@cdn.example.com/file?apiKey=secret-key',
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.data?.from).toBe('/oauth2/callback?code=REDACTED&state=REDACTED');
		expect(result.data?.to).toBe('/workflow/42?invite=REDACTED');
		expect(result.data?.url).toBe('//cdn.example.com/file?apiKey=REDACTED');
	});

	it.each([
		[
			'array query params (key[]=)',
			'/rest/workflows?tags[]=prod&search=user%40example.com&filter=x',
			'/rest/workflows?tags%5B%5D=REDACTED&search=REDACTED&filter=REDACTED',
		],
		[
			'apostrophe in query value',
			"/rest/workflows?search=O'Brien%20account&projectId=p1",
			'/rest/workflows?search=REDACTED&projectId=REDACTED',
		],
		[
			'apostrophe before OAuth code',
			"/oauth2/callback?state=it's&code=4/0AbCdEfGh",
			'/oauth2/callback?state=REDACTED&code=REDACTED',
		],
		[
			'closing parenthesis in query value',
			'/rest/workflows?filter=(name)&token=secret-token',
			'/rest/workflows?filter=REDACTED&token=REDACTED',
		],
		[
			'upper-case HTTPS scheme',
			"HTTPS://app.n8n.cloud/oauth2/callback?code=secret&state=it's",
			'https://app.n8n.cloud/oauth2/callback?code=REDACTED&state=REDACTED',
		],
		[
			'WebSocket scheme',
			'wss://user:pass@app.n8n.cloud/rest/push?pushRef=secret-ref',
			'wss://app.n8n.cloud/rest/push?pushRef=REDACTED',
		],
		[
			'token segment after apostrophe in path',
			"/users/O'Brien/a1b2c3d4e5f6g7h8?token=secret",
			"/users/O'Brien/REDACTED?token=REDACTED",
		],
		[
			'IP host with port',
			'http://192.168.1.10:5678/rest/workflows?token=secret',
			'http://redacted:5678/rest/workflows?token=REDACTED',
		],
		[
			'non-authority mailto scheme',
			'mailto:jane@example.com?subject=secret',
			'mailto:[REDACTED]?subject=REDACTED',
		],
		[
			'relative path without leading slash',
			'workflow/42?invite=secret-token',
			'workflow/42?invite=REDACTED',
		],
		['empty URL', '', ''],
	])('should redact URL with %s idempotently', (_, inputUrl, expectedUrl) => {
		const result = beforeBreadcrumb({
			category: 'xhr',
			data: { url: inputUrl },
		});

		expect(result.data?.url).toBe(expectedUrl);
		expect(beforeBreadcrumb(result).data?.url).toBe(expectedUrl);
	});

	it.each([
		['malformed protocol-relative URL', '//%'],
		['malformed full URL', 'HTTPS://[invalid?token=secret'],
	])('should fail closed on %s', (_, malformedUrl) => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'xhr',
			data: {
				url: malformedUrl,
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.data?.url).toBe('[REDACTED]');
	});

	it('should redact non-string URL-named data fields through record redaction', () => {
		const result = beforeBreadcrumb({
			category: 'custom',
			data: {
				url: { apiKey: 'plain-secret', safe: true },
			},
		});

		expect(result.data).toEqual({
			url: { apiKey: '[REDACTED]', safe: true },
		});
	});

	it('should redact credentials and PII crossing the 500-character cap before truncating', () => {
		const messagePrefix = `${'a'.repeat(489)} `;
		const argPrefix = `${'b'.repeat(489)} `;
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: `${messagePrefix}sk-ant-api03-aaaaaaaaaaaaaaaa tail`,
			data: {
				arguments: [`${argPrefix}jane@example.com tail`],
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.message).toBe(`${messagePrefix}[REDACTED]`);
		expect(result.data?.arguments).toEqual([`${argPrefix}[REDACTED]`]);
		expect(beforeBreadcrumb(result)).toEqual(result);
	});

	it('should redact and cap breadcrumb text up to the 2000-character scan limit', () => {
		const messagePrefix = 'User jane@example.com logged ';
		const argPrefix = 'User jane@example.com payload ';
		const messageBody = 'x'.repeat(2_000 - messagePrefix.length);
		const argBody = 'y'.repeat(2_000 - argPrefix.length);
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: `${messagePrefix}${messageBody}`,
			data: {
				arguments: [`${argPrefix}${argBody}`],
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.message).toBe(`User [REDACTED] logged ${'x'.repeat(477)}`);
		expect(result.data?.arguments).toEqual([`User [REDACTED] payload ${'y'.repeat(476)}`]);
	});

	it('should fail closed on breadcrumb text exceeding the 2000-character scan limit', () => {
		const oversizedMessage = `${'x'.repeat(2_000)}!`;
		const oversizedArg = `${'y'.repeat(2_000)}!`;
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: oversizedMessage,
			data: {
				arguments: [oversizedArg],
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.message).toBe('[REDACTED]');
		expect(result.data?.arguments).toEqual(['[REDACTED]']);
		expect(beforeBreadcrumb(result)).toEqual(result);
	});

	it('should redact PII and secrets from breadcrumb messages without data', () => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: 'User jane@example.com clicked submit',
		};

		expect(beforeBreadcrumb(breadcrumb)).toEqual({
			category: 'console',
			message: 'User [REDACTED] clicked submit',
		});
	});

	it('should redact PII and secrets from breadcrumb messages and sensitive data keys', () => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: 'Failed for jane@example.com with sk-ant-api03-aaaaaaaaaaaaaaaa',
			data: {
				apiKey: 'plain-secret',
				safeCount: 3,
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.message).toBe('Failed for [REDACTED] with [REDACTED]');
		expect(result.data).toEqual({
			apiKey: '[REDACTED]',
			safeCount: 3,
		});
	});

	it('should format logged Error objects and non-Error values in console data.arguments as redacted strings', () => {
		const loggedError = new TypeError('Auth failed for jane@example.com');
		const emptyError = new Error();
		const hugeObject = { apiKey: 'raw-secret', nested: { secret: 'hidden' } };
		const callback = () => 'secret';
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			message: '[ai-builder]',
			data: {
				logger: 'console',
				arguments: [
					loggedError,
					emptyError,
					'Token sk-ant-api03-aaaaaaaaaaaaaaaa',
					hugeObject,
					['nested-secret'],
					callback,
					42,
					null,
					undefined,
					true,
				],
			},
		};

		const result = beforeBreadcrumb(breadcrumb);

		expect(result.data).toEqual({
			logger: 'console',
			arguments: [
				'TypeError: Auth failed for [REDACTED]',
				'Error',
				'[REDACTED]',
				'[object Object]',
				'[object Array]',
				'[object Function]',
				'42',
				'null',
				'undefined',
				'true',
			],
		});
		// Idempotent when beforeSend scrubs event.breadcrumbs again
		expect(beforeBreadcrumb(result)).toEqual(result);
	});

	it('should redact non-array data.arguments as a string', () => {
		const breadcrumb: Sentry.Breadcrumb = {
			category: 'console',
			data: {
				arguments: new Error('Failure for jane@example.com'),
			},
		};

		expect(beforeBreadcrumb(breadcrumb).data).toEqual({
			arguments: 'Error: Failure for [REDACTED]',
		});
	});
});

describe('beforeSend', () => {
	it('should return null when originalException is undefined and event.message is missing', () => {
		const event = createErrorEvent();
		const hint = { originalException: undefined };
		expect(beforeSend(event, hint)).toBeNull();
	});

	it('should return null when originalException is undefined and event.message is whitespace only', () => {
		const event = createErrorEvent({ message: '   ' });
		expect(beforeSend(event, {})).toBeNull();
	});

	it('should allow valid captureMessage events and scrub PII/secrets', () => {
		const event = createErrorEvent({
			message: 'Invalid parameter options for jane@example.com',
			extra: {
				nodeType: 'n8n-nodes-base.httpRequest',
				typeVersion: 4,
				parameter: 'url',
				apiKey: 'plain-secret',
			},
		});

		const result = beforeSend(event, {});

		expect(result).toEqual({
			message: 'Invalid parameter options for [REDACTED]',
			extra: {
				nodeType: 'n8n-nodes-base.httpRequest',
				typeVersion: 4,
				parameter: 'url',
				apiKey: '[REDACTED]',
			},
		});

		const stringHintResult = beforeSend(
			createErrorEvent({ message: 'Valid message for jane@example.com' }),
			{ originalException: 'Valid message for jane@example.com' },
		);
		expect(stringHintResult).toEqual({
			message: 'Valid message for [REDACTED]',
		});
	});

	it.each([
		['regex ignored error message', 'ResizeObserver loop limit exceeded'],
		['exact ignored error message', 'Unauthorized'],
	])(
		'should return null when originalException is missing and event.message matches %s',
		(_, message) => {
			expect(beforeSend(createErrorEvent({ message }), { originalException: null })).toBeNull();
		},
	);

	it('should still drop ignored originalException even when event.message is populated', () => {
		const event = createErrorEvent({ message: 'Client error' });
		const hint = {
			originalException: new ResponseError('Not Found', { httpStatusCode: 404 }),
		};

		expect(beforeSend(event, hint)).toBeNull();
	});

	it.each([400, 401, 403, 404, 429, 499])(
		'should return null for ResponseError with 4xx httpStatusCode (%i)',
		(httpStatusCode) => {
			const event = createErrorEvent();
			const hint = {
				originalException: new ResponseError('Client error', { httpStatusCode }),
			};
			expect(beforeSend(event, hint)).toBeNull();
		},
	);

	it.each([500, 502, 503])(
		'should report genuine ResponseError with 5xx httpStatusCode (%i)',
		(httpStatusCode) => {
			const event = createErrorEvent({
				exception: { values: [{ type: 'ResponseError', value: 'Internal Server Error' }] },
			});
			const hint = {
				originalException: new ResponseError('Internal Server Error', { httpStatusCode }),
			};
			expect(beforeSend(event, hint)).toEqual(event);
		},
	);

	it('should scrub query names consistently when reporting a 500 response', () => {
		const eventWithQuery = (query: string) =>
			createErrorEvent({
				request: { url: `https://app.n8n.cloud/workflows${query}` },
				breadcrumbs: [
					{ category: 'navigation', data: { from: `/home${query}`, to: `/workflows${query}` } },
					{ category: 'fetch', data: { url: `/rest/workflows${query}` } },
					{ category: 'xhr', data: { url: `/rest/executions${query}` } },
				],
			});
		const hint = {
			originalException: new ResponseError('Internal Server Error', { httpStatusCode: 500 }),
		};

		const event = eventWithQuery('?alice@example.com=1&bob%40example.com=2&page=3');
		const result = beforeSend(event, hint);

		const expected = eventWithQuery(
			'?%5BREDACTED%5D=REDACTED&%5BREDACTED%5D=REDACTED&page=REDACTED',
		);
		expect(result).toEqual(expected);
		expect(result && beforeSend(result, hint)).toEqual(expected);
	});

	it('should report ResponseError with httpStatusCode below 400', () => {
		const event = createErrorEvent();
		const hint = {
			originalException: new ResponseError('Unexpected redirect', { httpStatusCode: 399 }),
		};
		expect(beforeSend(event, hint)).toEqual(event);
	});

	it('should report ResponseError without httpStatusCode when not in ignoredErrors', () => {
		const event = createErrorEvent();
		const hint = {
			originalException: new ResponseError('Unexpected server error'),
		};
		expect(beforeSend(event, hint)).toEqual(event);
	});

	it('should return null when originalException matches ignoredErrors by instance and message', () => {
		const event = createErrorEvent();
		const hint = { originalException: new ResponseError("Can't connect to n8n.") };
		expect(beforeSend(event, hint)).toBeNull();
	});

	it('should return null when originalException matches ignoredErrors by instance and message regex', () => {
		const event = createErrorEvent();
		const hint = { originalException: new ResponseError('ECONNREFUSED') };
		expect(beforeSend(event, hint)).toBeNull();
	});

	it('should return null for missing AI assistant sessions', () => {
		const event = createErrorEvent();
		const hint = { originalException: new ResponseError('Session not found') };
		expect(beforeSend(event, hint)).toBeNull();
	});

	it('should not apply ResponseError status filtering to non-ResponseError exceptions', () => {
		const event = createErrorEvent();
		const error = Object.assign(new Error('Plain error with status'), { httpStatusCode: 404 });
		expect(beforeSend(event, { originalException: error })).toEqual(event);
	});

	it('should handle errors with undefined message when matching regex ignoredErrors', () => {
		const event = createErrorEvent();
		const error = Object.assign(new Error(), { message: undefined });
		expect(beforeSend(event, { originalException: error })).toEqual(event);
	});

	it.each([
		'Failed to fetch dynamically imported module: https://example.com/assets/RunDataSearch-abc.js',
		'error loading dynamically imported module: https://example.com/assets/RunDataSearch-abc.js',
		'Importing a module script failed.',
	])('should return null for stale-chunk preload TypeError: %s', (message) => {
		const event = createErrorEvent();
		const hint = { originalException: new TypeError(message) };
		expect(beforeSend(event, hint)).toBeNull();
	});

	it('should report uncaught Error when originalException does not match any ignoredErrors', () => {
		const event = createErrorEvent({
			exception: { values: [{ type: 'Error', value: 'Unexpected render failure' }] },
		});
		const hint = { originalException: new Error('Unexpected render failure') };
		expect(beforeSend(event, hint)).toEqual(event);
	});

	it('keeps only the redacted URL and method on requests and scrubs other event fields', () => {
		const event = createErrorEvent({
			request: {
				url: 'https://app.n8n.cloud/workflow/123?token=secret-token&email=jane@example.com#hash',
				method: 'GET',
				headers: {
					Referer: 'https://example.com/rest?tags[]=prod&search=private',
					Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
					'X-Csrf-Token': 'csrf-value',
					'X-Custom': 'contact jane@example.com',
					'Content-Type': 'application/json',
				},
			},
			breadcrumbs: [
				{
					category: 'fetch',
					message: 'Request by jane@example.com',
					data: {
						url: '/rest/oauth/callback?code=oauth-secret',
						password: 'my-password',
					},
				},
			],
			extra: {
				nodeType: 'n8n-nodes-base.slack',
				contact: 'Reach jane@example.com or +1 (555) 123-4567',
				nested: {
					accessToken: 'raw-access-token',
					endpoint: 'https://api.example.com/v1?key=secret-key',
				},
			},
			exception: {
				values: [
					{
						type: 'Error',
						value:
							'Auth failed for jane@example.com with sk-ant-api03-aaaaaaaaaaaaaaaa at https://api.example.com/hook?token=abc',
					},
				],
			},
		});

		const result = beforeSend(event, { originalException: new Error('Auth failed') });

		expect(result).toEqual({
			request: {
				url: 'https://app.n8n.cloud/workflow/123?token=REDACTED&email=REDACTED',
				method: 'GET',
			},
			breadcrumbs: [
				{
					category: 'fetch',
					message: 'Request by [REDACTED]',
					data: {
						url: '/rest/oauth/callback?code=REDACTED',
						password: '[REDACTED]',
					},
				},
			],
			extra: {
				nodeType: 'n8n-nodes-base.slack',
				contact: 'Reach [REDACTED] or [REDACTED]',
				nested: {
					accessToken: '[REDACTED]',
					endpoint: 'https://api.example.com/v1?key=REDACTED',
				},
			},
			exception: {
				values: [
					{
						type: 'Error',
						value:
							'Auth failed for [REDACTED] with [REDACTED] at https://api.example.com/hook?token=REDACTED',
					},
				],
			},
		});
	});

	it('should handle partial request objects and exceptions without value strings', () => {
		const urlOnlyEvent = createErrorEvent({
			request: {
				url: "https://app.n8n.cloud/rest/workflows?tags[]=prod&search=O'Brien&token=secret",
			},
			exception: { values: [{ type: 'Error' }] },
		});
		const urlOnlyResult = beforeSend(urlOnlyEvent, { originalException: new Error('boom') });
		expect(urlOnlyResult).toEqual({
			request: {
				url: 'https://app.n8n.cloud/rest/workflows?tags%5B%5D=REDACTED&search=REDACTED&token=REDACTED',
			},
			exception: { values: [{ type: 'Error' }] },
		});
	});

	it('should scrub PII and secrets from event.tags while preserving non-string primitives', () => {
		const event = createErrorEvent({
			tags: {
				source: 'ai-builder',
				context: 'Failed for jane@example.com with sk-ant-api03-aaaaaaaaaaaaaaaa',
				apiKey: 'plain-api-key',
				retryCount: 2,
				asyncLoadingError: true,
			},
		});

		const result = beforeSend(event, { originalException: new Error('boom') });

		expect(result?.tags).toEqual({
			source: 'ai-builder',
			context: 'Failed for [REDACTED] with [REDACTED]',
			apiKey: '[REDACTED]',
			retryCount: 2,
			asyncLoadingError: true,
		});
	});

	it.each([
		{ query_string: '?code=private' },
		{ query_string: [['code', 'private']] satisfies Array<[string, string]> },
		{ query_string: { code: 'private' } },
	])('omits request bodies, cookies and separate query data: $query_string', (query) => {
		const event = createErrorEvent({
			request: {
				url: '/rest/workflows',
				data: { name: 'private' },
				cookies: { 'n8n-auth': 'private' },
				...query,
			},
		});

		const result = beforeSend(event, { originalException: new Error('boom') });
		expect(result?.request).toEqual({ url: '/rest/workflows' });
	});
});
