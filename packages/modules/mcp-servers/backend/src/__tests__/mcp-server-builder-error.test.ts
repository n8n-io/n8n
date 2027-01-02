import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	NotFoundError,
	ServiceUnavailableError,
	UnexpectedError,
	UnprocessableRequestError,
} from '@n8n/errors';

import { McpServerAgentToolTakenError } from '../errors/mcp-server-agent-tool-taken.error';
import { McpServerNodeToolTextFixedError } from '../errors/mcp-server-node-tool-text-fixed.error';
import { McpServerNotFoundError } from '../errors/mcp-server-not-found.error';
import { McpServerSkillTakenError } from '../errors/mcp-server-skill-taken.error';
import { McpServerToolDraftUnavailableError } from '../errors/mcp-server-tool-draft-unavailable.error';
import { McpServerToolNameTakenError } from '../errors/mcp-server-tool-name-taken.error';
import { McpServerToolNotFoundError } from '../errors/mcp-server-tool-not-found.error';
import { McpServerUrlReservedError } from '../errors/mcp-server-url-reserved.error';
import { McpServerUrlTakenError } from '../errors/mcp-server-url-taken.error';
import { McpServerWorkflowToolTakenError } from '../errors/mcp-server-workflow-tool-taken.error';
import { classifyMcpServerBuilderError } from '../utils/mcp-server-builder-error';

describe('classifyMcpServerBuilderError', () => {
	it.each([
		{
			label: 'BadRequestError',
			error: new BadRequestError('secret user input'),
			errorReason: 'validation',
			errorName: 'BadRequestError',
		},
		{
			label: 'UnprocessableRequestError',
			error: new UnprocessableRequestError('secret tool name'),
			errorReason: 'validation',
			errorName: 'UnprocessableRequestError',
		},
		{
			label: 'McpServerNodeToolTextFixedError',
			error: new McpServerNodeToolTextFixedError(),
			errorReason: 'validation',
			errorName: 'McpServerNodeToolTextFixedError',
		},
		{
			label: 'ConflictError',
			error: new ConflictError('secret conflict'),
			errorReason: 'conflict',
			errorName: 'ConflictError',
		},
		{
			label: 'McpServerUrlTakenError',
			error: new McpServerUrlTakenError(),
			errorReason: 'conflict',
			errorName: 'McpServerUrlTakenError',
		},
		{
			label: 'McpServerUrlReservedError',
			error: new McpServerUrlReservedError(),
			errorReason: 'conflict',
			errorName: 'McpServerUrlReservedError',
		},
		{
			label: 'McpServerToolNameTakenError',
			error: new McpServerToolNameTakenError(),
			errorReason: 'conflict',
			errorName: 'McpServerToolNameTakenError',
		},
		{
			label: 'McpServerWorkflowToolTakenError',
			error: new McpServerWorkflowToolTakenError('wf-secret'),
			errorReason: 'conflict',
			errorName: 'McpServerWorkflowToolTakenError',
		},
		{
			label: 'McpServerAgentToolTakenError',
			error: new McpServerAgentToolTakenError('agent-secret'),
			errorReason: 'conflict',
			errorName: 'McpServerAgentToolTakenError',
		},
		{
			label: 'McpServerSkillTakenError',
			error: new McpServerSkillTakenError('skill-secret'),
			errorReason: 'conflict',
			errorName: 'McpServerSkillTakenError',
		},
		{
			label: 'NotFoundError',
			error: new NotFoundError('Project not found'),
			errorReason: 'not_found',
			errorName: 'NotFoundError',
		},
		{
			label: 'McpServerNotFoundError',
			error: new McpServerNotFoundError(),
			errorReason: 'not_found',
			errorName: 'McpServerNotFoundError',
		},
		{
			label: 'McpServerToolNotFoundError',
			error: new McpServerToolNotFoundError(),
			errorReason: 'not_found',
			errorName: 'McpServerToolNotFoundError',
		},
		{
			label: 'ForbiddenError',
			error: new ForbiddenError('Cannot add agents'),
			errorReason: 'permission',
			errorName: 'ForbiddenError',
		},
		{
			label: 'ServiceUnavailableError',
			error: new ServiceUnavailableError('Down'),
			errorReason: 'unexpected',
			errorName: 'ServiceUnavailableError',
		},
		{
			label: 'McpServerToolDraftUnavailableError',
			error: new McpServerToolDraftUnavailableError('secret draft error'),
			errorReason: 'unexpected',
			errorName: 'McpServerToolDraftUnavailableError',
		},
		{
			label: 'UnexpectedError',
			error: new UnexpectedError('secret bug'),
			errorReason: 'unexpected',
			errorName: 'UnexpectedError',
		},
		{
			label: 'plain Error',
			error: new Error('secret database details'),
			errorReason: 'unexpected',
			errorName: 'Error',
		},
		{
			label: 'TypeError',
			error: new TypeError('cannot read property of user data'),
			errorReason: 'unexpected',
			errorName: 'TypeError',
		},
		{
			label: 'anonymous Error subclass',
			error: new (class extends Error {})('secret text'),
			errorReason: 'unexpected',
			errorName: 'Error',
		},
		{
			label: 'thrown string (never leaks text)',
			error: 'raw user string that must not appear',
			errorReason: 'unexpected',
			errorName: 'UnknownError',
		},
		{
			label: 'thrown null',
			error: null,
			errorReason: 'unexpected',
			errorName: 'UnknownError',
		},
	])('classifies $label as $errorReason ($errorName)', ({ error, errorReason, errorName }) => {
		const classified = classifyMcpServerBuilderError(error);
		expect(classified).toEqual({ errorReason, errorName });
		if (error instanceof Error && error.message) {
			expect(classified.errorName).not.toContain(error.message);
		}
	});
});
