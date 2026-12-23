import type { CredentialsFinderService, TelemetryProxy } from '@n8n/backend-services';
import { User } from '@n8n/db';
import type { CredentialsEntity } from '@n8n/db';
import type { INodeCredentialTestResult } from 'n8n-workflow';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';

import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { createTestCredentialTool } from '../tools/test-credential.tool';

describe('test-credential MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let credentialsService: Mocked<CredentialsService>;
	let credentialsFinderService: Mocked<CredentialsFinderService>;
	let telemetry: Mocked<TelemetryProxy>;

	beforeEach(() => {
		vi.clearAllMocks();
		credentialsService = mock<CredentialsService>();
		credentialsFinderService = mock<CredentialsFinderService>();
		telemetry = mock<TelemetryProxy>();
	});

	const createTool = () =>
		createTestCredentialTool(user, credentialsService, credentialsFinderService, telemetry);

	const callTool = async (credentialId = 'cred-1') => await createTool().handler({ credentialId });

	const mockTestResult = (result: INodeCredentialTestResult, credentialType = 'slackApi') => {
		credentialsService.testById.mockResolvedValue(result);
		credentialsFinderService.findCredentialForUser.mockResolvedValue(
			mock<CredentialsEntity>({ id: 'cred-1', type: credentialType }),
		);
		credentialsService.getConnectionTestKind.mockImplementation((type) => {
			if (type === 'slackApi') return 'live';
			if (type === 'googleSheetsOAuth2Api') return 'token_only';
			return 'none';
		});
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
			result: { status: 'OK', message: 'Connection successful!' },
			credentialType: 'slackApi',
			expected: { status: 'passed', message: 'Connection successful!' },
		},
		{
			name: 'a token-only OAuth2 credential with a stored token',
			result: { status: 'OK', message: 'Connection Successful!' },
			credentialType: 'googleSheetsOAuth2Api',
			expected: {
				status: 'token_stored',
				message:
					'An OAuth2 token is stored, but n8n has no live connection test for this credential type. Ask the user to verify the connection.',
			},
		},
		{
			name: 'a token-only OAuth2 credential without a stored token',
			result: { status: 'Error', message: 'Credentials are not connected to an OAuth2 account.' },
			credentialType: 'googleSheetsOAuth2Api',
			expected: {
				status: 'failed',
				message: 'Credentials are not connected to an OAuth2 account.',
			},
		},
		{
			name: 'a test that fails',
			result: { status: 'Error', message: 'Invalid API key' },
			credentialType: 'slackApi',
			expected: { status: 'failed', message: 'Invalid API key' },
		},
		{
			name: 'a credential type without a test',
			result: { status: 'Error', message: 'No testing function found for this credential.' },
			credentialType: 'httpHeaderAuth',
			expected: {
				status: 'untestable',
				message: 'n8n has no connection test for this credential type.',
			},
		},
	] as const)('reports $name', async ({ result, credentialType, expected }) => {
		mockTestResult(result, credentialType);

		const toolResult = await callTool();

		expect(credentialsService.testById).toHaveBeenCalledWith(user, 'cred-1');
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

	test('keeps the test result when the follow-up type lookup finds no credential', async () => {
		credentialsService.testById.mockResolvedValue({
			status: 'Error',
			message: 'Invalid API key',
		});
		credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: 'Invalid API key',
		});
		expect(credentialsService.getConnectionTestKind).not.toHaveBeenCalled();
	});

	test('returns one fixed result when the credential is not available for a test', async () => {
		credentialsService.testById.mockRejectedValue(new CredentialNotFoundError('cred-1'));

		const toolResult = await callTool();

		expect(toolResult).toEqual({
			isError: true,
			content: [{ type: 'text', text: 'Credential not found or not accessible.' }],
		});
		expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
		expect(telemetry.track).toHaveBeenCalledWith(USER_CALLED_MCP_TOOL_EVENT, {
			user_id: 'user-1',
			tool_name: 'test_credential',
			parameters: { credentialId: 'cred-1' },
			results: { success: false, error: 'Credential not found or not accessible.' },
		});
	});

	test('returns only the status and the message of the test result', async () => {
		mockTestResult({
			status: 'OK',
			message: 'Connection successful!',
			data: { apiKey: 'stored-value' },
		} as INodeCredentialTestResult);

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'passed',
			message: 'Connection successful!',
		});
		expect(JSON.stringify(toolResult)).not.toContain('stored-value');
	});

	test('removes secret-like text from the message', async () => {
		mockTestResult({
			status: 'Error',
			message: 'Request failed: Authorization: Bearer abcdefghijklmnop1234 was rejected',
		});

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: 'Request failed: Authorization: [REDACTED] was rejected',
		});
	});

	test('limits the length of the message', async () => {
		mockTestResult({ status: 'Error', message: 'a'.repeat(600) });

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: `${'a'.repeat(500)}...`,
		});
	});

	test('gives a default message when the test result has none', async () => {
		mockTestResult({ status: 'Error', message: '' });

		const toolResult = await callTool();

		expect(toolResult.structuredContent).toEqual({
			status: 'failed',
			message: 'The connection test failed.',
		});
	});

	test('returns a short error without secret-like text when the test throws', async () => {
		credentialsService.testById.mockRejectedValue(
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
