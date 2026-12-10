import { ALLOWED_DOMAINS } from '@n8n/api-types';

import { buildTrustedDomains, normalizeTrustedDomain } from '../trusted-domains';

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
		const { domains } = buildTrustedDomains({
			includeDefaults: true,
			customDomains: ['wiki.example.com'],
		});

		expect(domains.has('wiki.example.com')).toBe(true);
		expect(domains.size).toBe(ALLOWED_DOMAINS.size + 1);
	});

	it('uses only custom domains without the built-in list', () => {
		const { domains } = buildTrustedDomains({
			includeDefaults: false,
			customDomains: ['*.example.com'],
		});

		expect(domains).toEqual(new Set(['example.com']));
	});

	it('returns the entries that are not domains, and skips blank ones', () => {
		const result = buildTrustedDomains({
			includeDefaults: false,
			customDomains: ['example.com', 'not a domain', '  ', 'a*b.example.com'],
		});

		expect(result.domains).toEqual(new Set(['example.com']));
		expect(result.invalidEntries).toEqual(['not a domain', 'a*b.example.com']);
	});

	it('returns an empty set without the built-in list and custom domains', () => {
		expect(buildTrustedDomains({ includeDefaults: false, customDomains: [] }).domains.size).toBe(0);
	});
});
