import { describe, expect, it } from 'vitest';

import { shortCaseTitle, shortModelKey } from './case-title';

describe('shortCaseTitle', () => {
	it('keeps the first clause and drops a greeting', () => {
		expect(
			shortCaseTitle(
				'Hi, a customer says their workflow webhooks time out after a while and the caller gets a 524 error. Do we already know?',
			),
		).toBe('A customer says their workflow webhooks time out after a while');
	});

	it('cuts a long clause at a word and adds an ellipsis', () => {
		const title = shortCaseTitle(
			'A self-hosted customer says SAML single sign-on with Okta fails after they upgraded to the newest version of everything',
		);
		expect(title.length).toBeLessThanOrEqual(65);
		expect(title.endsWith('…')).toBe(true);
		expect(title).not.toMatch(/\s…$/);
	});

	it('keeps more words when the first clause is too short to say anything', () => {
		expect(shortCaseTitle('Hey team, can you check order 88213?')).toBe(
			'Team, can you check order 88213?',
		);
	});

	it('capitalises the first letter', () => {
		expect(shortCaseTitle('refund over the limit')).toBe('Refund over the limit');
	});
});

describe('shortModelKey', () => {
	it('drops the provider and the credential', () => {
		expect(shortModelKey('openai/gpt-6.1-terra@cred-1')).toBe('gpt-6.1-terra');
	});
});
