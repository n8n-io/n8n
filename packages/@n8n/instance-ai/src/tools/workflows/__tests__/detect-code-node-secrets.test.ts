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
	});

	it.each([
		'const token = $json.token;',
		'const tokenAddress = "example-value";',
		// oxlint-disable-next-line n8n-local-rules/no-interpolation-in-regular-string -- The Code node evaluates the template.
		'const headers = { Authorization: `Bearer ${$env.API_KEY}` };',
		'const secret = "short";',
	])('allows %s', (source) => {
		expect(detectCodeNodeSecrets(workflow({ parameters: { jsCode: source } }))).toEqual([]);
	});

	it('ignores inactive code, disabled nodes and unchanged nodes', () => {
		expect(detectCodeNodeSecrets(workflow({ parameters: { jsCode, language: 'python' } }))).toEqual(
			[],
		);
		expect(detectCodeNodeSecrets(workflow({ disabled: true }))).toEqual([]);
		expect(detectCodeNodeSecrets(workflow({}), [])).toEqual([]);
	});
});
