import { ConflictError, InternalServerError, UnexpectedError, UserError } from '@n8n/errors';
import type { ContextManager, TextMapPropagator, TracerProvider } from '@opentelemetry/api';
import { context, propagation, trace } from '@opentelemetry/api';
import type { Breadcrumb, ErrorEvent, TransactionEvent } from '@sentry/core';
import {
	addBreadcrumb,
	close,
	continueTrace,
	flush,
	getClient,
	getIsolationScope,
	startInactiveSpan,
	startSpan,
} from '@sentry/node';
import { AxiosError } from 'axios';
import { createServer, get, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mock } from 'vitest-mock-extended';

import { ErrorReporter } from '../error-reporter';

vi.mock('@n8n/backend-common', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/backend-common')>()),
	inTest: false,
}));

async function initSentry(
	tracesSampleRate: number,
	options: Partial<Parameters<ErrorReporter['init']>[0]> = {},
) {
	const reporter = new ErrorReporter(mock(), mock());
	await reporter.init({
		serverType: 'main',
		dsn: 'http://public@127.0.0.1:9/1',
		release: 'n8n@test',
		environment: 'test',
		serverName: 'test-server',
		withEventLoopBlockDetection: false,
		tracesSampleRate,
		profilingEnabled: false,
		...options,
	});
	return reporter;
}

function collectTransactions() {
	const transactions: TransactionEvent[] = [];
	getClient()?.on('beforeEnvelope', ([, items]) => {
		for (const [header, item] of items) {
			if (header.type === 'transaction') transactions.push(item as TransactionEvent);
		}
	});
	return transactions;
}

function collectErrorEvents() {
	const events: ErrorEvent[] = [];
	getClient()?.on('beforeEnvelope', ([, items]) => {
		for (const [header, item] of items) {
			if (header.type === 'event') events.push(item as ErrorEvent);
		}
	});
	return events;
}

async function sendRequest(): Promise<IncomingHttpHeaders> {
	return await sendRequestWithOptions('/');
}

