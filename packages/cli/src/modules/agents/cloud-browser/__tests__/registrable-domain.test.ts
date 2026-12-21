import { registrableDomainOf } from '../registrable-domain';

describe('registrableDomainOf', () => {
	it.each([
		['accounts.linkedin.com', 'linkedin.com'],
		['github.com', 'github.com'],
		['www.bbc.co.uk', 'bbc.co.uk'],
		['127.0.0.1', undefined],
		['::1', undefined],
		['localhost', undefined],
		['', undefined],
	])('gives the site of %j: %j', async (hostname, domain) => {
		expect(await registrableDomainOf(hostname)).toBe(domain);
	});
});
