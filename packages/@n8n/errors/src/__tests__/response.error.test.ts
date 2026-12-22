import { BaseError } from '../base.error';
import { BadRequestError } from '../response-errors/bad-request.error';
import { ConflictError } from '../response-errors/conflict.error';
import { ContentTooLargeError } from '../response-errors/content-too-large.error';
import { InternalServerError } from '../response-errors/internal-server.error';
import { LockedError } from '../response-errors/locked.error';
import { NotFoundError } from '../response-errors/not-found.error';
import { NotImplementedError } from '../response-errors/not-implemented.error';
import { ResponseError } from '../response-errors/response.error';
import { ServiceUnavailableError } from '../response-errors/service-unavailable.error';
import { TooManyRequestsError } from '../response-errors/too-many-requests.error';
import { UnprocessableRequestError } from '../response-errors/unprocessable.error';
import { UnsupportedMediaTypeError } from '../response-errors/unsupported-media-type.error';

class TestResponseError extends ResponseError {}

describe('ResponseError', () => {
	it('should default errorCode to httpStatusCode', () => {
		const error = new TestResponseError('test', 418);
		expect(error).toBeInstanceOf(BaseError);
		expect(error.httpStatusCode).toBe(418);
		expect(error.errorCode).toBe(418);
		expect(error.hint).toBeUndefined();
	});

	it('should keep errorCode, hint and cause', () => {
		const cause = new Error('root');
		const error = new TestResponseError('test', 400, 4001, 'try again', cause);
		expect(error.errorCode).toBe(4001);
		expect(error.hint).toBe('try again');
		expect(error.cause).toBe(cause);
	});

	it.each([
		[400, 'warning', false],
		[404, 'warning', false],
		[409, 'warning', false],
		[413, 'warning', false],
		[415, 'warning', false],
		[422, 'warning', false],
		[423, 'warning', false],
		[429, 'warning', false],
		[499, 'warning', false],
		[500, 'error', true],
		[501, 'error', true],
		[502, 'info', false],
		[503, 'info', false],
		[504, 'info', false],
		[505, 'error', true],
	] as const)(
		'should set level to %s and shouldReport to %s for status %i',
		(status, level, shouldReport) => {
			const error = new TestResponseError('test', status);
			expect(error.level).toBe(level);
			expect(error.shouldReport).toBe(shouldReport);
		},
	);
});

describe('HTTP errors', () => {
	it('NotFoundError should set 404 and the hint', () => {
		const error = new NotFoundError('missing', 'check the id');
		expect(error).toBeInstanceOf(ResponseError);
		expect(error.httpStatusCode).toBe(404);
		expect(error.errorCode).toBe(404);
		expect(error.hint).toBe('check the id');
	});

	it('NotFoundError.isDefinedAndNotNull should throw for null and undefined', () => {
		expect(() => NotFoundError.isDefinedAndNotNull(null, 'missing')).toThrow(NotFoundError);
		expect(() => NotFoundError.isDefinedAndNotNull(undefined, 'missing')).toThrow(NotFoundError);
		expect(() => NotFoundError.isDefinedAndNotNull(0, 'missing')).not.toThrow();
	});

	it('BadRequestError should set 400 and keep a custom errorCode', () => {
		const error = new BadRequestError('bad', 4002, 'fix the input');
		expect(error.httpStatusCode).toBe(400);
		expect(error.errorCode).toBe(4002);
		expect(error.hint).toBe('fix the input');
	});

	it('BadRequestError.wrap should keep the cause', () => {
		const cause = new Error('root');
		const error = BadRequestError.wrap('bad', cause);
		expect(error.httpStatusCode).toBe(400);
		expect(error.errorCode).toBe(400);
		expect(error.cause).toBe(cause);
	});

	it('InternalServerError should use a default message', () => {
		const error = new InternalServerError();
		expect(error.message).toBe('Internal Server Error');
		expect(error.httpStatusCode).toBe(500);
		expect(error.level).toBe('error');
		expect(error.shouldReport).toBe(true);
	});

	it('NotImplementedError should set 501, level error, and shouldReport true', () => {
		const error = new NotImplementedError('not implemented');
		expect(error.httpStatusCode).toBe(501);
		expect(error.level).toBe('error');
		expect(error.shouldReport).toBe(true);
	});

	it('ServiceUnavailableError should set 503, level info, and shouldReport false', () => {
		const error = new ServiceUnavailableError('down');
		expect(error.httpStatusCode).toBe(503);
		expect(error.level).toBe('info');
		expect(error.shouldReport).toBe(false);
	});

	it.each([
		['ConflictError (409)', new ConflictError('conflict'), 409],
		['ContentTooLargeError (413)', new ContentTooLargeError('too large'), 413],
		['UnsupportedMediaTypeError (415)', new UnsupportedMediaTypeError('unsupported'), 415],
		['UnprocessableRequestError (422)', new UnprocessableRequestError('invalid'), 422],
		['LockedError (423)', new LockedError('locked'), 423],
		['TooManyRequestsError (429)', new TooManyRequestsError('rate limited'), 429],
	])('%s should set level warning and shouldReport false', (_label, error, status) => {
		expect(error.httpStatusCode).toBe(status);
		expect(error.level).toBe('warning');
		expect(error.shouldReport).toBe(false);
	});
});
