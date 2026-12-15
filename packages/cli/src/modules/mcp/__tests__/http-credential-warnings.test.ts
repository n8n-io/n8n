import type { NodeJSON } from '@n8n/workflow-sdk';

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
			data: { allowedHttpRequestDomains: 'domains', allowedDomains: '*.example.org' },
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

	it('omits policy warnings without a credential grant or access to the credential', async () => {
		const nodes = [request('https://example.org')];
		expect(await createHttpCredentialCheck()(nodes)).toEqual([]);
		expect(await createHttpCredentialCheck(async () => null)(nodes)).toEqual([]);
	});
});
