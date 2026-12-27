import {
	ConflictError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
	UserError,
} from '@n8n/errors';

import { FolderNotFoundError } from '@/errors/folder-not-found.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';
import { WorkflowCodeParseError } from '@n8n/ai-workflow-builder';
import { NodeApiError, type INode } from 'n8n-workflow';

import { reasonOfError, reasonOfErrorResult, rememberToolError } from '../mcp-tool-error-reason';
import { McpExecutionTimeoutError, WorkflowAccessError } from '../mcp.errors';

describe('reasonOfError', () => {
	test.each([
		[new WorkflowAccessError('x', 'no_permission'), 'refused', 'not_authorized'],
		[new WorkflowAccessError('x', 'invalid_inputs'), 'invalid_input', undefined],
		[new McpExecutionTimeoutError('1', 1000), 'still_running', undefined],
		[new NotFoundError('x'), 'refused', 'not_found'],
		[new ForbiddenError('x'), 'refused', 'not_authorized'],
		[new FolderNotFoundError('x'), 'refused', 'not_found'],
		[new WorkflowHistoryVersionNotFoundError('x'), 'refused', 'not_found'],
		[new WorkflowCodeParseError('x'), 'invalid_input', undefined],
		[new NodeApiError({} as INode, { message: 'x' }), 'run_error', undefined],
		[new ConflictError('x'), 'refused', undefined],
		[new UserError('x'), 'refused', undefined],
		[new InternalServerError('x'), 'unexpected', undefined],
		[new TypeError('x'), 'unexpected', undefined],
	])('maps %s to %s and %s', (error, errorReason, refusalReason) => {
		const reason = reasonOfError(error);
		expect(reason.errorReason).toBe(errorReason);
		expect(reason.refusalReason).toBe(refusalReason);
	});
});

describe('reasonOfErrorResult', () => {
	test('uses the error that the tool caught', () => {
		const result = rememberToolError({ isError: true }, new TypeError('x'));
		expect(reasonOfErrorResult(result, undefined)).toEqual({ errorReason: 'unexpected' });
	});

	test('uses the reason that the tool reported in its event', () => {
		expect(reasonOfErrorResult({}, 'workflow_not_active')).toEqual({
			errorReason: 'refused',
			refusalReason: 'not_published',
		});
	});

	test('reports a failed run apart from a run that never started', () => {
		const run = (executionId: string | null) => ({
			structuredContent: { status: 'error', executionId },
		});
		expect(reasonOfErrorResult(run('1'), undefined)).toEqual({ errorReason: 'run_error' });
		expect(reasonOfErrorResult(run(null), undefined)).toEqual({ errorReason: 'refused' });
	});
});
