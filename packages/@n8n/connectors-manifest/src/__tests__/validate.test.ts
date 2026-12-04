import { type ApiKeyAuthMethod, isApiKeyAuthMethod, type Manifest } from '../schema';
import { validateManifest } from '../validate';
import { makeAction, makeManifest } from './fixtures';

function pat(manifest: Manifest): ApiKeyAuthMethod {
	const method = manifest.auth[0];
	if (!isApiKeyAuthMethod(method)) throw new Error('The fixture has no API key method');
	return method;
}

describe('validateManifest', () => {
	it('accepts a valid manifest', () => {
		expect(validateManifest(makeManifest())).toEqual([]);
	});

	it('reports a baseUrl outside allowedHosts', () => {
		expect(validateManifest(makeManifest({ baseUrl: 'https://evil.com' }))).toContain(
			'baseUrl host is not in allowedHosts',
		);
	});

	it('reports an MCP url outside allowedHosts', () => {
		const manifest = makeManifest({ allowedHosts: ['api.github.com'] });
		expect(validateManifest(manifest)).toContain('mcp url host is not in allowedHosts');
	});

	it('reports unknown inputs in templates', () => {
		const manifest = makeManifest({
			actions: [makeAction('a', { request: { method: 'GET', path: '/x/{{input.nope}}' } })],
		});
		expect(validateManifest(manifest)).toContain('action "a" path: unknown input "nope"');
	});

	it('reports unknown auth fields in inject', () => {
		const manifest = makeManifest();
		manifest.auth = [
			{ ...pat(manifest), inject: { headers: { Authorization: 'Bearer {{auth.missing}}' } } },
		];
		expect(validateManifest(manifest)).toContain(
			'auth method "pat" inject: auth method "pat" has no field "missing"',
		);
	});

	it('reports input references outside actions', () => {
		const manifest = makeManifest();
		manifest.auth = [{ ...pat(manifest), inject: { headers: { X: '{{input.owner}}' } } }];
		expect(validateManifest(manifest)).toContain(
			'auth method "pat" inject: {{input.owner}} is not allowed here',
		);
	});

	it('reports duplicate actions and undefined required inputs', () => {
		const action = makeAction('a', {
			input: { type: 'object', required: ['x'], properties: {} },
			request: { method: 'GET', path: '/' },
		});
		const issues = validateManifest(makeManifest({ actions: [action, action] }));
		expect(issues).toContain('duplicate action "a"');
		expect(issues).toContain('action "a": required input "x" is not defined');
	});

	it('accepts an integration with only an MCP server and OAuth', () => {
		const manifest = makeManifest({
			baseUrl: undefined,
			actions: [],
			proxy: undefined,
			auth: [{ id: 'oauth', type: 'mcpOAuth', title: 'OAuth' }],
			mcp: {
				url: 'https://api.githubcopilot.com/mcp/',
				transport: 'streamable-http',
				auth: ['oauth'],
			},
		});
		expect(validateManifest(manifest)).toEqual([]);
	});

	it('reports actions without a base URL or an API key method', () => {
		const manifest = makeManifest({
			baseUrl: undefined,
			auth: [{ id: 'oauth', type: 'mcpOAuth', title: 'OAuth' }],
		});
		const issues = validateManifest(manifest);
		expect(issues).toContain('baseUrl is required for actions and the proxy');
		expect(issues).toContain('actions and the proxy need an auth method of type "apiKey"');
		expect(issues).toContain('auth method "oauth": mcpOAuth needs an MCP server that accepts it');
	});
});
