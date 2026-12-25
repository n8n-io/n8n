import type { ExecutionError, INode } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { JOB_FINISHED_ERROR_MAX_BYTES, toJobFinishedError } from '../job-finished-error';

const node: INode = {
	id: 'node-id',
	name: 'HTTP Request',
	type: 'n8n-nodes-base.httpRequest',
	typeVersion: 4.2,
	position: [100, 200],
	parameters: { url: 'https://example.com' },
};

/** The plain copy of an error that the engine puts in run data. */
const asRunDataError = (error: ExecutionError): ExecutionError => ({
	...error,
	message: error.message,
	stack: error.stack,
});

const jsonSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

describe('toJobFinishedError', () => {
	it('should return undefined when there is no error', () => {
		expect(toJobFinishedError(undefined)).toBeUndefined();
	});

	it('should return the same error when it fits', () => {
		const error = asRunDataError(new NodeOperationError(node, 'Request failed'));

		expect(toJobFinishedError(error)).toBe(error);
	});

	it('should summarize an error that is too large', () => {
		const error = asRunDataError(
			new NodeApiError(node, { message: 'Bad request' }, { httpCode: '400' }),
		);
		error.context.request = { body: 'x'.repeat(JOB_FINISHED_ERROR_MAX_BYTES) };

		const summary = toJobFinishedError(error);

		expect(summary).toEqual({
			name: 'NodeApiError',
			message: error.message,
			description: error.description,
			stack: error.stack?.slice(0, 4000),
			timestamp: error.timestamp,
			httpCode: '400',
			node: { ...node, position: [0, 0], parameters: {} },
		});
		expect(jsonSize(summary)).toBeLessThan(JOB_FINISHED_ERROR_MAX_BYTES);
	});

	it('should not change the error that it summarizes', () => {
		const body = 'x'.repeat(JOB_FINISHED_ERROR_MAX_BYTES);
		const error = asRunDataError(new NodeOperationError(node, 'Request failed'));
		error.context.request = { body };

		toJobFinishedError(error);

		expect(error.context.request).toEqual({ body });
		expect(error).toHaveProperty('node', node);
	});

	it('should summarize an error that has no node', () => {
		const error = asRunDataError(new NodeOperationError(node, 'Request failed'));
		Reflect.deleteProperty(error, 'node');
		error.context.data = 'x'.repeat(JOB_FINISHED_ERROR_MAX_BYTES);

		const summary = toJobFinishedError(error);

		expect(summary).toMatchObject({ name: 'NodeOperationError', message: 'Request failed' });
		expect(summary).not.toHaveProperty('node');
	});

	it('should keep the summary below the limit when all its strings are long', () => {
		// A control character is the longest a character gets in JSON
		const long = '\u0000'.repeat(JOB_FINISHED_ERROR_MAX_BYTES);
		const error = asRunDataError(
			new NodeApiError({ ...node, id: long, name: long, type: long }, { message: long }),
		);
		Object.assign(error, {
			name: long,
			message: long,
			description: long,
			stack: long,
			httpCode: long,
		});

		const summary = toJobFinishedError(error);

		expect(summary?.message).toHaveLength(2000);
		expect(jsonSize(summary)).toBeLessThan(JOB_FINISHED_ERROR_MAX_BYTES);
	});
});
