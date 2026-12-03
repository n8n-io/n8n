import { validateManifest } from '../validate';
import { makeAction, makeManifest } from './fixtures';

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
		manifest.auth[0].inject = { headers: { Authorization: 'Bearer {{auth.missing}}' } };
		expect(validateManifest(manifest)).toContain(
			'auth method "pat" inject: auth method "pat" has no field "missing"',
		);
	});

	it('reports input references outside actions', () => {
		const manifest = makeManifest();
		manifest.auth[0].inject = { headers: { X: '{{input.owner}}' } };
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
});
