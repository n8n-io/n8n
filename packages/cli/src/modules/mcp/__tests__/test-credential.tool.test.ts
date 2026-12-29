import type { TelemetryProxy } from '@n8n/backend-services';
import { User } from '@n8n/db';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';
import type { ConnectionTestOutcome } from '@/services/credentials-tester.service';

import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { reasonOfErrorResult } from '../mcp-tool-error-reason';
import { createTestCredentialTool } from '../tools/test-credential.tool';

describe('test-credential MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let credentialsService: Mocked<CredentialsService>;
	let telemetry: Mocked<TelemetryProxy>;

	beforeEach(() => {
		vi.clearAllMocks();
		credentialsService = mock<CredentialsService>();
		telemetry = mock<TelemetryProxy>();
	});

	const createTool = () => createTestCredentialTool(user, credentialsService, telemetry);

	const callTool = async (credentialId = 'cred-1') => await createTool().handler({ credentialId });

	const mockOutcome = (outcome: ConnectionTestOutcome) => {
		credentialsService.testConnectionById.mockResolvedValue(outcome);
	};

	test('declares a read-only tool that calls an external service', () => {
		const tool = createTool();

		expect(tool.name).toBe('test_credential');
		expect(tool.config.annotations).toEqual({
			title: 'Test Credential',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		});
	});

	test.each([
		{
			name: 'a test that passes',
			outcome: { status: 'passed', message: 'Connection successful!' },
			expected: { status: 'passed', message: 'Connection successful!' },
		},
		{
			name: 'a test that fails',
			outcome: { status: 'failed', message: 'Invalid API key' },
			expected: { status: 'failed', message: 'Invalid API key' },
		},
		{
			name: 'a stored OAuth2 token without a live test',
			outcome: { status: 'token_stored' },
			expected: {
				status: 'token_stored',
				message:
					'An OAuth2 token is stored, but n8n has no live connection test for this credential type. Ask the user to verify the connection.',
			},
		},
		{
			name: 'a credential type without a test',
			outcome: { status: 'untestable', reason: 'no_test' },
			expected: {
				status: 'untestable',
				message: 'n8n has no connection test for this credential type.',
			},
		},
		{
			name: 'a credential that gets its token on first use',
			outcome: { status: 'untestable', reason: 'token_on_first_use' },
			expected: {
				status: 'untestable',
				message:
					'n8n gets the OAuth2 token for this credential when a workflow first uses it. Run a node that uses the credential to check it.',
			},
		},
		{
			name: 'a credential that each user connects',
			outcome: { status: 'untestable', reason: 'end_user_connection' },
			expected: {
				status: 'untestable',
				message:
					'Each user connects their own account to this credential, so n8n cannot test it here. Ask the user to check their connection.',
			},
		},
	] as const)('reports $name', async ({ outcome, expected }) => {
		mockOutcome(outcome);

		const toolResult = await callTool();

		expect(credentialsService.testConnectionById).toHaveBeenCalledWith(user, 'cred-1');
		expect(toolResult.isError).toBeUndefined();
		expect(toolResult.structuredContent).toEqual(expected);
		expect(toolResult.content).toEqual([{ type: 'text', text: JSON.stringify(expected) }]);
		expect(telemetry.track).toHaveBeenCalledWith(USER_CALLED_MCP_TOOL_EVENT, {
			user_id: 'user-1',
			tool_name: 'test_credential',
			parameters: { credentialId: 'cred-1' },
			results: { success: true, data: { status: expected.status } },
		});
	});

	test('returns one fixed result when the credential is not available for a test', async () => {
		credentialsService.testConnectionById.mockRejectedValue(new CredentialNotFoundError('cred-1'));

		const toolResult = await callTool();

		expect(toolResult).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Credential not found or not accessible.' }],
		});
		expect(telemetry.track).toHaveBeenCalledWith(USER_CALLED_MCP_TOOL_EVENT, {
			user_id: 'user-1',
			tool_name: 'test_credential',
			parameters: { credentialId: 'cred-1' },
			results: { success: false, error: 'Credential not found or not accessible.' },
		});
		expect(reasonOfErrorResult(toolResult, undefined)).toEqual({ errorReason: 'refused' });
	});

	test('removes secret-like text from the message', async () => {
		mockOutcome({
			status: 'failed',
			message: 'Request failed: Authorization: Bearer abcdefghijklmnop1234 was rejected',
		});

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: 'Request failed: Authorization: [REDACTED] was rejected',
		});
	});

	test('limits the length of the message', async () => {
		mockOutcome({ status: 'failed', message: 'a'.repeat(600) });

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: `${'a'.repeat(500)}...`,
		});
	});

	test('gives a default message when the test result has none', async () => {
		mockOutcome({ status: 'failed', message: '' });

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: 'The connection test failed.',
		});
	});

	test('returns a short error without secret-like text when the test throws', async () => {
		credentialsService.testConnectionById.mockRejectedValue(
			new TypeError('Request with Bearer abcdefghijklmnop1234 failed'),
		);

		const toolResult = await callTool();

		expect(toolResult).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Request with [REDACTED] failed' }],
		});
		expect(telemetry.track).toHaveBeenCalledWith(USER_CALLED_MCP_TOOL_EVENT, {
			user_id: 'user-1',
			tool_name: 'test_credential',
			parameters: { credentialId: 'cred-1' },
			results: { success: false, error: 'TypeError' },
		});
	});
});
