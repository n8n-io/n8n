import type { Logger } from '@n8n/backend-common';
import { QueryFailedError } from '@n8n/typeorm';
import type { ErrorEvent } from '@sentry/core';
import { captureException, init, withIsolationScope } from '@sentry/node';
import type { NodeOptions } from '@sentry/node';
import { AxiosError } from 'axios';
import {
	ApplicationError,
	ExpressionError,
	ManualExecutionCancelledError,
	NodeOperationError,
} from 'n8n-workflow';
import {
	BaseError,
	ConflictError,
	ContentTooLargeError,
	InternalServerError,
	LockedError,
	OperationalError,
	ServiceUnavailableError,
	TooManyRequestsError,
	UnexpectedError,
	UnprocessableRequestError,
	UnsupportedMediaTypeError,
	UserError,
} from '@n8n/errors';
import { ALWAYS_SENSITIVE_HEADERS } from '@n8n/utils/redaction/sensitive-headers';
import type { INode } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
	ErrorReporter,
	MAX_SEEN_ERRORS,
	normalizeFrameFilename,
	shouldReportError,
} from '../error-reporter';

const { isolationScopeMock } = vi.hoisted(() => ({
	isolationScopeMock: {
		clearBreadcrumbs: vi.fn(),
		setSDKProcessingMetadata: vi.fn(),
	},
}));

vi.mock('@sentry/node', () => ({
	init: vi.fn(),
	setTag: vi.fn(),
	setUser: vi.fn(),
	captureException: vi.fn(),
	withIsolationScope: vi.fn((fn: (scope: unknown) => unknown) => fn(isolationScopeMock)),
	eventFiltersIntegration: () => ({ name: 'EventFilters' }),
	functionToStringIntegration: () => ({ name: 'FunctionToString' }),
	linkedErrorsIntegration: () => ({ name: 'LinkedErrors' }),
	onUnhandledRejectionIntegration: () => ({ name: 'OnUnhandledRejection' }),
	contextLinesIntegration: () => ({ name: 'ContextLines' }),
	httpIntegration: () => ({ name: 'Http' }),
	postgresIntegration: () => ({ name: 'Postgres' }),
	redisIntegration: () => ({ name: 'Redis' }),
	expressIntegration: () => ({ name: 'Express' }),
	rewriteFramesIntegration: () => ({ name: 'RewriteFrames' }),
	requestDataIntegration: () => ({ name: 'RequestData' }),
	Integrations: {},
}));

// `init()` bails in the test env; flip the flag so the Sentry wiring can be exercised.
vi.mock('@n8n/backend-common', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/backend-common')>()),
	inTest: false,
}));

const eventLoopBlockIntegrationMock = vi.fn((opts: unknown) => ({
	name: 'EventLoopBlock',
	opts,
}));
vi.mock('@sentry/node-native', () => ({
	eventLoopBlockIntegration: (opts: unknown) => eventLoopBlockIntegrationMock(opts),
}));

vi.mock('@sentry/profiling-node', () => ({
	nodeProfilingIntegration: () => ({ name: 'ProfilingIntegration' }),
}));

vi.spyOn(process, 'on');

describe('normalizeFrameFilename', () => {
	it('rewrites pnpm-nested n8n-core frames to a stable app:/// root', () => {
		const input =
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/n8n-core@file+packages+core_abc123/node_modules/n8n-core/src/execution-engine/workflow-execute.ts';

		expect(normalizeFrameFilename(input)).toBe(
			'app:///n8n-core/src/execution-engine/workflow-execute.ts',
		);
	});

	it('rewrites pnpm-nested n8n-nodes-base frames to a stable app:/// root', () => {
		const input =
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/n8n-nodes-base@1.2.3_xyz789/node_modules/n8n-nodes-base/nodes/HttpRequest/V3/HttpRequestV3.node.ts';

		expect(normalizeFrameFilename(input)).toBe(
			'app:///n8n-nodes-base/nodes/HttpRequest/V3/HttpRequestV3.node.ts',
		);
	});

	it('rewrites pnpm-nested @n8n scoped frames to a stable app:/// root', () => {
		const input =
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/@n8n+n8n-nodes-langchain@1.0.0_peer+hash/node_modules/@n8n/n8n-nodes-langchain/nodes/agents/Agent.node.ts';

		expect(normalizeFrameFilename(input)).toBe(
			'app:///@n8n/n8n-nodes-langchain/nodes/agents/Agent.node.ts',
		);
	});

	it('rewrites cli install-prefix frames (src) to a stable app:/// root', () => {
		const input = '/usr/local/lib/node_modules/n8n/src/commands/start.ts';

		expect(normalizeFrameFilename(input)).toBe('app:///src/commands/start.ts');
	});

	it('rewrites cli install-prefix frames (bin) to a stable app:/// root', () => {
		const input = '/usr/local/lib/node_modules/n8n/bin/n8n';

		expect(normalizeFrameFilename(input)).toBe('app:///bin/n8n');
	});

	it('prefers the pnpm replacement when both segments are present', () => {
		const input =
			'/usr/local/lib/node_modules/n8n/node_modules/.pnpm/n8n-core@file+packages+core_abc123/node_modules/n8n-core/src/foo.ts';

		expect(normalizeFrameFilename(input)).toBe('app:///n8n-core/src/foo.ts');
	});

	it('leaves unrelated frames unchanged', () => {
		const input = '/some/other/path/file.ts';

		expect(normalizeFrameFilename(input)).toBe('/some/other/path/file.ts');
	});

	it('leaves node-internal frames unchanged', () => {
		const input = 'node:internal/process/task_queues';

		expect(normalizeFrameFilename(input)).toBe('node:internal/process/task_queues');
	});

	it('handles pnpm frames not under the cli install prefix (e.g. dev installs)', () => {
		const input =
			'/home/dev/n8n/node_modules/.pnpm/n8n-core@file+packages+core_abc/node_modules/n8n-core/src/x.ts';

		expect(normalizeFrameFilename(input)).toBe('app:///n8n-core/src/x.ts');
	});
});

describe('shouldReportError', () => {
	class TestError extends BaseError {}

	it('keeps a plain error', () => {
		expect(shouldReportError(new Error('boom'))).toBe(true);
	});

	it('drops axios errors', () => {
		expect(shouldReportError(new AxiosError('request failed'))).toBe(false);
	});

	it('drops cancelled executions whatever their level', () => {
		const error = new ManualExecutionCancelledError('123');
		Object.defineProperty(error, 'shouldReport', { value: true });
		error.level = 'error';

		expect(shouldReportError(error)).toBe(false);
	});

	it('drops errors with shouldReport false', () => {
		expect(shouldReportError(new TestError('test', { shouldReport: false }))).toBe(false);
	});

	it.each(['warning', 'info'] as const)('drops %s level errors', (level) => {
		expect(shouldReportError(new TestError('test', { level }))).toBe(false);
	});

	it('drops an error whose cause has a warning level', () => {
		const error = new Error('outer', { cause: new TestError('inner', { level: 'warning' }) });

		expect(shouldReportError(error)).toBe(false);
	});

	it('keeps error level errors', () => {
		expect(shouldReportError(new TestError('test', { level: 'error' }))).toBe(true);
	});
});

