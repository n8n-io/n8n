import type { CredentialsFinderService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import type { NodeJSON } from '@n8n/workflow-sdk';
import { mock } from 'vitest-mock-extended';

import type { CredentialsService } from '@/credentials/credentials.service';

import { getAllowedToolNames } from '../mcp-scopes';
import { createHttpPolicyReader } from '../tools/credential-utils';

import { createHttpCredentialCheck } from '../tools/workflow-builder/http-credential-warnings';

const request = (url: string): NodeJSON => ({
	id: 'node',
	name: 'Fetch',
	type: 'n8n-nodes-base.httpRequest',
	typeVersion: 4.2,
	position: [0, 0],
	parameters: { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', url },
	credentials: { httpHeaderAuth: { id: 'header', name: 'Header' } },
});

describe('HTTP Request credential warnings', () => {
	it('warns only for a blocked literal host without returning the URL or allowed domains', async () => {
		const check = createHttpCredentialCheck(async () => ({
			mode: 'domains',
			allowedDomains: '*.example.org',
		}));
		const warnings = await check([
			request('https://example.org/private'),
			{ ...request('https://api.example.org'), name: 'Allowed' },
			{ ...request('={{ $json.url }}'), name: 'Dynamic' },
		]);
		expect(warnings).toEqual([
			{
				code: 'HTTP_REQUEST_DOMAIN_BLOCKED',
				nodeName: 'Fetch',
				message:
					'This credential does not permit the configured destination. Select a compatible credential or ask the credential owner to review the domain restrictions.',
			},
		]);
	});

	it('checks fixed hosts in expressions but skips dynamic hosts', async () => {
		const check = createHttpCredentialCheck(async () => ({
			mode: 'domains',
			allowedDomains: 'api.example.org',
		}));
		const warnings = await check([
			request('=https://other.example.org/v1'),
			{ ...request('=https://other.example.org/users/{{ $json.id }}'), name: 'Path' },
			{ ...request('=https://api.example.org?q={{ $json.query }}'), name: 'Allowed' },
			{ ...request('=https://api.{{ $json.domain }}/users'), name: 'Dynamic' },
		]);
		expect(warnings.map((warning) => warning.nodeName)).toEqual(['Fetch', 'Path']);
	});

	it('warns for an empty list even when the URL is dynamic', async () => {
		const check = createHttpCredentialCheck(async () => ({ mode: 'domains', allowedDomains: ' ' }));
		expect(await check([request('={{ $json.url }}')])).toMatchObject([
			{ code: 'HTTP_REQUEST_DOMAIN_BLOCKED' },
		]);
	});

	it('checks the active HTTP Request tool but skips disabled nodes', async () => {
		const check = createHttpCredentialCheck(async () => ({ mode: 'none' }));
		const tool = { ...request('https://example.org'), type: 'n8n-nodes-base.httpRequestTool' };
		expect(await check([tool, { ...tool, disabled: true }])).toMatchObject([
			{ code: 'HTTP_REQUEST_CREDENTIAL_BLOCKED' },
		]);
	});

	it('omits policy warnings without a credential grant or access to the credential', async () => {
		const finder = mock<CredentialsFinderService>();
		const service = mock<CredentialsService>();
		const user = mock<User>();
		finder.findCredentialForUser.mockResolvedValue(mock());
		service.decrypt.mockResolvedValue({ allowedHttpRequestDomains: 'none' });
		const check = async (scopes: string[]) => {
			const read = createHttpPolicyReader(user, getAllowedToolNames(scopes), service, finder);
			return await createHttpCredentialCheck(read)([request('https://example.org')]);
		};
		expect(await check(['workflow:read'])).toEqual([]);
		expect(finder.findCredentialForUser).not.toHaveBeenCalled();
		expect(await check(['workflow:read', 'credential:read'])).toMatchObject([
			{ code: 'HTTP_REQUEST_CREDENTIAL_BLOCKED' },
		]);
		expect(finder.findCredentialForUser).toHaveBeenCalledWith('header', user, [
			'credential:read',
			'credential:update',
		]);
		finder.findCredentialForUser.mockResolvedValue(null);
		expect(await check(['workflow:read', 'credential:read'])).toEqual([]);
	});
});