async function sendRequestWithOptions(
	path: string,
	requestHeaders?: Record<string, string>,
	responseHeaders?: Record<string, string>,
): Promise<IncomingHttpHeaders> {
	let headers: IncomingHttpHeaders = {};
	const server = createServer((req, res) => {
		headers = req.headers;
		if (responseHeaders) {
			for (const [key, value] of Object.entries(responseHeaders)) {
				res.setHeader(key, value);
			}
		}
		res.end();
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		const { port } = server.address() as AddressInfo;
		await new Promise<void>((resolve, reject) => {
			get(`http://127.0.0.1:${port}${path}`, { headers: requestHeaders }, (res) =>
				res.resume().on('end', resolve),
			).on('error', reject);
		});
	} finally {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	}
	return headers;
}

describe('ErrorReporter with the real Sentry SDK', () => {
	afterEach(async () => {
		await close(0);
		trace.disable();
		context.disable();
		propagation.disable();
	});

	it('leaves the global OpenTelemetry setup to n8n', async () => {
		await initSentry(1);

		expect(trace.setGlobalTracerProvider(mock<TracerProvider>())).toBe(true);
		expect(context.setGlobalContextManager(mock<ContextManager>())).toBe(true);
		expect(propagation.setGlobalPropagator(mock<TextMapPropagator>())).toBe(true);
	});

	it('drops Express middleware spans and moves their children to the parent span', async () => {
		await initSentry(1);
		const transactions = collectTransactions();

		startSpan({ name: 'GET /rest/workflows', op: 'http.server', forceTransaction: true }, () => {
			startSpan({ name: 'jsonParser', op: 'middleware' }, () => {
				startSpan({ name: 'load workflows', op: 'function' }, () => {});
			});
		});
		await flush(1000);

		const [transaction] = transactions;
		expect(transaction.spans?.map(({ op, parent_span_id }) => ({ op, parent_span_id }))).toEqual([
			{ op: 'function', parent_span_id: transaction.contexts?.trace?.span_id },
		]);
	});

	it('sends no span of a replaced transaction, also when the span ends after the transaction', async () => {
		const reporter = await initSentry(1, { slowSpanThresholdMs: 0 });
		const transactions = collectTransactions();
		const requestWithLateCall = async (name: string, onStart: () => void) => {
			const lateCall = startSpan({ name, op: 'http.server', forceTransaction: true }, () => {
				onStart();
				return startInactiveSpan({ name: `late call of ${name}`, op: 'http.client' });
			});
			await flush(1000);
			lateCall.end();
			await flush(1000);
		};

		await requestWithLateCall('replaced', () => reporter.skipActiveTransaction());
		await requestWithLateCall('normal', () => {});

		expect(transactions.map(({ transaction }) => transaction)).toEqual([
			'normal',
			'late call of normal',
		]);
	});

	it('adds no Sentry trace headers to outgoing requests in a sampled trace', async () => {
		await initSentry(1, { eligibleIntegrations: { Http: true }, slowSpanThresholdMs: 0 });
		const transactions = collectTransactions();

		const headers = await startSpan({ name: 'run workflow', forceTransaction: true }, sendRequest);
		await flush(1000);

		const workflowTransaction = transactions.find(
			({ transaction }) => transaction === 'run workflow',
		);
		expect(workflowTransaction?.spans?.map(({ op }) => op)).toContain('http.client');
		expect(headers['sentry-trace']).toBeUndefined();
		expect(headers.baggage).toBeUndefined();
	});

	it('adds no Sentry trace headers to outgoing requests in an unsampled trace', async () => {
		await initSentry(1, { eligibleIntegrations: { Http: true } });
		const unsampledParent = `${'a'.repeat(32)}-${'b'.repeat(16)}-0`;
		const breadcrumbs: Breadcrumb[] = [];
		getClient()?.on('beforeAddBreadcrumb', (breadcrumb) => breadcrumbs.push(breadcrumb));

		const headers = await continueTrace(
			{ sentryTrace: unsampledParent, baggage: undefined },
			async () => await startSpan({ name: 'run workflow' }, sendRequest),
		);

		expect(breadcrumbs.map(({ category }) => category)).toContain('http');
		expect(headers['sentry-trace']).toBeUndefined();
		expect(headers.baggage).toBeUndefined();
	});

	it('redacts PII, tokens, headers, and URL secrets in emitted error envelopes', async () => {
		const reporter = await initSentry(0);
		const events = collectErrorEvents();
		const threadId = 'thread@example.com';
		const context = { source: 'instance-ai', threadId, runId: 'run-1' };
		const tags = { component: 'instance-ai-run', ...context };

		getIsolationScope().clearBreadcrumbs();
		getIsolationScope().setSDKProcessingMetadata({
			normalizedRequest: {
				url: 'https://app.example.com/rest/oauth2/callback?ids[]=1&code=oauth_code_secret&token=req_tok_secret&email=alice@example.com&state=oauth_state_secret',
				method: 'GET',
				headers: {
					authorization: 'Bearer sdk_req_bearer_secret',
					cookie: 'n8n-auth=sdk_req_cookie_secret',
				},
			},
		});
		addBreadcrumb({
			category: 'http',
			message: 'Request for bob@example.com with Bearer crumb_bearer_secret_1234',
			data: {
				url: 'https://hooks.example.com/webhook/a1b2c3d4e5f6g7h8i9j0?x=(a)&api_key=crumb_key_secret&sig=crumb_sig_secret&state=crumb_state_secret',
				headers: {
					Authorization: 'Bearer crumb_header_secret_1234',
					Cookie: 'session=crumb_cookie_secret',
				},
				method: 'POST',
			},
		});

		reporter.error(
			new UnexpectedError(
				'Failed sync for carol@example.com using Bearer err_bearer_secret_1234 and sk-proj-abcdefghijklmnop12345',
				{
					extra: {
						headers: {
							Authorization: 'Bearer extra_bearer_secret_1234',
							Cookie: 'n8n-auth=extra_cookie_secret',
						},
						contactEmail: 'dave@example.com',
						workflowId: 'wf-7',
					},
				},
			),
			{ tags, extra: context },
		);
		await flush(1000);

		expect(events).toHaveLength(1);
		const [event] = events;
		expect(JSON.stringify(event)).not.toContain(threadId);
		expect(event.tags).toMatchObject({
			component: 'instance-ai-run',
			threadId: '[REDACTED]',
			runId: 'run-1',
		});
		expect(tags.threadId).toBe(threadId);
		expect(context.threadId).toBe(threadId);

		// Exclude stacktrace source-context lines (which quote this test file's own source).
		const serializedWithoutContextLines = JSON.stringify({
			...event,
			exception: {
				values: event.exception?.values?.map(({ stacktrace: _stacktrace, ...rest }) => rest),
			},
		});

		for (const secret of [
			'alice@example.com',
			'bob@example.com',
			'carol@example.com',
			'dave@example.com',
			'oauth_code_secret',
			'req_tok_secret',
			'oauth_state_secret',
			'sdk_req_bearer_secret',
			'sdk_req_cookie_secret',
			'crumb_bearer_secret_1234',
			'a1b2c3d4e5f6g7h8i9j0',
			'crumb_key_secret',
			'crumb_sig_secret',
			'crumb_state_secret',
			'crumb_header_secret_1234',
			'crumb_cookie_secret',
			'err_bearer_secret_1234',
			'sk-proj-abcdefghijklmnop12345',
			'extra_bearer_secret_1234',
			'extra_cookie_secret',
		]) {
			expect(serializedWithoutContextLines).not.toContain(secret);
		}

		expect(event.exception?.values?.[0]?.value).toBe(
			'Failed sync for [REDACTED] using [REDACTED] and [REDACTED]',
		);
		expect(event.exception?.values?.[0]?.stacktrace?.frames?.length).toBeGreaterThan(0);
		expect(event.request?.url).toBe(
			'https://app.example.com/rest/oauth2/callback?ids%5B%5D=REDACTED&code=REDACTED&token=REDACTED&email=REDACTED&state=REDACTED',
		);
		expect(event.request?.headers).toBeUndefined();
		expect(event.extra).toEqual({
			source: 'instance-ai',
			threadId: '[REDACTED]',
			runId: 'run-1',
			headers: {
				Authorization: '[REDACTED]',
				Cookie: '[REDACTED]',
			},
			contactEmail: '[REDACTED]',
			workflowId: 'wf-7',
		});
		expect(event.breadcrumbs?.at(-1)).toMatchObject({
			category: 'http',
			message: 'Request for [REDACTED] with [REDACTED]',
			data: {
				url: 'https://hooks.example.com/webhook/REDACTED?x=REDACTED&api_key=REDACTED&sig=REDACTED&state=REDACTED',
				headers: {
					Authorization: '[REDACTED]',
					Cookie: '[REDACTED]',
				},
				method: 'POST',
			},
		});
	});

	it('filters sensitive headers and query params in HTTP instrumentation via dataCollection', async () => {
		await initSentry(1, { eligibleIntegrations: { Http: true }, slowSpanThresholdMs: 0 });
		const transactions = collectTransactions();
		const breadcrumbs: Breadcrumb[] = [];
		getClient()?.on('beforeAddBreadcrumb', (breadcrumb) => breadcrumbs.push(breadcrumb));

		await startSpan({ name: 'run workflow', forceTransaction: true }, async () => {
			await sendRequestWithOptions(
				'/rest/oauth2/callback?token=qs_tok_secret&code=qs_code_secret&email=alice@example.com&sig=qs_sig_secret&page=2',
				{
					Authorization: 'Bearer http_header_secret_1234',
					Cookie: 'n8n-auth=http_cookie_secret',
				},
				{
					'Set-Cookie': 'n8n-auth=resp_cookie_secret',
				},
			);
		});
		await flush(1000);

		const serializedTransactions = JSON.stringify(transactions);
		const serializedBreadcrumbs = JSON.stringify(breadcrumbs);

		for (const secret of [
			'qs_tok_secret',
			'qs_code_secret',
			'alice@example.com',
			'qs_sig_secret',
			'http_header_secret_1234',
			'http_cookie_secret',
			'resp_cookie_secret',
		]) {
			expect(serializedTransactions).not.toContain(secret);
			expect(serializedBreadcrumbs).not.toContain(secret);
		}

		const httpBreadcrumb = breadcrumbs.find(({ category }) => category === 'http');
		expect(httpBreadcrumb?.data?.['url.query']).toContain('page=2');
		expect(httpBreadcrumb?.data?.['url.query']).toContain('token=[Filtered]');
		expect(httpBreadcrumb?.data?.['url.query']).toContain('code=[Filtered]');
		expect(httpBreadcrumb?.data?.['url.query']).toContain('email=[Filtered]');
		expect(httpBreadcrumb?.data?.['url.query']).toContain('sig=[Filtered]');
	});

	const prefix = 'step '.repeat(97); // 485 characters
	it.each([
		{
			case: 'an email across the SDK length limit',
			message: `${prefix}boundary-user@example.com`,
			expected: `${prefix}[REDACTED]`,
		},
		{
			case: 'a message above the redaction limit',
			message: 'x'.repeat(2_001),
			expected: '[REDACTED]',
		},
		{
			case: 'a clean message',
			message: 'Database connection failed',
			expected: 'Database connection failed',
		},
	])('reports one HTTP 500 with $case', async ({ message, expected }) => {
		const reporter = await initSentry(0);
		const events = collectErrorEvents();
		const error = new InternalServerError(message);
		const originalStack = error.stack;

		reporter.error(error);
		await flush(1000);

		expect(events).toHaveLength(1);
		const exception = events[0].exception?.values?.[0];
		expect(exception?.value).toBe(expected);
		expect(exception?.stacktrace?.frames?.length).toBeGreaterThan(0);
		expect(error.message).toBe(message);
		expect(error.stack).toBe(originalStack);
		expect(error.httpStatusCode).toBe(500);
	});

	it('redacts an email across the SDK length limit in a linked cause', async () => {
		const reporter = await initSentry(0);
		const events = collectErrorEvents();
		const message = `${prefix}boundary-user@example.com`;
		const cause = new Error(message);
		const error = new UnexpectedError('outer', { cause });

		reporter.error(error);
		await flush(1000);

		expect(events).toHaveLength(1);
		expect(events[0].exception?.values).toMatchObject([
			{ mechanism: { source: 'cause' }, value: `${prefix}[REDACTED]` },
			{ value: 'outer' },
		]);
		expect(cause.message).toBe(message);
	});

	it('preserves message, stack frames, and safe tags/extra for a clean 5xx UnexpectedError', async () => {
		const reporter = await initSentry(0);
		const events = collectErrorEvents();
		const workflowId = '2tUt1wbLX592XDdX';
		const executionUrl = `https://app.example.com/workflow/${workflowId}/executions/99`;

		getIsolationScope().clearBreadcrumbs();
		getIsolationScope().setSDKProcessingMetadata({
			normalizedRequest: {
				url: `https://app.example.com/rest/workflows/${workflowId}/run`,
				method: 'POST',
			},
		});

		reporter.error(
			new UnexpectedError('Failed to persist workflow execution', {
				extra: { workflowId, executionUrl, statusCode: 500 },
				tags: { component: 'runner', credentialType: 'googleOAuth2Api' },
			}),
		);
		await flush(1000);

		expect(events).toHaveLength(1);
		const [event] = events;
		expect(event.exception?.values?.[0]?.value).toBe('Failed to persist workflow execution');
		expect(event.exception?.values?.[0]?.stacktrace?.frames?.length).toBeGreaterThan(0);
		expect(event.request?.url).toBe(`https://app.example.com/rest/workflows/${workflowId}/run`);
		expect(event.tags).toMatchObject({
			component: 'runner',
			credentialType: 'googleOAuth2Api',
			packageName: 'core',
			server_type: 'main',
		});
		expect(event.extra).toEqual({ workflowId, executionUrl, statusCode: 500 });
	});

	it('produces zero before_send drops for filtered and duplicate errors while still sending genuine 5xx errors', async () => {
		const reporter = await initSentry(0);
		const droppedSpy = vi.spyOn(getClient()!, 'recordDroppedEvent');
		const capturedEvents = collectErrorEvents();

		// Filtered errors must never enter Sentry or trigger before_send drops
		reporter.error(new UserError('Invalid input'));
		reporter.error(new AxiosError('Network error'));
		reporter.error(new ConflictError('Conflict'));

		// Duplicate errors with differing dynamic IDs must only be sent once
		const makeDuplicate = (id: string) => new UnexpectedError(`Failed workflow ${id}`);
		for (const id of ['wf-1', 'wf-2']) {
			reporter.error(makeDuplicate(id));
		}

		// Genuine 500 error must be sent and not dropped by beforeSend
		reporter.error(new InternalServerError('Database crash'), {
			tags: {
				component: 'instance-ai-run',
				source: 'instance-ai',
				threadId: 'thread-1',
				runId: 'run-1',
			},
			shouldIsolate: true,
		});

		await flush(1000);

		const beforeSendDrops = droppedSpy.mock.calls.filter(([reason]) => reason === 'before_send');
		expect(beforeSendDrops).toHaveLength(0);
		expect(capturedEvents).toHaveLength(2);
		const reports = capturedEvents.filter(
			(event) => event.exception?.values?.[0]?.value === 'Database crash',
		);
		expect(reports).toHaveLength(1);
		expect(reports[0].tags).toMatchObject({
			component: 'instance-ai-run',
			source: 'instance-ai',
			threadId: 'thread-1',
			runId: 'run-1',
		});
	});

	it('allows a subsequent error with the same stack when beforeSendFilter drops the first one', async () => {
		const reporter = await initSentry(0, {
			beforeSendFilter: (_event, { originalException }) =>
				originalException instanceof Error && originalException.message.includes('ignore-me'),
		});
		const capturedEvents = collectErrorEvents();

		const makeError = (msg: string) => new UnexpectedError(msg);
		const [droppedError, keptError] = ['ignore-me: task 1', 'real-bug: task 2'].map((msg) =>
			makeError(msg),
		);

		reporter.error(droppedError);
		await flush(1000);
		expect(capturedEvents).toHaveLength(0);

		reporter.error(keptError);
		await flush(1000);
		expect(capturedEvents).toHaveLength(1);
		expect(capturedEvents[0].exception?.values?.[0]?.value).toBe('real-bug: task 2');
	});
});
