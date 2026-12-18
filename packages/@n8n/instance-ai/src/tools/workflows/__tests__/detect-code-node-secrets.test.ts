import type { WorkflowJSON } from '@n8n/workflow-sdk';

import { detectCodeNodeSecrets } from '../detect-code-node-secrets';

const jsCode = 'const apiKey = "example-value";';

function workflow(overrides: Partial<WorkflowJSON['nodes'][number]>): WorkflowJSON {
	return {
		name: 'Test',
		nodes: [
			{
				id: '1',
				name: 'Verify',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [0, 0],
				parameters: { jsCode },
				...overrides,
			},
		],
		connections: {},
	};
}

describe('detectCodeNodeSecrets', () => {
	it.each([
		['n8n-nodes-base.code', 'jsCode', { jsCode }],
		[
			'n8n-nodes-base.code',
			'jsCode',
			{ jsCode: 'headers["Authorization"] = "Bearer example-value";' },
		],
		[
			'n8n-nodes-base.code',
			'pythonCode',
			{ language: 'pythonNative', pythonCode: "headers['X-API-Key'] = 'example-value'" },
		],
		['n8n-nodes-base.code', 'jsCode', { jsCode: 'const url = "https://example.org"; ' + jsCode }],
		[
			'n8n-nodes-base.code',
			'pythonCode',
			{ language: 'pythonNative', pythonCode: 'ADMIN_SECRET: str = "example-value"' },
		],
		[
			'@n8n/n8n-nodes-langchain.toolCode',
			'pythonCode',
			{
				language: 'pythonNative',
				pythonCode: 'headers = {"Authorization": "Bearer example-value"}',
			},
		],
		[
			'n8n-nodes-base.functionItem',
			'functionCode',
			{ functionCode: "const botToken = 'example-value';" },
		],
	] as const)('reports the active field on %s', (type, parameterPath, parameters) => {
		const result = detectCodeNodeSecrets(workflow({ type, parameters }), ['Verify']);
		expect(result.map((w) => w.parameterPath)).toEqual([parameterPath]);
		expect(JSON.stringify(result)).not.toContain('example-value');
	});

	it.each([
		'const token = $json.token;',
		'headers["Authorization"] = $json.token;',
		'headers[token] = "example-value";',
		'const tokenAddress = "example-value";',
		// oxlint-disable-next-line n8n-local-rules/no-interpolation-in-regular-string -- The Code node evaluates the template.
		'const headers = { Authorization: `Bearer ${$env.API_KEY}` };',
		'const secret = "short";',
		'// { token: "your-token-here" }',
		'const x = 1; /* example:\n password = "example-value" */',
		'const apiKey = $json.apiKey ? $json.apiKey : "missing-key";',
		'const fields = { accessToken: "access_token" };',
		'const AUTHORIZATION = "Authorization";',
		'fetch(url, { credentials: "same-origin" });',
		'item.json.password = "[REDACTED]";',
		'const token = "REDACTED";',
		'const secret = "<redacted>";',
		'const password = "***hidden***";',
	])('allows %s', (source) => {
		expect(detectCodeNodeSecrets(workflow({ parameters: { jsCode: source } }))).toEqual([]);
	});

	it('ignores Python comments', () => {
		const parameters = {
			language: 'pythonNative',
			pythonCode: 'x = 1  # api_key = "your-api-key"',
		};
		expect(detectCodeNodeSecrets(workflow({ parameters }))).toEqual([]);
	});

	it('ignores inactive code, disabled nodes and unchanged nodes', () => {
		expect(detectCodeNodeSecrets(workflow({ parameters: { jsCode, language: 'python' } }))).toEqual(
			[],
		);
		expect(detectCodeNodeSecrets(workflow({ disabled: true }))).toEqual([]);
		expect(detectCodeNodeSecrets(workflow({}), [])).toEqual([]);
	});
});
