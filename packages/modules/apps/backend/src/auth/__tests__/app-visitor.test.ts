import { checkVisitorEmail, externalVisitorId, visitorKey } from '../app-visitor';

describe('checkVisitorEmail', () => {
	const google = (allowedDomains: string[] = []) => ({ provider: 'Google', allowedDomains });

	it.each([
		{ email: 'ada@example.com', domains: [] },
		{ email: 'ada@example.com', domains: ['example.org', 'example.com'] },
	])('admits a verified email of an allowed domain ($domains)', ({ email, domains }) => {
		expect(checkVisitorEmail(email, true, google(domains))).toBeNull();
	});

	it('refuses a missing email', () => {
		expect(checkVisitorEmail(null, true, google())).toBe(
			'Your Google account did not share an email address.',
		);
	});

	it.each([[], ['example.com']])('refuses an unverified email (domains: %j)', (...domains) => {
		expect(checkVisitorEmail('ada@example.com', false, google(domains))).toBe(
			'The email address of your Google account is not verified. Verify it with Google first.',
		);
	});

	it.each(['ada@other.com', 'ada'])('refuses %s outside the allowed domains', (email) => {
		expect(checkVisitorEmail(email, true, google(['example.com', 'example.org']))).toBe(
			`You signed in as ${email}. Only accounts from example.com, example.org can open this app.`,
		);
	});
});

describe('visitorKey', () => {
	it('prefixes an n8n user ID with `n8n:`', () => {
		expect(visitorKey({ kind: 'user', id: 'user-1' })).toBe('n8n:user-1');
	});

	it('keeps the `oidc:` ID of an external visitor', () => {
		const id = externalVisitorId('https://accounts.google.com', 'sub-1');

		expect(visitorKey({ kind: 'external', id })).toBe(id);
		expect(id).toMatch(/^oidc:[0-9a-f]{31}$/);
	});
});