describe('ErrorReporter', () => {
	const errorReporter = new ErrorReporter(mock(), mock());
	const event = {} as ErrorEvent;

	describe('beforeSend', () => {
		it('should ignore errors with level warning', async () => {
			const originalException = new ApplicationError('test');
			originalException.level = 'warning';

			expect(await errorReporter.beforeSend(event, { originalException })).toEqual(null);
		});

		it('should keep events with a cause with error level', async () => {
			const cause = new Error('cause-error');
			const originalException = new ApplicationError('test', cause);

			expect(await errorReporter.beforeSend(event, { originalException })).toEqual(event);
		});

		it('should ignore events with error cause with warning level', async () => {
			const cause: Error & { level?: 'warning' } = new Error('cause-error');
			cause.level = 'warning';
			const originalException = new ApplicationError('test', cause);

			expect(await errorReporter.beforeSend(event, { originalException })).toEqual(null);
		});

		it('should set level, extra, and tags from ApplicationError', async () => {
			const originalException = new ApplicationError('Test error', {
				level: 'error',
				extra: { foo: 'bar' },
				tags: { tag1: 'value1' },
			});

			const testEvent = {} as ErrorEvent;

			const result = await errorReporter.beforeSend(testEvent, { originalException });

			expect(result).toEqual({
				level: 'error',
				extra: { foo: 'bar' },
				tags: { tag1: 'value1' },
			});
		});

		it('should deduplicate errors with same stack trace', async () => {
			const originalException = new Error();

			const firstResult = await errorReporter.beforeSend(event, { originalException });
			expect(firstResult).toEqual(event);

			const secondResult = await errorReporter.beforeSend(event, { originalException });
			expect(secondResult).toBeNull();
		});

		it('should deduplicate SDK-captured errors with differing dynamic message IDs on the same stack', async () => {
			const reporter = new ErrorReporter(mock(), mock());
			const createErrorWithId = (id: string) => new Error(`Failed to process workflow ${id}`);
			const [firstError, secondError] = ['wf-1001', 'wf-2002'].map((id) => createErrorWithId(id));

			const firstResult = await reporter.beforeSend(event, {
				originalException: firstError,
			});
			expect(firstResult).toEqual(event);

			const secondResult = await reporter.beforeSend(event, {
				originalException: secondError,
			});
			expect(secondResult).toBeNull();
		});

		it('should handle Promise rejections', async () => {
			const originalException = Promise.reject(new Error());
			originalException.catch(() => {});

			const result = await errorReporter.beforeSend(event, { originalException });

			expect(result).toEqual(event);
		});

		const rejectedAxiosPromise = Promise.reject(new AxiosError());
		rejectedAxiosPromise.catch(() => {});

		test.each([
			['undefined', undefined],
			['null', null],
			['an AxiosError', new AxiosError()],
			['a rejected Promise with AxiosError', rejectedAxiosPromise],
			[
				'a QueryFailedError with SQLITE_FULL',
				new QueryFailedError('', [], new Error('SQLITE_FULL')),
			],
			[
				'a QueryFailedError with SQLITE_IOERR',
				new QueryFailedError('', [], new Error('SQLITE_IOERR')),
			],
			['an ApplicationError with "warning" level', new ApplicationError('', { level: 'warning' })],
			[
				'an Error with ApplicationError as cause with "warning" level',
				new Error('', { cause: new ApplicationError('', { level: 'warning' }) }),
			],
		])('should ignore if originalException is %s', async (_, originalException) => {
			const result = await errorReporter.beforeSend(event, { originalException });
			expect(result).toBeNull();
		});

		describe('beforeSendFilter', () => {
			const newErrorReportedWithBeforeSendFilter = (beforeSendFilter: Mock) => {
				const errorReporter = new ErrorReporter(mock(), mock());
				// @ts-expect-error - beforeSendFilter is private
				errorReporter.beforeSendFilter = beforeSendFilter;
				return errorReporter;
			};

			it('should filter out based on the beforeSendFilter', async () => {
				const beforeSendFilter = vi.fn().mockReturnValue(true);
				const errorReporter = newErrorReportedWithBeforeSendFilter(beforeSendFilter);
				const hint = { originalException: new Error() };

				const result = await errorReporter.beforeSend(event, hint);

				expect(result).toBeNull();
				expect(beforeSendFilter).toHaveBeenCalledWith(event, hint);
			});

			it('should not filter out when beforeSendFilter returns false', async () => {
				const beforeSendFilter = vi.fn().mockReturnValue(false);
				const errorReporter = newErrorReportedWithBeforeSendFilter(beforeSendFilter);
				const hint = { originalException: new Error() };

				const result = await errorReporter.beforeSend(event, hint);

				expect(result).toEqual(event);
				expect(beforeSendFilter).toHaveBeenCalledWith(event, hint);
			});
		});

		describe('BaseError', () => {
			class TestError extends BaseError {}

			it('should drop errors with shouldReport false', async () => {
				const originalException = new TestError('test', { shouldReport: false });

				expect(await errorReporter.beforeSend(event, { originalException })).toEqual(null);
			});

			it('should keep events with shouldReport true', async () => {
				const originalException = new TestError('test', { shouldReport: true });

				expect(await errorReporter.beforeSend(event, { originalException })).toEqual(event);
			});

			it('should set level, extra, and tags from BaseError', async () => {
				const originalException = new TestError('Test error', {
					level: 'error',
					extra: { foo: 'bar' },
					tags: { tag1: 'value1' },
				});

				const testEvent = {} as ErrorEvent;

				const result = await errorReporter.beforeSend(testEvent, { originalException });

				expect(result).toEqual({
					level: 'error',
					extra: { foo: 'bar' },
					tags: {
						packageName: 'core',
						tag1: 'value1',
					},
				});
			});

			it('should preserve a warning level supplied in the capture context', async () => {
				const originalException = new TestError('Test error', { level: 'error' });
				const testEvent = { level: 'warning' } as ErrorEvent;

				const result = await errorReporter.beforeSend(testEvent, { originalException });

				expect(result?.level).toBe('warning');
			});
		});

		// `ExecutionBaseError` (the base of NodeApiError/NodeOperationError/ExpressionError)
		// extends `BaseError`, so these errors are classified by the BaseError branch.
		// Reporting must still be driven by their level, as before the re-parenting.
		describe('ExecutionBaseError subclasses', () => {
			const node = mock<INode>();

			it('should drop warning-level node errors', async () => {
				const originalException = new NodeOperationError(node, 'boom');

				expect(originalException.level).toBe('warning');
				expect(await errorReporter.beforeSend(event, { originalException })).toEqual(null);
			});

			it('should keep error-level node errors', async () => {
				const originalException = new NodeOperationError(node, 'boom', { level: 'error' });

				expect(await errorReporter.beforeSend(event, { originalException })).toEqual(event);
			});

			it('should drop an ExpressionError', async () => {
				const originalException = new ExpressionError('bad expression');

				expect(await errorReporter.beforeSend(event, { originalException })).toEqual(null);
			});
		});

		describe('PII and secret scrubbing', () => {
			it('redacts emails, tokens, sensitive headers, and URL secrets while preserving route paths and stack frames', async () => {
				const reporter = new ErrorReporter(mock(), mock());
				const originalMessage =
					'Failed request for bob@example.com with Bearer error_bearer_secret_12345 and sk-proj-abcdefghijklmnop12345 at https://api.example.com/v1/webhooks/a1b2c3d4e5f6g7h8i9j0?token=url_secret_tok&email=carol@example.com';
				const originalException = new UnexpectedError(originalMessage, {
					extra: {
						headers: {
							Authorization: 'Bearer extra_bearer_secret_1234',
							Cookie: 'n8n-auth=extra_cookie_secret',
							'content-type': 'application/json',
						},
						userEmail: 'dave@example.com',
						apiKey: 'sk-ant-1234567890abcdefgh',
						nested: {
							callbackUrl:
								'https://app.example.com/rest/oauth2/callback?code=oauth_secret_999&sig=hmac_secret_abc',
						},
						workflowId: 'wf-42',
					},
					tags: { component: 'webhook-handler' },
				});
				const stackFrames = [
					{
						filename: 'app:///n8n-core/src/execution-engine/workflow-execute.ts',
						function: 'runNode',
						lineno: 42,
					},
				];
				const testEvent = {
					message: 'Unhandled error for alice@example.com with Bearer msg_bearer_secret_987654',
					exception: {
						values: [
							{
								type: 'UnexpectedError',
								value: originalMessage,
								stacktrace: { frames: stackFrames },
							},
						],
					},
					request: {
						url: 'https://user:hunter2@app.example.com/rest/oauth2/callback?code=req_code_123&token=req_tok_secret&email=eve@example.com#frag_secret',
						headers: {
							Authorization: 'Bearer req_bearer_secret_1234',
							Cookie: 'n8n-auth=req_cookie_secret',
							'x-request-id': 'req-123',
						},
					},
					breadcrumbs: [
						{
							category: 'http',
							message: 'Calling upstream as frank@example.com with Bearer crumb_bearer_secret_5678',
							data: {
								url: 'https://hooks.example.com/webhook/a1b2c3d4e5f6g7h8i9j0?api_key=crumb_api_secret&sig=crumb_sig_secret',
								headers: {
									Authorization: 'Bearer crumb_header_secret_1234',
									Cookie: 'session=crumb_cookie_secret',
									accept: 'application/json',
								},
								method: 'POST',
								status_code: 500,
							},
						},
					],
				} as unknown as ErrorEvent;

				const result = await reporter.beforeSend(testEvent, { originalException });

				expect(result).not.toBeNull();
				const serialized = JSON.stringify(result);
				for (const secret of [
					'alice@example.com',
					'bob@example.com',
					'carol@example.com',
					'dave@example.com',
					'eve@example.com',
					'frank@example.com',
					'msg_bearer_secret_987654',
					'error_bearer_secret_12345',
					'sk-proj-abcdefghijklmnop12345',
					'a1b2c3d4e5f6g7h8i9j0',
					'url_secret_tok',
					'extra_bearer_secret_1234',
					'extra_cookie_secret',
					'sk-ant-1234567890abcdefgh',
					'oauth_secret_999',
					'hmac_secret_abc',
					'hunter2',
					'req_code_123',
					'req_tok_secret',
					'frag_secret',
					'req_bearer_secret_1234',
					'req_cookie_secret',
					'crumb_bearer_secret_5678',
					'crumb_api_secret',
					'crumb_sig_secret',
					'crumb_header_secret_1234',
					'crumb_cookie_secret',
				]) {
					expect(serialized).not.toContain(secret);
				}

				expect(result?.message).toBe('Unhandled error for [REDACTED] with [REDACTED]');
				expect(result?.exception?.values?.[0]?.value).toBe(
					'Failed request for [REDACTED] with [REDACTED] and [REDACTED] at https://api.example.com/v1/webhooks/REDACTED?token=REDACTED&email=REDACTED',
				);
				expect(result?.exception?.values?.[0]?.stacktrace?.frames).toEqual(stackFrames);
				expect(result?.extra).toEqual({
					headers: {
						Authorization: '[REDACTED]',
						Cookie: '[REDACTED]',
						'content-type': 'application/json',
					},
					userEmail: '[REDACTED]',
					apiKey: '[REDACTED]',
					nested: {
						callbackUrl: 'https://app.example.com/rest/oauth2/callback?code=REDACTED&sig=REDACTED',
					},
					workflowId: 'wf-42',
				});
				expect(result?.request?.url).toBe(
					'https://app.example.com/rest/oauth2/callback?code=REDACTED&token=REDACTED&email=REDACTED',
				);
				expect(result?.request?.headers).toEqual({
					Authorization: '[REDACTED]',
					Cookie: '[REDACTED]',
					'x-request-id': 'req-123',
				});
				expect(result?.breadcrumbs?.[0]).toEqual({
					category: 'http',
					message: 'Calling upstream as [REDACTED] with [REDACTED]',
					data: {
						url: 'https://hooks.example.com/webhook/REDACTED?api_key=REDACTED&sig=REDACTED',
						headers: {
							Authorization: '[REDACTED]',
							Cookie: '[REDACTED]',
							accept: 'application/json',
						},
						method: 'POST',
						status_code: 500,
					},
				});
				// Original error message must remain unmodified for callers.
				expect(originalException.message).toBe(originalMessage);
			});

			it('redacts denied query-string parameters across string, record, tuple, and breadcrumb url.query forms', async () => {
				const reporter = new ErrorReporter(mock(), mock());
				const stringEvent = {
					logentry: {
						message: 'Logged failure for grace@example.com with Bearer log_bearer_secret_1234',
					},
					request: {
						url: 'https://app.example.com/rest/oauth2/callback?code=[Filtered]&sig=url_tail_secret',
						headers: {
							'X-Forwarded-For': '203.0.113.10',
							referer: 'https://app.example.com/login?token=ref_tok_secret',
							'x-request-id': 'req-456',
						},
						query_string:
							'?key=qs_key_secret&code=qs_code_secret&sig=qs_sig_secret&auth=qs_auth_secret&session=qs_session_secret&email=qs_email_val&password=qs_pass_secret&token=qs_tok_secret&secret=qs_secret_val&note=heidi%40example.com&flag&bad=%E0%A4%A&page=2',
					},
					breadcrumbs: [
						{
							category: 'http',
							data: {
								url: 'https://app.example.com/rest/oauth2/callback?code=[Filtered]&sig=crumb_tail_secret',
								'url.query':
									'?token=[Filtered]&code=crumb_qs_code&sig=crumb_qs_sig&auth=crumb_qs_auth&page=3',
							},
						},
					],
				} as unknown as ErrorEvent;

				const stringResult = await reporter.beforeSend(stringEvent, {
					originalException: new UnexpectedError('query string test'),
				});

				expect(stringResult).not.toBeNull();
				expect(stringResult?.logentry?.message).toBe(
					'Logged failure for [REDACTED] with [REDACTED]',
				);
				expect(stringResult?.request?.url).toBe(
					'https://app.example.com/rest/oauth2/callback?code=REDACTED&sig=REDACTED',
				);
				expect(stringResult?.request?.headers).toEqual({
					'X-Forwarded-For': '[REDACTED]',
					referer: 'https://app.example.com/login?token=REDACTED',
					'x-request-id': 'req-456',
				});
				expect(stringResult?.request?.query_string).toBe(
					'?key=REDACTED&code=REDACTED&sig=REDACTED&auth=REDACTED&session=REDACTED&email=REDACTED&password=REDACTED&token=REDACTED&secret=REDACTED&note=REDACTED&flag&bad=%E0%A4%A&page=2',
				);
				expect(stringResult?.breadcrumbs?.[0]?.data).toEqual({
					url: 'https://app.example.com/rest/oauth2/callback?code=REDACTED&sig=REDACTED',
					'url.query': '?token=REDACTED&code=REDACTED&sig=REDACTED&auth=REDACTED&page=3',
				});

				const recordEvent = {
					request: {
						query_string: {
							key: 'rec_key_secret',
							code: 'rec_code_secret',
							sig: 'rec_sig_secret',
							auth: 'rec_auth_secret',
							session: 'rec_session_secret',
							email: 'rec_email_val',
							note: 'ivan@example.com',
							page: '2',
						},
					},
				} as unknown as ErrorEvent;

				const recordResult = await reporter.beforeSend(recordEvent, {
					originalException: new UnexpectedError('query record test'),
				});

				expect(recordResult?.request?.query_string).toEqual({
					key: '[REDACTED]',
					code: '[REDACTED]',
					sig: '[REDACTED]',
					auth: '[REDACTED]',
					session: '[REDACTED]',
					email: '[REDACTED]',
					note: '[REDACTED]',
					page: '2',
				});

				const tupleEvent = {
					request: {
						query_string: [
							['code', 'tup_code_secret'],
							['sig', 'tup_sig_secret'],
							['note', 'judy@example.com'],
							['page', '2'],
						],
					},
				} as unknown as ErrorEvent;

				const tupleResult = await reporter.beforeSend(tupleEvent, {
					originalException: new UnexpectedError('query tuple test'),
				});

				expect(tupleResult?.request?.query_string).toEqual([
					['code', '[REDACTED]'],
					['sig', '[REDACTED]'],
					['note', '[REDACTED]'],
					['page', '2'],
				]);

				const filteredQueryEvent = {
					request: {
						query_string: '?token=[Filtered]&page=2',
					},
					breadcrumbs: [
						{
							category: 'http',
							data: {
								'url.query': '?token=[Filtered]&page=2',
							},
						},
					],
				} as unknown as ErrorEvent;

				const filteredQueryResult = await reporter.beforeSend(filteredQueryEvent, {
					originalException: new UnexpectedError('filtered query string test'),
				});

				expect(filteredQueryResult?.request?.query_string).toBe('?token=REDACTED&page=2');
				expect(filteredQueryResult?.breadcrumbs?.[0]?.data).toEqual({
					'url.query': '?token=REDACTED&page=2',
				});
			});

			it('re-encodes redacted query-string values and bare keys so delimiters do not split parameters', async () => {
				const reporter = new ErrorReporter(mock(), mock());
				const eventWithEncodedDelimiters = {
					request: {
						query_string:
							'?note=alice%40example.com%26role%3Dadmin%23frag&alice%40example.com%3D1%26injected&bob@example.com=1&ghp_1234567890abcdefghij1234=val&token_carol%40example.com=secret_val&&page=2',
					},
					breadcrumbs: [
						{
							category: 'http',
							data: {
								'url.query': 'note=bob%40example.com%26next%3D1&dave%40example.com%26x=1&page=3',
							},
						},
						{
							category: 'http',
							data: {
								'url.query': '?',
							},
						},
						{
							category: 'http',
							data: {
								'url.query': '',
							},
						},
					],
				} as unknown as ErrorEvent;

				const result = await reporter.beforeSend(eventWithEncodedDelimiters, {
					originalException: new UnexpectedError('encoded query delimiter test'),
				});

				const expectedQuery =
					'?note=REDACTED%26role%3Dadmin%23frag&REDACTED%3D1%26injected&REDACTED=1&REDACTED=val&REDACTED=REDACTED&&page=2';
				expect(result?.request?.query_string).toBe(expectedQuery);
				const parsedRequestQuery = new URLSearchParams(expectedQuery);
				expect(parsedRequestQuery.get('note')).toBe('REDACTED&role=admin#frag');
				expect(parsedRequestQuery.get('role')).toBeNull();
				expect(parsedRequestQuery.get('injected')).toBeNull();
				expect(parsedRequestQuery.get('page')).toBe('2');

				expect(result?.breadcrumbs?.[0]?.data).toEqual({
					'url.query': 'note=REDACTED%26next%3D1&REDACTED%26x=1&page=3',
				});
				expect(result?.breadcrumbs?.[1]?.data).toEqual({ 'url.query': '?' });
				expect(result?.breadcrumbs?.[2]?.data).toEqual({ 'url.query': '' });
			});

			it('applies the query-key denylist to structured non-string breadcrumb url.query values', async () => {
				const reporter = new ErrorReporter(mock(), mock());
				let deepObject: Record<string, unknown> = { leaf: 'safe' };
				for (let i = 0; i < 9; i++) {
					deepObject = { next: deepObject };
				}
				let depthEightContainer: Record<string, unknown> = {
					note: 'deep@example.com',
					safeNum: 42,
					nestedObj: { hidden: 'secret' },
				};
				for (let i = 0; i < 6; i++) {
					depthEightContainer = { next: depthEightContainer };
				}

				const structuredQueryEvent = {
					breadcrumbs: [
						{
							category: 'http',
							data: {
								'url.query': {
									key: 'crumb_key_secret',
									sig: 'crumb_sig_secret',
									code: 'crumb_code_secret',
									auth: 'crumb_auth_secret',
									session: 'crumb_session_secret',
									email: 'crumb_email_val',
									'eve@example.com': '1',
									note: 'alice@example.com',
									page: 2,
									tags: ['bob@example.com', 'safe'],
									nested: {
										sig: 'nested_sig_secret',
										safe: 'ok',
									},
									deep: deepObject,
									deepAtLimit: depthEightContainer,
								},
							},
						},
						{
							category: 'http',
							data: {
								'url.query': [
									['key', 'tup_key_secret'],
									['sig', 'tup_sig_secret'],
									['frank@example.com', '1'],
									['note', 'carol@example.com'],
									['page', '2'],
								],
							},
						},
						{
							category: 'http',
							data: {
								'url.query': new URLSearchParams({
									key: 'usp_key_secret',
									sig: 'usp_sig_secret',
									page: '4',
								}),
							},
						},
					],
				} as unknown as ErrorEvent;

				const result = await reporter.beforeSend(structuredQueryEvent, {
					originalException: new UnexpectedError('structured breadcrumb url.query test'),
				});

				expect(result?.breadcrumbs?.[0]?.data?.['url.query']).toMatchObject({
					key: '[REDACTED]',
					sig: '[REDACTED]',
					code: '[REDACTED]',
					auth: '[REDACTED]',
					session: '[REDACTED]',
					email: '[REDACTED]',
					'[REDACTED]': '1',
					note: '[REDACTED]',
					page: 2,
					tags: ['[REDACTED]', 'safe'],
					nested: {
						sig: '[REDACTED]',
						safe: 'ok',
					},
				});
				const serializedStructuredQuery = JSON.stringify(
					result?.breadcrumbs?.[0]?.data?.['url.query'],
				);
				expect(serializedStructuredQuery).not.toContain('leaf');
				expect(serializedStructuredQuery).not.toContain('deep@example.com');
				expect(serializedStructuredQuery).not.toContain('hidden');
				expect(
					(result?.breadcrumbs?.[0]?.data?.['url.query'] as Record<string, unknown>)?.deepAtLimit,
				).toEqual({
					next: {
						next: {
							next: {
								next: {
									next: {
										next: {
											note: '[REDACTED]',
											safeNum: 42,
											nestedObj: '[REDACTED]',
										},
									},
								},
							},
						},
					},
				});
				expect(result?.breadcrumbs?.[1]?.data?.['url.query']).toEqual([
					['key', '[REDACTED]'],
					['sig', '[REDACTED]'],
					['[REDACTED]', '1'],
					['note', '[REDACTED]'],
					['page', '2'],
				]);
				expect(result?.breadcrumbs?.[2]?.data?.['url.query']).toBe(
					'key=REDACTED&sig=REDACTED&page=4',
				);
			});

			it('preserves message, stack frames, and safe tags/extra for a clean 5xx UnexpectedError', async () => {
				const reporter = new ErrorReporter(mock(), mock());
				const workflowId = '2tUt1wbLX592XDdX';
				const executionUrl = `https://app.example.com/workflow/${workflowId}/executions/99`;
				const originalException = new UnexpectedError('Failed to persist execution state', {
					extra: { workflowId, executionUrl, statusCode: 500 },
					tags: { component: 'execution-engine' },
				});
				const stackFrames = [
					{
						filename: 'app:///n8n-core/src/execution-engine/workflow-execute.ts',
						function: 'saveExecution',
						lineno: 108,
					},
				];
				const testEvent = {
					exception: {
						values: [
							{
								type: 'UnexpectedError',
								value: 'Failed to persist execution state',
								stacktrace: { frames: stackFrames },
							},
						],
					},
					request: {
						url: `https://app.example.com/rest/workflows/${workflowId}/run`,
					},
					breadcrumbs: [
						{
							category: 'http',
							message: `POST /rest/workflows/${workflowId}/run`,
							data: {
								url: `https://app.example.com/rest/workflows/${workflowId}/run?token=secret_123`,
								status_code: 500,
							},
						},
					],
				} as unknown as ErrorEvent;

				const result = await reporter.beforeSend(testEvent, { originalException });

				expect(result).not.toBeNull();
				expect(result?.level).toBe('error');
				expect(result?.exception?.values?.[0]?.value).toBe('Failed to persist execution state');
				expect(result?.exception?.values?.[0]?.stacktrace?.frames).toEqual(stackFrames);
				expect(result?.tags).toEqual({
					packageName: 'core',
					component: 'execution-engine',
				});
				expect(result?.extra).toEqual({ workflowId, executionUrl, statusCode: 500 });
				expect(result?.request?.url).toBe(
					`https://app.example.com/rest/workflows/${workflowId}/run`,
				);
				expect(result?.breadcrumbs?.[0]?.data).toEqual({
					url: `https://app.example.com/rest/workflows/${workflowId}/run?token=REDACTED`,
					status_code: 500,
				});
			});

			it.each([
				[
					'https://host/rest/x?ids[]=1&state=OPAQUE',
					'https://host/rest/x?ids%5B%5D=REDACTED&state=REDACTED',
				],
				['https://host/rest/x?x=(a)&state=OPAQUE', 'https://host/rest/x?x=REDACTED&state=REDACTED'],
				[
					"https://host/rest/x?filter={a:1}&q=o'reilly&state=OPAQUE#frag_secret",
					'https://host/rest/x?filter=REDACTED&q=REDACTED&state=REDACTED',
				],
				[
					'https://host/rest/items[1]/a1b2c3d4e5f6g7h8i9j0?alice@example.com=1&ids[]=2&state=OPAQUE',
					'https://host/rest/items[1%5D/REDACTED?REDACTED=REDACTED&ids%5B%5D=REDACTED&state=REDACTED',
				],
				[
					'http://[::1]:5678/rest/workflows/a1b2c3d4e5f6g7h8i9j0?ids[]=1&state=OPAQUE',
					'http://[::1]:5678/rest/workflows/REDACTED?ids%5B%5D=REDACTED&state=REDACTED',
				],
				[
					'/rest/workflows/2tUt1wbLX592XDdX/run?ids[]=1&state=OPAQUE#frag_secret',
					'/rest/workflows/2tUt1wbLX592XDdX/run?ids%5B%5D=REDACTED&state=REDACTED',
				],
				['//host/rest/alice@example.com', '//host/rest/[REDACTED]'],
				['http://[invalid]/path?token=secret&state=OPAQUE', '[REDACTED]'],
				['bad https://[invalid]/path', 'bad [REDACTED]]/path'],
				['mailto:alice@example.com', 'mailto:[REDACTED]'],
				['not a url for alice@example.com', 'not a url for [REDACTED]'],
				['', ''],
			])(
				'scrubs request.url and breadcrumb data.url without truncating at URL delimiters: %s',
				async (inputUrl, expectedUrl) => {
					const reporter = new ErrorReporter(mock(), mock());
					const testEvent = {
						request: { url: inputUrl },
						breadcrumbs: [
							{
								category: 'http',
								data: { url: inputUrl, status_code: 500 },
							},
						],
					} as unknown as ErrorEvent;

					const result = await reporter.beforeSend(testEvent, {
						originalException: new UnexpectedError('url delimiter test'),
					});

					expect(result).not.toBeNull();
					expect(result?.request?.url).toBe(expectedUrl);
					expect(result?.breadcrumbs?.[0]?.data).toEqual({
						url: expectedUrl,
						status_code: 500,
					});
				},
			);

			it.each([
				'Token verification failed',
				'Access token verification failed',
				'Changing the Git host URL requires token authentication.',
				'Basic authentication required.',
			])('preserves clean error message %j without false-positive redaction', async (message) => {
				const reporter = new ErrorReporter(mock(), mock());
				const originalException = new UnexpectedError(message);
				const testEvent = {
					message,
					exception: {
						values: [{ type: 'UnexpectedError', value: message }],
					},
				} as unknown as ErrorEvent;

				const result = await reporter.beforeSend(testEvent, { originalException });

				expect(result).not.toBeNull();
				expect(result?.message).toBe(message);
				expect(result?.exception?.values?.[0]?.value).toBe(message);
			});
		});
	});

	describe('getEventLoopBlockIntegration', () => {
		const tags = { server_name: 'test', server_type: 'main' as const };

		beforeEach(() => {
			eventLoopBlockIntegrationMock.mockClear();
		});

		it('passes threshold and maxEventsPerHour through to the Sentry integration', async () => {
			// @ts-expect-error - private method
			await errorReporter.getEventLoopBlockIntegration(tags, 750, 3);

			expect(eventLoopBlockIntegrationMock).toHaveBeenCalledWith({
				threshold: 750,
				maxEventsPerHour: 3,
				staticTags: tags,
			});
		});

		it('omits maxEventsPerHour when not provided (back-compat)', async () => {
			// @ts-expect-error - private method
			await errorReporter.getEventLoopBlockIntegration(tags, 500);

			expect(eventLoopBlockIntegrationMock).toHaveBeenCalledWith({
				threshold: 500,
				staticTags: tags,
			});
		});

		it('omits both options when neither is provided', async () => {
			// @ts-expect-error - private method
			await errorReporter.getEventLoopBlockIntegration(tags);

			expect(eventLoopBlockIntegrationMock).toHaveBeenCalledWith({ staticTags: tags });
		});
	});

	describe('error', () => {
		class BaseErrorStub extends BaseError {}

		let error: ApplicationError;
		let logger: Logger;
		let errorReporter: ErrorReporter;
		const metadata = undefined;

		beforeEach(() => {
			error = new ApplicationError('Test error');
			logger = mock<Logger>();
			errorReporter = new ErrorReporter(logger, mock());
		});

		it('should include stack trace for error-level `ApplicationError`', () => {
			error.level = 'error';
			errorReporter.error(error);
			expect(logger.error).toHaveBeenCalledWith(`Test error\n${error.stack}\n`, metadata);
		});

		it('should exclude stack trace for warning-level `ApplicationError`', () => {
			error.level = 'warning';
			errorReporter.error(error);
			expect(logger.warn).toHaveBeenCalledWith('Test error', metadata);
		});

		it.each([
			{ level: 'info' as const, method: 'info' as const },
			{ level: 'warning' as const, method: 'warn' as const },
			{ level: 'error' as const, method: 'error' as const },
			{ level: 'fatal' as const, method: 'error' as const },
		])(
			'should log a $level-level error and its cause chain with logger.$method',
			({ level, method }) => {
				const cause = new Error('root cause');
				const outer = new BaseErrorStub('outer', { level, cause });

				errorReporter.error(outer);

				expect(logger[method]).toHaveBeenCalledTimes(2);
				expect(logger[method]).toHaveBeenNthCalledWith(
					2,
					`root cause\n${cause.stack}\n`,
					undefined,
				);
				for (const other of ['info', 'warn', 'error'] as const) {
					if (other !== method) expect(logger[other]).not.toHaveBeenCalled();
				}
			},
		);

		it('should log a `UserError` at info level', () => {
			errorReporter.error(new UserError('user mistake'));
			expect(logger.info).toHaveBeenCalledWith('user mistake', undefined);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('should log a warning-level `NodeOperationError` at warn level', () => {
			errorReporter.error(new NodeOperationError(mock<INode>(), 'node failed'));
			expect(logger.warn).toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('should log a generic `Error` reported with `warn()` at warn level', () => {
			const warning = new Error('warning');
			errorReporter.warn(warning);
			expect(logger.warn).toHaveBeenCalledWith(`warning\n${warning.stack}\n`, undefined);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('should prefer a non-error level from the reporting options over the error level', () => {
			errorReporter.error(new UnexpectedError('unexpected'), { level: 'info' });
			expect(logger.info).toHaveBeenCalledTimes(1);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('should use the error level when the reporting options level is `error`', () => {
			errorReporter.error(new UserError('user mistake'), { level: 'error' });
			expect(logger.info).toHaveBeenCalledTimes(1);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it.each([true, undefined])(
			'should log the error when shouldBeLogged is %s',
			(shouldBeLogged) => {
				error.level = 'error';
				errorReporter.error(error, { shouldBeLogged });
				expect(logger.error).toHaveBeenCalledTimes(1);
			},
		);

		it('should not log the error when shouldBeLogged is false', () => {
			error.level = 'error';
			errorReporter.error(error, { shouldBeLogged: false });
			expect(logger.error).toHaveBeenCalledTimes(0);
		});

		it('should include stack trace for generic `Error`', () => {
			const genericError = new Error('Something broke');
			errorReporter.error(genericError);
			expect(logger.error).toHaveBeenCalledWith(
				`Something broke\n${genericError.stack}\n`,
				undefined,
			);
		});

		it('should include stack trace for generic error cause chain', () => {
			const cause = new Error('root cause');
			const outer = new Error('outer', { cause });
			errorReporter.error(outer);
			expect(logger.error).toHaveBeenCalledTimes(2);
			expect(logger.error).toHaveBeenNthCalledWith(1, `outer\n${outer.stack}\n`, undefined);
			expect(logger.error).toHaveBeenNthCalledWith(2, `root cause\n${cause.stack}\n`, undefined);
		});

		it('should stop walking a cause chain that loops back on itself', () => {
			const outer = new Error('outer');
			const inner = new Error('inner', { cause: outer });
			outer.cause = inner;

			errorReporter.error(outer);

			expect(logger.error).toHaveBeenCalledTimes(2);
		});
	});

	describe('isSentryActive', () => {
		it('is inactive without a DSN', async () => {
			const reporter = new ErrorReporter(mock(), mock());
			await reporter.init({ serverType: 'main', release: '1.0.0' } as never);

			expect(reporter.isSentryActive()).toBe(false);
		});

		it('is inactive when the release is older than six weeks', async () => {
			const reporter = new ErrorReporter(mock(), mock());
			await reporter.init({
				serverType: 'main',
				dsn: 'https://fake@sentry.example.com/1',
				release: '1.0.0',
				releaseDate: new Date('2020-01-01'),
			} as never);

			expect(reporter.isSentryActive()).toBe(false);
		});

		it('turns inactive when the release expires while running', async () => {
			vi.useFakeTimers();
			try {
				const reporter = new ErrorReporter(mock(), mock());
				await reporter.init({
					serverType: 'main',
					dsn: 'https://fake@sentry.example.com/1',
					release: '1.0.0',
					releaseDate: new Date(Date.now() - 6 * 7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000),
				} as never);
				expect(reporter.isSentryActive()).toBe(true);

				vi.advanceTimersByTime(24 * 60 * 60 * 1000);

				expect(reporter.isSentryActive()).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('init', () => {
		const initSentry = async (
			options: Partial<Parameters<ErrorReporter['init']>[0]> = {},
		): Promise<NodeOptions> => {
			await new ErrorReporter(mock(), mock()).init({
				serverType: 'main',
				dsn: 'https://fake@sentry.example.com/1',
				release: '1.0.0',
				environment: 'test',
				serverName: 'test-server',
				withEventLoopBlockDetection: false,
				tracesSampleRate: 0,
				profilingEnabled: false,
				...options,
			});
			const [sentryOptions] = vi.mocked(init).mock.lastCall ?? [];
			if (!sentryOptions) throw new Error('Expected Sentry init to be called');
			return sentryOptions;
		};

		const allEligible = { Http: true, Postgres: true, Redis: true, Express: true };

		it.each([
			{
				tracesSampleRate: 0,
				eligibleIntegrations: allEligible,
				expected: [],
				injectsChannels: false,
			},
			{ tracesSampleRate: 0.5, eligibleIntegrations: {}, expected: [], injectsChannels: false },
			{
				tracesSampleRate: 0.5,
				eligibleIntegrations: { Http: true },
				expected: ['Http'],
				injectsChannels: false,
			},
			{
				tracesSampleRate: 0.5,
				eligibleIntegrations: { Postgres: true, Redis: false },
				expected: ['Postgres'],
				injectsChannels: true,
			},
			{
				tracesSampleRate: 0.5,
				eligibleIntegrations: allEligible,
				expected: ['Http', 'Postgres', 'Redis', 'Express'],
				injectsChannels: true,
			},
		])(
			'turns on tracing $expected and runtime channel injection $injectsChannels for traces $tracesSampleRate and $eligibleIntegrations',
			async ({ expected, injectsChannels, ...options }) => {
				const { defaultIntegrations, integrations, enableRuntimeChannelInjection } =
					await initSentry(options);

				expect(defaultIntegrations).toBe(false);
				expect((integrations as Array<{ name: string }>).map(({ name }) => name)).toEqual([
					'EventFilters',
					'FunctionToString',
					'LinkedErrors',
					'OnUnhandledRejection',
					'ContextLines',
					...expected,
					'RewriteFrames',
					'RequestData',
				]);
				expect(enableRuntimeChannelInjection).toBe(injectsChannels);
			},
		);

		it('collects no personal data and denies sensitive headers and query params', async () => {
			const { dataCollection } = await initSentry();
			const expectedQuerySnippets = [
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

			expect(dataCollection?.userInfo).toBe(false);
			expect(dataCollection?.cookies).toBe(false);
			expect(dataCollection?.httpBodies).toEqual([]);
			expect(dataCollection?.httpHeaders).toMatchObject({
				request: {
					deny: expect.arrayContaining(['forwarded', ...ALWAYS_SENSITIVE_HEADERS]),
				},
				response: {
					deny: expect.arrayContaining(['forwarded', ...ALWAYS_SENSITIVE_HEADERS]),
				},
			});
			expect(dataCollection?.urlQueryParams).toMatchObject({
				deny: expect.arrayContaining([
					'forwarded',
					...ALWAYS_SENSITIVE_HEADERS,
					...expectedQuerySnippets,
				]),
			});
		});

		it('does not keep the process alive for the release expiry check', async () => {
			const setTimeoutSpy = vi.spyOn(global, 'setTimeout');

			await initSentry({ releaseDate: new Date() });

			const timer = setTimeoutSpy.mock.results.at(-1)?.value as unknown as NodeJS.Timeout;
			clearTimeout(timer);
			expect(timer.hasRef()).toBe(false);
		});

		it('profiles every traced request in every process when profiling is on', async () => {
			const options = await initSentry({ tracesSampleRate: 0.5, profilingEnabled: true });

			expect(options).toMatchObject({ profileSessionSampleRate: 1, profileLifecycle: 'trace' });
		});
	});

	describe('error with Sentry initialized', () => {
		const sentryErrorReporter = new ErrorReporter(mock(), mock());

		beforeAll(async () => {
			await sentryErrorReporter.init({
				serverType: 'main',
				dsn: 'https://fake@sentry.example.com/1',
				release: '1.0.0',
				environment: 'test',
				serverName: 'test-server',
				withEventLoopBlockDetection: false,
				tracesSampleRate: 0,
				profilingEnabled: false,
			});
		});

		beforeEach(() => {
			vi.mocked(captureException).mockClear();
			vi.mocked(withIsolationScope).mockClear();
			isolationScopeMock.clearBreadcrumbs.mockClear();
			isolationScopeMock.setSDKProcessingMetadata.mockClear();
		});

		it('is active once Sentry is set up', () => {
			expect(sentryErrorReporter.isSentryActive()).toBe(true);
		});

		it('captures on the ambient scope by default', () => {
			const error = new Error('boom');

			sentryErrorReporter.error(error);

			expect(captureException).toHaveBeenCalledWith(error, undefined);
			expect(withIsolationScope).not.toHaveBeenCalled();
		});

		it('captures in a forked isolation scope without request metadata when shouldIsolate is set', () => {
			const error = new Error('boom');

			sentryErrorReporter.error(error, { shouldIsolate: true });

			expect(withIsolationScope).toHaveBeenCalledTimes(1);
			expect(isolationScopeMock.clearBreadcrumbs).toHaveBeenCalledTimes(1);
			expect(isolationScopeMock.setSDKProcessingMetadata).toHaveBeenCalledWith({
				normalizedRequest: undefined,
				ipAddress: undefined,
			});
			expect(captureException).toHaveBeenCalledWith(error, { shouldIsolate: true });
		});

		it('captures an info message in a forked isolation scope when shouldIsolate is set', () => {
			sentryErrorReporter.info('message', { shouldIsolate: true });

			expect(withIsolationScope).toHaveBeenCalledTimes(1);
			expect(isolationScopeMock.clearBreadcrumbs).toHaveBeenCalledTimes(1);
			expect(captureException).toHaveBeenCalledWith('message', {
				shouldIsolate: true,
				level: 'info',
			});
		});

		it('passes the fingerprint to Sentry', () => {
			sentryErrorReporter.info('message', { fingerprint: ['group', 'key'] });

			expect(captureException).toHaveBeenCalledWith('message', {
				fingerprint: ['group', 'key'],
				level: 'info',
			});
		});

		describe('pre-capture filtering', () => {
			const node = mock<INode>();
			let reporter: ErrorReporter;
			const suiteUncaughtListeners: NodeJS.UncaughtExceptionListener[] = [];
			const testUncaughtListeners: NodeJS.UncaughtExceptionListener[] = [];

			const createInitializedReporter = async (
				options: Partial<Parameters<ErrorReporter['init']>[0]> = {},
				bucket = testUncaughtListeners,
			) => {
				const beforeListeners = new Set(process.listeners('uncaughtException'));
				const instance = new ErrorReporter(mock(), mock());
				await instance.init({
					serverType: 'main',
					dsn: 'https://fake@sentry.example.com/1',
					release: '1.0.0',
					environment: 'test',
					serverName: 'test-server',
					withEventLoopBlockDetection: false,
					tracesSampleRate: 0,
					profilingEnabled: false,
					...options,
				});
				for (const listener of process.listeners('uncaughtException')) {
					if (!beforeListeners.has(listener)) {
						bucket.push(listener);
					}
				}
				return instance;
			};

			beforeAll(async () => {
				reporter = await createInitializedReporter({}, suiteUncaughtListeners);
			});

			afterEach(() => {
				for (const listener of testUncaughtListeners) {
					process.off('uncaughtException', listener);
				}
				testUncaughtListeners.length = 0;
			});

			afterAll(() => {
				for (const listener of suiteUncaughtListeners) {
					process.off('uncaughtException', listener);
				}
				suiteUncaughtListeners.length = 0;
			});

			beforeEach(() => {
				vi.mocked(captureException).mockClear();
				vi.mocked(withIsolationScope).mockClear();
			});

			it.each([
				['UserError', () => new UserError('Invalid input')],
				['OperationalError', () => new OperationalError('Transient failure')],
				['NodeOperationError', () => new NodeOperationError(node, 'Node failed')],
				['AxiosError', () => new AxiosError('Request failed')],
				[
					'SQLITE_FULL QueryFailedError',
					() => new QueryFailedError('', [], new Error('SQLITE_FULL')),
				],
				[
					'SQLITE_IOERR QueryFailedError',
					() => new QueryFailedError('', [], new Error('SQLITE_IOERR')),
				],
				[
					'BaseError with shouldReport false',
					() => new UnexpectedError('suppressed', { shouldReport: false }),
				],
				[
					'ApplicationError with warning level',
					() => new ApplicationError('warn', { level: 'warning' }),
				],
				['ApplicationError with info level', () => new ApplicationError('info', { level: 'info' })],
				[
					'Error with warning-level cause',
					() => new Error('wrapper', { cause: new OperationalError('inner') }),
				],
				[
					'Error with info-level cause',
					() => new Error('wrapper', { cause: new UserError('inner') }),
				],
				['409 ConflictError', () => new ConflictError('Conflict')],
				['413 ContentTooLargeError', () => new ContentTooLargeError('Too large')],
				['415 UnsupportedMediaTypeError', () => new UnsupportedMediaTypeError('Unsupported')],
				['422 UnprocessableRequestError', () => new UnprocessableRequestError('Unprocessable')],
				['423 LockedError', () => new LockedError('Locked')],
				['429 TooManyRequestsError', () => new TooManyRequestsError('Rate limited')],
				['503 ServiceUnavailableError', () => new ServiceUnavailableError('Unavailable')],
			])('never calls captureException for %s', (_label, createError) => {
				reporter.error(createError());

				expect(captureException).not.toHaveBeenCalled();
				expect(withIsolationScope).not.toHaveBeenCalled();
			});

			it('deduplicates errors with differing dynamic message IDs before calling captureException', () => {
				const buildError = (id: string) => new Error(`Execution ${id} failed`);

				for (const id of ['exec-1', 'exec-2']) {
					reporter.error(buildError(id));
				}

				expect(captureException).toHaveBeenCalledTimes(1);
			});

			it('deduplicates errors with differing multiline dynamic messages before calling captureException', () => {
				const buildError = (id: string) => new Error(`Workflow ${id} failed\ndetail: ${id}`);

				for (const id of ['wf-1', 'wf-2']) {
					reporter.error(buildError(id));
				}

				expect(captureException).toHaveBeenCalledTimes(1);
			});

			it('bounds seenErrors and evicts the least-recently-used stack hash', async () => {
				const boundedReporter = await createInitializedReporter();
				const makeErrorWithFrame = (index: number) => {
					const err = new Error(`Error #${index}`);
					err.stack = `Error: Error #${index}\n    at handler (/app/src/handler.ts:${index}:1)`;
					return err;
				};

				// Fill cache to capacity with entries 0..(MAX_SEEN_ERRORS - 1)
				for (let i = 0; i < MAX_SEEN_ERRORS; i++) {
					boundedReporter.error(makeErrorWithFrame(i));
				}
				expect(captureException).toHaveBeenCalledTimes(MAX_SEEN_ERRORS);

				// Hit entry 0 after the fill so it becomes most-recently-used (entry 1 is now LRU)
				boundedReporter.error(makeErrorWithFrame(0));
				expect(captureException).toHaveBeenCalledTimes(MAX_SEEN_ERRORS);

				// Adding one more distinct stack evicts entry 1 (LRU), not entry 0
				boundedReporter.error(makeErrorWithFrame(MAX_SEEN_ERRORS));
				expect(captureException).toHaveBeenCalledTimes(MAX_SEEN_ERRORS + 1);

				// Entry 0 is still cached and suppressed before captureException
				boundedReporter.error(makeErrorWithFrame(0));
				expect(captureException).toHaveBeenCalledTimes(MAX_SEEN_ERRORS + 1);

				// Entry 1 was evicted, so reporting it again calls captureException
				boundedReporter.error(makeErrorWithFrame(1));
				expect(captureException).toHaveBeenCalledTimes(MAX_SEEN_ERRORS + 2);
			});

			it('rolls back deduplication reservation when beforeSendFilter drops the event', async () => {
				const beforeSendFilter = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
				const filteredReporter = await createInitializedReporter({ beforeSendFilter });
				const buildError = (id: string) => new Error(`Execution ${id} failed`);
				const [firstError, secondError, thirdError] = ['1', '2', '3'].map((id) => buildError(id));

				filteredReporter.error(firstError);
				expect(captureException).toHaveBeenCalledTimes(1);

				const firstResult = await filteredReporter.beforeSend({} as ErrorEvent, {
					originalException: firstError,
				});
				expect(firstResult).toBeNull();

				// Because the first error was dropped, the second error with the same stack must still be captured
				filteredReporter.error(secondError);
				expect(captureException).toHaveBeenCalledTimes(2);

				const secondResult = await filteredReporter.beforeSend({} as ErrorEvent, {
					originalException: secondError,
				});
				expect(secondResult).not.toBeNull();

				// Once sent, a third error with the same stack is deduplicated before captureException
				filteredReporter.error(thirdError);
				expect(captureException).toHaveBeenCalledTimes(2);
			});

			it('rolls back deduplication reservation when beforeSendFilter throws', async () => {
				const beforeSendFilter = vi
					.fn()
					.mockImplementationOnce(() => {
						throw new Error('filter failed');
					})
					.mockReturnValueOnce(false);
				const filteredReporter = await createInitializedReporter({ beforeSendFilter });
				const buildError = (id: string) => new Error(`Run ${id} failed`);
				const [firstError, secondError] = ['1', '2'].map((id) => buildError(id));

				filteredReporter.error(firstError);
				expect(captureException).toHaveBeenCalledTimes(1);

				await expect(
					filteredReporter.beforeSend({} as ErrorEvent, { originalException: firstError }),
				).rejects.toThrow('filter failed');

				filteredReporter.error(secondError);
				expect(captureException).toHaveBeenCalledTimes(2);
			});

			it('rolls back deduplication reservation when beforeSend drops an error via shouldReportError', async () => {
				const filteredReporter = await createInitializedReporter();
				const buildError = (id: string) => new ApplicationError(`Run ${id} failed`);
				const [firstError, secondError] = ['1', '2'].map((id) => buildError(id));

				filteredReporter.error(firstError);
				expect(captureException).toHaveBeenCalledTimes(1);

				firstError.level = 'warning';
				const firstResult = await filteredReporter.beforeSend({} as ErrorEvent, {
					originalException: firstError,
				});
				expect(firstResult).toBeNull();

				filteredReporter.error(secondError);
				expect(captureException).toHaveBeenCalledTimes(2);
			});

			it('rolls back deduplication reservation when captureException throws', async () => {
				const throwingReporter = await createInitializedReporter();
				const buildError = (id: string) => new Error(`Capture ${id} failed`);
				const [firstError, secondError] = ['1', '2'].map((id) => buildError(id));

				vi.mocked(captureException).mockImplementationOnce(() => {
					throw new Error('sentry failed');
				});

				expect(() => throwingReporter.error(firstError)).toThrow('sentry failed');

				throwingReporter.error(secondError);
				expect(captureException).toHaveBeenCalledTimes(2);
			});

			it('does not clear an existing sent deduplication entry when beforeSendFilter drops an SDK-captured error', async () => {
				const beforeSendFilter = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
				const filteredReporter = await createInitializedReporter({ beforeSendFilter });
				const buildError = (id: string) => new Error(`Sent ${id} failed`);
				const [sentError, sdkFilteredError, laterError] = ['1', '2', '3'].map((id) =>
					buildError(id),
				);

				filteredReporter.error(sentError);
				expect(captureException).toHaveBeenCalledTimes(1);
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, { originalException: sentError }),
				).not.toBeNull();

				// SDK-captured error (bypassing reporter.error) dropped by beforeSendFilter
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, {
						originalException: sdkFilteredError,
					}),
				).toBeNull();

				// Existing sent deduplication entry must remain intact
				filteredReporter.error(laterError);
				expect(captureException).toHaveBeenCalledTimes(1);
			});

			it('does not clear a newer reservation when an older evicted reservation is released', async () => {
				const beforeSendFilter = vi
					.fn()
					.mockReturnValueOnce(false) // secondError is kept
					.mockReturnValueOnce(true); // stale firstError is dropped after eviction
				const filteredReporter = await createInitializedReporter({ beforeSendFilter });
				const makeTargetError = (id: string) => {
					const err = new Error(`Target ${id}`);
					err.stack = `Error: Target ${id}\n    at target (/app/src/target.ts:1:1)`;
					return err;
				};
				const makeFillerError = (index: number) => {
					const err = new Error(`Filler #${index}`);
					err.stack = `Error: Filler #${index}\n    at filler (/app/src/filler.ts:${index}:1)`;
					return err;
				};

				const firstError = makeTargetError('1');
				const secondError = makeTargetError('2');
				const thirdError = makeTargetError('3');

				// Reserve firstError in seenErrors
				filteredReporter.error(firstError);
				expect(captureException).toHaveBeenCalledTimes(1);

				// Evict firstError's hash from seenErrors before its beforeSend completes
				for (let i = 0; i < MAX_SEEN_ERRORS; i++) {
					filteredReporter.error(makeFillerError(i));
				}
				expect(captureException).toHaveBeenCalledTimes(1 + MAX_SEEN_ERRORS);

				// Reserve and send secondError for the same stack hash with a new token
				filteredReporter.error(secondError);
				expect(captureException).toHaveBeenCalledTimes(2 + MAX_SEEN_ERRORS);
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, { originalException: secondError }),
				).not.toBeNull();

				// Dropping the stale firstError must not clear secondError's deduplication entry
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, { originalException: firstError }),
				).toBeNull();

				// Existing deduplication entry from secondError must remain intact
				filteredReporter.error(thirdError);
				expect(captureException).toHaveBeenCalledTimes(2 + MAX_SEEN_ERRORS);
			});

			it('does not refresh LRU recency when releasing a stale evicted reservation', async () => {
				const beforeSendFilter = vi
					.fn()
					.mockReturnValueOnce(false) // secondError is kept
					.mockReturnValueOnce(true); // stale firstError is dropped after eviction
				const filteredReporter = await createInitializedReporter({ beforeSendFilter });
				const makeTargetError = (id: string) => {
					const err = new Error(`Target ${id}`);
					err.stack = `Error: Target ${id}\n    at target (/app/src/target.ts:1:1)`;
					return err;
				};
				const makeFillerError = (index: number) => {
					const err = new Error(`Filler #${index}`);
					err.stack = `Error: Filler #${index}\n    at filler (/app/src/filler.ts:${index}:1)`;
					return err;
				};

				const firstError = makeTargetError('1');
				const secondError = makeTargetError('2');

				// Reserve firstError and evict its hash from seenErrors
				filteredReporter.error(firstError);
				for (let i = 0; i < MAX_SEEN_ERRORS; i++) {
					filteredReporter.error(makeFillerError(i));
				}

				// Reserve and send secondError for the same stack hash
				filteredReporter.error(secondError);
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, { originalException: secondError }),
				).not.toBeNull();

				// Add MAX_SEEN_ERRORS - 1 more distinct entries so secondError is now the LRU entry
				// and filler `MAX_SEEN_ERRORS` is the next-oldest entry
				for (let i = 0; i < MAX_SEEN_ERRORS - 1; i++) {
					filteredReporter.error(makeFillerError(MAX_SEEN_ERRORS + i));
				}
				const callsBeforeStaleRelease = vi.mocked(captureException).mock.calls.length;

				// Dropping stale firstError must not bump secondError's LRU recency
				expect(
					await filteredReporter.beforeSend({} as ErrorEvent, { originalException: firstError }),
				).toBeNull();

				// Inserting one more distinct error should evict secondError (LRU), not filler MAX_SEEN_ERRORS
				filteredReporter.error(makeFillerError(2 * MAX_SEEN_ERRORS));
				expect(captureException).toHaveBeenCalledTimes(callsBeforeStaleRelease + 1);

				// Filler MAX_SEEN_ERRORS must still be cached (not evicted)
				filteredReporter.error(makeFillerError(MAX_SEEN_ERRORS));
				expect(captureException).toHaveBeenCalledTimes(callsBeforeStaleRelease + 1);

				// Target stack (secondError) was evicted as expected, so reporting it again captures
				filteredReporter.error(makeTargetError('3'));
				expect(captureException).toHaveBeenCalledTimes(callsBeforeStaleRelease + 2);
			});

			it('handles errors without standard V8 stack frames or without a stack trace', async () => {
				const customReporter = await createInitializedReporter();

				const customStackA = new Error('msg A');
				customStackA.stack = 'Error: msg A\nframe1@app.js:10:5';
				const customStackB = new Error('msg B');
				customStackB.stack = 'Error: msg B\nframe1@app.js:10:5';

				customReporter.error(customStackA);
				customReporter.error(customStackB);
				expect(captureException).toHaveBeenCalledTimes(1);

				const singleLineStack = new Error('single');
				singleLineStack.stack = 'Error: single';
				customReporter.error(singleLineStack);
				expect(captureException).toHaveBeenCalledTimes(2);

				const noStack = new Error('no stack');
				noStack.stack = undefined;
				customReporter.error(noStack);
				customReporter.error(noStack);
				expect(captureException).toHaveBeenCalledTimes(4);

				const stringResult = await customReporter.beforeSend({} as ErrorEvent, {
					originalException: 'raw message',
				});
				expect(stringResult).not.toBeNull();
			});

			it.each([
				['500 InternalServerError', () => new InternalServerError('Database failed')],
				['UnexpectedError', () => new UnexpectedError('Invariant violated')],
				['uncaught Error', () => new Error('Unexpected failure')],
			])(
				'control case: calls captureException and returns non-null from beforeSend for %s',
				async (_label, createError) => {
					const error = createError();
					const testEvent = {} as ErrorEvent;

					reporter.error(error);

					expect(captureException).toHaveBeenCalledTimes(1);
					expect(captureException).toHaveBeenCalledWith(error, undefined);

					const result = await reporter.beforeSend(testEvent, { originalException: error });
					expect(result).not.toBeNull();
				},
			);
		});
	});
});
