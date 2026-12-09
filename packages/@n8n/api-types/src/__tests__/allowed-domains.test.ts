import {
	ALLOWED_DOMAINS,
	buildTrustedDomains,
	isAllowedDomain,
	normalizeTrustedDomain,
} from '../utils/allowed-domains';

describe('allowed domains', () => {
	describe('isAllowedDomain', () => {
		it('matches the built-in list by default', () => {
			expect(isAllowedDomain('docs.n8n.io')).toBe(true);
			expect(isAllowedDomain('example.com')).toBe(false);
		});

		it('matches a given list and its subdomains', () => {
			const domains = new Set(['example.com']);

			expect(isAllowedDomain('example.com', domains)).toBe(true);
			expect(isAllowedDomain('docs.example.com', domains)).toBe(true);
			expect(isAllowedDomain('notexample.com', domains)).toBe(false);
			expect(isAllowedDomain('docs.n8n.io', domains)).toBe(false);
		});
	});

	describe('normalizeTrustedDomain', () => {
		it.each([
			['example.com', 'example.com'],
			['  Example.COM  ', 'example.com'],
			['*.example.com', 'example.com'],
			['.example.com', 'example.com'],
			['example.com.', 'example.com'],
			['https://docs.example.com/guide?x=1', 'docs.example.com'],
			['https://*.example.com', 'example.com'],
			['https://.example.com/docs', 'example.com'],
			['git+ssh://Docs.Example.com', 'docs.example.com'],
			['docs.example.com:8443/path', 'docs.example.com'],
		])('turns %j into %j', (entry, expected) => {
			expect(normalizeTrustedDomain(entry)).toBe(expected);
		});

		it.each(['', '   ', '*.', 'http://', 'exa mple.com', 'a*b.example.com', '..example.com'])(
			'rejects %j',
			(entry) => {
				expect(normalizeTrustedDomain(entry)).toBeUndefined();
			},
		);
	});

	describe('buildTrustedDomains', () => {
		it('adds custom domains to the built-in list', () => {
			const domains = buildTrustedDomains({
				includeDefaults: true,
				customDomains: ['wiki.example.com'],
			});

			expect(domains.has('wiki.example.com')).toBe(true);
			expect(domains.size).toBe(ALLOWED_DOMAINS.size + 1);
		});

		it('uses only custom domains without the built-in list', () => {
			const domains = buildTrustedDomains({
				includeDefaults: false,
				customDomains: ['*.example.com', 'not a domain'],
			});

			expect(domains).toEqual(new Set(['example.com']));
		});

		it('returns an empty set without the built-in list and custom domains', () => {
			expect(buildTrustedDomains({ includeDefaults: false, customDomains: [] }).size).toBe(0);
		});
	});
});
