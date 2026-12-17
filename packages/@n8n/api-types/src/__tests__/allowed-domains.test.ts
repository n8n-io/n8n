import { isAllowedDomain } from '../utils/allowed-domains';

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
