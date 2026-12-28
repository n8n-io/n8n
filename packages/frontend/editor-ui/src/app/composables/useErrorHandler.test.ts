import { NO_NETWORK_ERROR_CODE, ResponseError } from '@n8n/rest-api-client';
import { captureException } from '@sentry/vue';
import { AxiosError } from 'axios';
import { useErrorHandler } from './useErrorHandler';

const showMessageSpy = vi.hoisted(() => vi.fn());

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageSpy }),
}));

vi.mock('@sentry/vue', () => ({
	captureException: vi.fn(),
}));

describe('useErrorHandler', () => {
	let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		consoleErrorSpy.mockRestore();
	});

	it.each([
		['401 ResponseError', new ResponseError('Unauthorized', { httpStatusCode: 401 })],
		['403 ResponseError', new ResponseError('Forbidden', { httpStatusCode: 403 })],
		['404 ResponseError', new ResponseError('Not Found', { httpStatusCode: 404 })],
		['404 AxiosError', Object.assign(new AxiosError('Not Found'), { response: { status: 404 } })],
		['offline AxiosError', new AxiosError('Network Error')],
		[
			'500 ResponseError for a refused connection',
			new ResponseError('connect ECONNREFUSED 127.0.0.1:5432', { httpStatusCode: 500 }),
		],
		[
			'offline ResponseError',
			new ResponseError('Network unavailable', { errorCode: NO_NETWORK_ERROR_CODE }),
		],
		[
			'ignored ResizeObserver error',
			new Error('ResizeObserver loop completed with undelivered notifications'),
		],
	])(
		'suppresses Sentry captureException for %s while keeping console log and toast',
		(_, error) => {
			const { handleError } = useErrorHandler({ source: 'ai-builder' });

			handleError(error, { context: 'addNodes' });

			expect(captureException).not.toHaveBeenCalled();
			expect(consoleErrorSpy).toHaveBeenCalledWith('[ai-builder - addNodes]', error);
			expect(showMessageSpy).toHaveBeenCalledWith({
				type: 'error',
				title: 'Error',
				message: error.message,
			});
		},
	);

	it.each([
		['500 ResponseError', new ResponseError('Session not found', { httpStatusCode: 500 })],
		['502 AxiosError', Object.assign(new AxiosError('Bad Gateway'), { response: { status: 502 } })],
		['unexpected Error', new Error('Unexpected builder failure')],
	])('reports %s to Sentry with source and context tags', (_, error) => {
		const { handleError } = useErrorHandler({ source: 'ai-builder' });

		handleError(error, { context: 'addNodes' });

		expect(captureException).toHaveBeenCalledExactlyOnceWith(error, {
			tags: {
				source: 'ai-builder',
				context: 'addNodes',
			},
		});
		expect(showMessageSpy).toHaveBeenCalledWith({
			type: 'error',
			title: 'Error',
			message: error.message,
		});
	});
});
