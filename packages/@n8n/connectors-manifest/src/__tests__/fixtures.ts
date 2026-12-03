import type { Action, Manifest } from '../schema';

export function makeAction(name: string, overrides: Partial<Action> = {}): Action {
	return {
		name,
		group: 'issue',
		title: name,
		description: `Run ${name}`,
		input: {
			type: 'object',
			required: ['owner'],
			properties: { owner: { type: 'string' } },
		},
		request: { method: 'GET', path: '/repos/{{input.owner}}' },
		...overrides,
	};
}

export function makeManifest(overrides: Partial<Manifest> = {}): Manifest {
	return {
		slug: 'github',
		version: '0.1.0',
		title: 'GitHub',
		description: 'GitHub',
		baseUrl: 'https://api.github.com',
		allowedHosts: ['api.github.com', 'api.githubcopilot.com'],
		auth: [
			{
				id: 'pat',
				type: 'apiKey',
				title: 'PAT',
				fields: [{ name: 'token', title: 'Token', secret: true, required: true }],
				inject: { headers: { Authorization: 'Bearer {{auth.token}}' } },
			},
		],
		actions: [makeAction('list_issues'), makeAction('create_issue')],
		mcp: {
			url: 'https://api.githubcopilot.com/mcp/',
			transport: 'streamable-http',
			auth: ['pat'],
		},
		...overrides,
	};
}
