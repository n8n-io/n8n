import { isAllowedUrl, joinUrl } from '../hosts';

describe('isAllowedUrl', () => {
	it('allows listed hosts', () => {
		expect(isAllowedUrl('https://api.github.com/user', ['api.github.com'])).toBe(true);
	});

	it('rejects other hosts', () => {
		expect(isAllowedUrl('https://evil.example.com/user', ['api.github.com'])).toBe(false);
	});

	it('rejects lookalike hosts', () => {
		expect(isAllowedUrl('https://api.github.com.evil.com/', ['api.github.com'])).toBe(false);
	});

	it('requires the port to match', () => {
		expect(isAllowedUrl('http://localhost:8080/', ['localhost'])).toBe(false);
		expect(isAllowedUrl('http://localhost:8080/', ['localhost:8080'])).toBe(true);
	});

	it('rejects other protocols and URLs with user info', () => {
		expect(isAllowedUrl('file:///etc/passwd', ['api.github.com'])).toBe(false);
		expect(isAllowedUrl('https://user:pw@api.github.com/', ['api.github.com'])).toBe(false);
	});

	it('rejects invalid URLs', () => {
		expect(isAllowedUrl('not a url', ['api.github.com'])).toBe(false);
	});
});

describe('joinUrl', () => {
	it('keeps the base path', () => {
		expect(joinUrl('https://ghe.example.com/api/v3', '/user').toString()).toBe(
			'https://ghe.example.com/api/v3/user',
		);
	});

	it('handles a trailing slash and a query', () => {
		expect(joinUrl('https://api.github.com/', '/search?q=x').toString()).toBe(
			'https://api.github.com/search?q=x',
		);
	});

	it('cannot change the host', () => {
		expect(joinUrl('https://api.github.com', '//evil.com/x').host).toBe('api.github.com');
	});
});
