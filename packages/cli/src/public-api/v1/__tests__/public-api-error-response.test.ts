import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { Response } from 'express';
import { ErrorReporter } from 'n8n-core';
import { ManualExecutionCancelledError } from 'n8n-workflow';
import { AxiosError } from 'axios';

import {
	BadRequestError,
	ConflictError,
	InternalServerError,
	NotFoundError,
	UnexpectedError,
	UserError,
	OperationalError,
} from '@n8n/errors';
import { WorkflowPublishBlockedError } from '@/errors/response-errors/workflow-publish-blocked.error';
import { PolicyViolationError, type NonEmptyViolations } from '@/policy/policy-violation.error';

import { sendPublicApiErrorResponse } from '../public-api-error-response';

describe('sendPublicApiErrorResponse', () => {
	const logger = mockInstance(Logger);
	const errorReporter = mockInstance(ErrorReporter);

	const defaultRequest = { method: 'GET', baseUrl: '/api/v1', path: '/tags' };

	afterEach(() => {
		vi.useRealTimers();
	});

	const createMockRes = (req: object = defaultRequest) => {
		const payload: { statusCode?: number; body?: unknown } = {};
		const res = {
			_payload: payload,
			req,
			status: vi.fn(),
			json: vi.fn(),
			setHeader: vi.fn(),
		};
		res.status.mockImplementation((code: number) => {
			payload.statusCode = code;
			return res;
		});
		res.json.mockImplementation((body: unknown) => {
			payload.body = body;
			return res;
		});
		return res as typeof res & Response;
	};

	it('maps ResponseError using httpStatusCode', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new NotFoundError('missing'));
		expect(res._payload.statusCode).toBe(404);
		expect(res._payload.body).toEqual({ message: 'missing' });
	});

	it('maps BadRequestError (ResponseError) to 400', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new BadRequestError('invalid'));
		expect(res._payload.statusCode).toBe(400);
		expect(res._payload.body).toEqual({ message: 'invalid' });
	});

	it('maps ConflictError to 409', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new ConflictError('managed declaratively'));
		expect(res._payload.statusCode).toBe(409);
		expect(res._payload.body).toEqual({ message: 'managed declaratively' });
	});

	it('returns the review request that is blocking publication', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(
			res,
			new WorkflowPublishBlockedError({
				reason: 'review_pending',
				workflowReviewRequestId: 'review-1',
			}),
		);

		expect(res._payload.statusCode).toBe(409);
		expect(res._payload.body).toEqual({
			message: expect.stringContaining('review is open'),
			reason: 'review_pending',
			workflowReviewRequestId: 'review-1',
		});
	});

	it('maps UserError to 400', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new UserError('bad input'));
		expect(res._payload.statusCode).toBe(400);
		expect(res._payload.body).toEqual({ message: 'bad input' });
	});

	it('maps OperationalError to 500 with a generic message', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new OperationalError('temporarily down'));
		expect(res._payload.statusCode).toBe(500);
		expect(res._payload.body).toEqual({ message: 'Internal server error' });
	});

	it('maps UnexpectedError to 500 with a generic message', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new UnexpectedError('internal bug'));
		expect(res._payload.statusCode).toBe(500);
		expect(res._payload.body).toEqual({ message: 'Internal server error' });
	});

	it('maps unknown errors to 500 with a generic message', () => {
		const res = createMockRes();
		sendPublicApiErrorResponse(res, new Error('plain'));
		expect(res._payload.statusCode).toBe(500);
		expect(res._payload.body).toEqual({ message: 'Internal server error' });
	});

	it('sends 429 with Retry-After and the violations when a policy refusal resets', () => {
		vi.useFakeTimers({ now: new Date('2026-12-01T00:00:00.000Z') });
		const violations: NonEmptyViolations = [
			{
				kind: 'execution-limit',
				checkId: 'execution-limit',
				message: 'The execution limit is reached',
				resetsAt: '2026-12-01T00:02:00.000Z',
			},
		];
		const res = createMockRes();

		sendPublicApiErrorResponse(res, new PolicyViolationError(violations));

		expect(res._payload.statusCode).toBe(429);
		expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '120');
		expect(res._payload.body).toEqual(
			expect.objectContaining({ message: 'The execution limit is reached', violations }),
		);
	});

	describe('logging', () => {
		it('logs an unknown error, and keeps the generic body', () => {
			const res = createMockRes();
			sendPublicApiErrorResponse(res, new Error('plain'));

			expect(res._payload.statusCode).toBe(500);
			expect(res._payload.body).toEqual({ message: 'Internal server error' });
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				'Public API request failed (GET /api/v1/tags): Error: plain',
				expect.objectContaining({ method: 'GET', route: '/api/v1/tags', userId: undefined }),
			);
		});

		it('logs an UnexpectedError', () => {
			const res = createMockRes();
			sendPublicApiErrorResponse(res, new UnexpectedError('internal bug'));

			expect(res._payload.body).toEqual({ message: 'Internal server error' });
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('logs a 5xx ResponseError', () => {
			const res = createMockRes();
			sendPublicApiErrorResponse(res, new InternalServerError('database exploded'));

			expect(res._payload.statusCode).toBe(500);
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it.each([
			['NotFoundError', new NotFoundError('missing')],
			['BadRequestError', new BadRequestError('invalid')],
			['ConflictError', new ConflictError('conflict')],
			['UserError', new UserError('bad input')],
		])('does not log a client error (%s)', (_name, error) => {
			const res = createMockRes();
			sendPublicApiErrorResponse(res, error);

			expect(logger.error).not.toHaveBeenCalled();
		});

		it('scrubs secrets from the logged message and stack', () => {
			const res = createMockRes();
			sendPublicApiErrorResponse(
				res,
				new Error(
					'Upstream call to https://api.example.com/hook?token=abc failed with Bearer abcdefghijklmnop',
				),
			);

			const [loggedMessage, loggedMeta] = logger.error.mock.calls[0];
			const loggedStack = loggedMeta?.stack;
			expect(loggedMessage).not.toContain('abcdefghijklmnop');
			expect(loggedMessage).not.toContain('token=');
			expect(loggedStack).toEqual(expect.any(String));
			expect(loggedStack).not.toContain('abcdefghijklmnop');
			expect(loggedStack).not.toContain('token=abc');
		});

		it('logs an error without a stack', () => {
			const error = new Error('bad');
			error.stack = undefined;
			sendPublicApiErrorResponse(createMockRes(), error);

			const [, loggedMeta] = logger.error.mock.calls[0];
			expect(loggedMeta).toHaveProperty('stack', undefined);
		});

		it('truncates a long message and keeps the stack frames within the limit', () => {
			const error = new Error('x'.repeat(5000));
			error.stack = `Error: ${'x'.repeat(5000)}\n    at fetchData (file.js:1:1)${'a'.repeat(5000)}`;
			sendPublicApiErrorResponse(createMockRes(), error);

			const [loggedMessage, loggedMeta] = logger.error.mock.calls[0];
			const loggedStack = String(loggedMeta?.stack);

			expect(loggedMessage).not.toContain('x'.repeat(1001));
			expect(loggedStack).not.toContain('x');
			expect(loggedStack.startsWith('\n    at fetchData (file.js:1:1)')).toBe(true);
			expect(loggedStack.length).toEqual(4000);
		});

		it('logs method, route and userId, and no request URL, headers or body', () => {
			const res = createMockRes({
				method: 'POST',
				baseUrl: '/api/v1',
				path: '/workflows/123',
				route: { path: '/workflows/:workflowId' },
				originalUrl: '/api/v1/workflows/123?apiKey=query-secret-value',
				headers: { 'x-n8n-api-key': 'header-secret-value' },
				body: { password: 'body-secret-value' },
				user: { id: 'user-1' },
			});
			sendPublicApiErrorResponse(res, new Error('Unknown Error'));

			expect(logger.error).toHaveBeenCalledWith(
				'Public API request failed (POST /api/v1/workflows/:workflowId): Error: Unknown Error',
				{
					method: 'POST',
					route: '/api/v1/workflows/:workflowId',
					userId: 'user-1',
					errorName: 'Error',
					stack: expect.any(String),
				},
			);

			const serialized = JSON.stringify(logger.error.mock.calls);
			expect(serialized).not.toContain('query-secret-value');
			expect(serialized).not.toContain('header-secret-value');
			expect(serialized).not.toContain('body-secret-value');
			expect(serialized).not.toContain('originalUrl');
		});

		it('logs the route pattern when the controller prefix has a parameter', () => {
			const res = createMockRes({
				method: 'GET',
				baseUrl: '/api/v1/workflows/wf-1/test-runs',
				path: '/run-1',
				route: { path: '/:id' },
				params: { workflowId: 'wf-1', id: 'run-1' },
			});
			sendPublicApiErrorResponse(res, new Error('Unknown Error'));

			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining('GET /api/v1/workflows/:workflowId/test-runs/:id'),
				expect.objectContaining({ route: '/api/v1/workflows/:workflowId/test-runs/:id' }),
			);
		});

		it('falls back to the request path when no route template is set', () => {
			const res = createMockRes({
				method: 'GET',
				baseUrl: '/api/v1',
				path: '/workflows/123',
			});
			sendPublicApiErrorResponse(res, new Error('Unknown Error'));

			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining('GET /api/v1/workflows/123'),
				expect.objectContaining({ route: '/api/v1/workflows/123', userId: undefined }),
			);
		});

		it('still sends the response when building the log line fails', () => {
			const error = Object.assign(new Error('plain'), { message: 42 });
			const res = createMockRes();
			sendPublicApiErrorResponse(res, error);

			expect(res._payload.statusCode).toBe(500);
			expect(res._payload.body).toEqual({ message: 'Internal server error' });
		});

		it('logs a fixed message with the error name when building the log line fails', () => {
			const error = Object.assign(new Error('plain'), { message: 42 });
			sendPublicApiErrorResponse(createMockRes(), error);

			expect(logger.error).toHaveBeenCalledWith('Failed to log Public API server error', {
				errorName: 'TypeError',
			});
		});

		it('still sends the response and records the failure when the logger throws', () => {
			logger.error.mockImplementationOnce(() => {
				throw new Error('logger unavailable');
			});
			const res = createMockRes();
			sendPublicApiErrorResponse(res, new Error('plain'));

			expect(res._payload.statusCode).toBe(500);
			expect(res._payload.body).toEqual({ message: 'Internal server error' });
			expect(logger.error).toHaveBeenLastCalledWith('Failed to log Public API server error', {
				errorName: 'Error',
			});
		});

		it('still sends the response when the logger fails again while recording the failure', () => {
			const loggerFailure = () => {
				throw new Error('logger unavailable');
			};
			logger.error.mockImplementationOnce(loggerFailure).mockImplementationOnce(loggerFailure);
			const res = createMockRes();
			sendPublicApiErrorResponse(res, new Error('plain'));

			expect(res._payload.statusCode).toBe(500);
			expect(res._payload.body).toEqual({ message: 'Internal server error' });
		});
	});

	describe('Sentry reporting', () => {
		it('reports a scrubbed copy of a server error in an isolated scope with endpoint tags', () => {
			const error = new Error('call failed with Bearer abcdefghijklmnop', {
				cause: new Error('password=hunter2hunter2'),
			});
			const req = {
				method: 'GET',
				baseUrl: '/api/v1',
				path: '/tags/123',
				route: { path: '/tags/:tagId' },
			};

			sendPublicApiErrorResponse(createMockRes(req), error);

			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			const [reported, options] = errorReporter.error.mock.calls[0];
			expect(reported).not.toBe(error);
			expect((reported as Error).message).not.toContain('abcdefghijklmnop');
			expect(((reported as Error).cause as Error).message).not.toContain('hunter2hunter2');
			expect(options).toEqual({
				shouldBeLogged: false,
				shouldIsolate: true,
				tags: { source: 'public-api', method: 'GET', route: '/api/v1/tags/:tagId' },
			});
		});

		it('tags the route pattern without the values of a parameter in the controller prefix', () => {
			const req = {
				method: 'GET',
				baseUrl: '/api/v1/workflows/wf-1/test-runs',
				path: '/run-1',
				route: { path: '/:id' },
				params: { workflowId: 'wf-1', id: 'run-1' },
			};

			sendPublicApiErrorResponse(createMockRes(req), new Error('plain'));

			const [, options] = errorReporter.error.mock.calls[0];
			expect(options?.tags).toEqual({
				source: 'public-api',
				method: 'GET',
				route: '/api/v1/workflows/:workflowId/test-runs/:id',
			});
		});

		it('leaves out the route tag when no route template is set', () => {
			sendPublicApiErrorResponse(createMockRes(), new Error('plain'));

			const [, options] = errorReporter.error.mock.calls[0];
			expect(options?.tags).toEqual({ source: 'public-api', method: 'GET' });
		});

		it('does not report client errors', () => {
			sendPublicApiErrorResponse(createMockRes(), new NotFoundError('missing'));

			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		it.each([
			['axios errors', () => new AxiosError('request failed')],
			['errors with shouldReport false', () => new UnexpectedError('bug', { shouldReport: false })],
			['warning level errors', () => new OperationalError('bug', { level: 'warning' })],
			['info level errors', () => new OperationalError('bug', { level: 'info' })],
			['cancelled executions', () => new ManualExecutionCancelledError('123')],
		])('does not report %s', (_name, createError) => {
			const res = createMockRes();

			sendPublicApiErrorResponse(res, createError());

			expect(res._payload.statusCode).toBe(500);
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		it('still sends the response when reporting throws', () => {
			errorReporter.error.mockImplementationOnce(() => {
				throw new Error('sentry down');
			});
			const res = createMockRes();

			sendPublicApiErrorResponse(res, new Error('plain'));

			expect(res._payload.statusCode).toBe(500);
			expect(res._payload.body).toEqual({ message: 'Internal server error' });
			expect(logger.error).toHaveBeenCalledWith('Failed to report Public API server error', {
				errorName: 'Error',
			});
		});
	});
});
