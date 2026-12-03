import type { Action, Manifest } from '@n8n/connectors-manifest';

import { ToolError } from '../../errors';
import { buildConnectionAuth, describeHttpError, prepareInput } from '../executor';

const action: Action = {
	name: 'list_issues',
	group: 'issue',
	title: 'List issues',
	description: 'List issues',
	input: {
		type: 'object',
		required: ['owner'],
		properties: {
			owner: { type: 'string' },
			state: { type: 'string', enum: ['open', 'closed'], default: 'open' },
			per_page: { type: 'integer' },
		},
	},
	request: { method: 'GET', path: '/repos/{{input.owner}}' },
};

const manifest: Manifest = {
	slug: 'github',
	version: '0.1.0',
	title: 'GitHub',
	description: 'GitHub',
	baseUrl: 'https://api.github.com',
	allowedHosts: ['api.github.com', 'ghe.acme.internal'],
	auth: [
		{
			id: 'pat',
			type: 'apiKey',
			title: 'PAT',
			fields: [
				{ name: 'token', title: 'Token', secret: true, required: true },
				{
					name: 'baseUrl',
					title: 'API URL',
					default: 'https://api.github.com',
					overrides: 'baseUrl',
				},
			],
			inject: { headers: { Authorization: 'Bearer {{auth.token}}' } },
		},
	],
	actions: [action],
};

describe('prepareInput', () => {
	it('applies defaults and converts numeric strings', () => {
		expect(prepareInput(action, { owner: 'n8n-io', per_page: '10' })).toEqual({
			owner: 'n8n-io',
			state: 'open',
			per_page: 10,
		});
	});

	it('reports missing, wrong and unknown arguments together', () => {
		expect(() => prepareInput(action, { state: 'merged', per_page: 1.5, extra: 1 })).toThrow(
			'Invalid arguments: "state" must be one of: open, closed; "per_page" must be of type integer; "owner" is required; unknown arguments: extra.',
		);
	});
});

describe('buildConnectionAuth', () => {
	it('uses the manifest base URL when the field has its default value', () => {
		const patched = { ...manifest, baseUrl: 'https://ghe.acme.internal/api/v3' };
		const auth = buildConnectionAuth(patched, 'pat', {
			token: 't',
			baseUrl: 'https://api.github.com/',
		});
		expect(auth.baseUrl).toBe('https://ghe.acme.internal/api/v3');
	});

	it('uses an allowed override', () => {
		const auth = buildConnectionAuth(manifest, 'pat', {
			token: 't',
			baseUrl: 'https://ghe.acme.internal/api/v3',
		});
		expect(auth.baseUrl).toBe('https://ghe.acme.internal/api/v3');
	});

	it('rejects an override outside the allowed hosts', () => {
		expect(() =>
			buildConnectionAuth(manifest, 'pat', { token: 't', baseUrl: 'https://evil.example.com' }),
		).toThrow(ToolError);
	});
});

describe('describeHttpError', () => {
	it('includes the upstream message', () => {
		expect(describeHttpError({ status: 404, body: { message: 'Not Found' } })).toContain(
			'The service said: Not Found',
		);
	});
});
