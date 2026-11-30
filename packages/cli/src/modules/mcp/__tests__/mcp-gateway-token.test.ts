import { canClientHoldGatewayToken, isGatewayTokenRedirectUri } from '../mcp-gateway-token';

const ALLOWED = ['https://nod.example.com'];

describe('isGatewayTokenRedirectUri', () => {
	test.each([
		'http://127.0.0.1:51234/api/apps/callback',
		'http://[::1]:8080/callback',
		'http://localhost:3000/api/models/oauth/callback',
		'https://nod.example.com/api/apps/callback',
	])('accepts %s', (uri) => {
		expect(isGatewayTokenRedirectUri(uri, ALLOWED)).toBe(true);
	});

	test.each([
		['a remote HTTPS origin that is not allowlisted', 'https://nod-app.example.org/callback'],
		['an allowlisted host over plain HTTP', 'http://nod.example.com/callback'],
		['a subdomain of an allowlisted origin', 'https://evil.nod.example.com/callback'],
		['a host that starts with localhost', 'http://localhost.example.org/callback'],
		['a remote host behind loopback credentials', 'http://127.0.0.1@example.org/callback'],
		['a custom scheme', 'nod://callback'],
		['a malformed URI', 'not a url'],
	])('rejects %s', (_label, uri) => {
		expect(isGatewayTokenRedirectUri(uri, ALLOWED)).toBe(false);
	});

	test('rejects every remote origin when the allowlist is empty', () => {
		expect(isGatewayTokenRedirectUri('https://nod.example.com/callback', [])).toBe(false);
		expect(isGatewayTokenRedirectUri('http://127.0.0.1:4000/callback', [])).toBe(true);
	});
});

describe('canClientHoldGatewayToken', () => {
	test('accepts a client whose redirect URIs all qualify', () => {
		expect(
			canClientHoldGatewayToken(
				['http://127.0.0.1:4000/callback', 'https://nod.example.com/callback'],
				ALLOWED,
			),
		).toBe(true);
	});

	test('rejects a client with one redirect URI that does not qualify', () => {
		expect(
			canClientHoldGatewayToken(
				['http://127.0.0.1:4000/callback', 'https://example.org/callback'],
				ALLOWED,
			),
		).toBe(false);
	});

	test('rejects a client without redirect URIs', () => {
		expect(canClientHoldGatewayToken([], ALLOWED)).toBe(false);
	});
});
