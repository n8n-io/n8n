import { AuthError } from '@n8n/errors';

import {
	SamlResponseRejectedError,
	samlResponseRejectionCategoryOf,
} from '../errors/saml-response-rejected.error';

describe('samlResponseRejectionCategoryOf', () => {
	it.each([
		['FAILED_TO_VERIFY_SIGNATURE', 'invalid_signature'],
		['ERR_FAILED_MESSAGE_SIGNATURE_VERIFICATION', 'invalid_signature'],
		['ERR_POTENTIAL_WRAPPING_ATTACK', 'invalid_signature'],
		['ERR_UNMATCH_ISSUER', 'invalid_audience_or_issuer'],
		['ERR_AUDIENCE_MISMATCH', 'invalid_audience_or_issuer'],
		['ERR_RECIPIENT_MISMATCH', 'invalid_audience_or_issuer'],
		['ERR_EXPIRED_SESSION', 'expired'],
		['ERR_SUBJECT_UNCONFIRMED', 'expired'],
	] as const)('puts %s in the %s category', (code, category) => {
		expect(samlResponseRejectionCategoryOf(code)).toBe(category);
	});

	it('ignores the white space around the code', () => {
		expect(samlResponseRejectionCategoryOf(' ERR_EXPIRED_SESSION\n')).toBe('expired');
	});

	it.each(['ERR_UNDEFINED_BINDING', 'invalid signature for uri #abc', ''])(
		'has no category for %j',
		(reason) => {
			expect(samlResponseRejectionCategoryOf(reason)).toBeUndefined();
		},
	);
});

describe('SamlResponseRejectedError', () => {
	it('keeps the message of the SAML login and sets the category', () => {
		const error = new SamlResponseRejectedError('ERR_AUDIENCE_MISMATCH');

		expect(error).toBeInstanceOf(AuthError);
		expect(error.message).toBe(
			'SAML Authentication failed. Could not parse SAML response. ERR_AUDIENCE_MISMATCH',
		);
		expect(error.category).toBe('invalid_audience_or_issuer');
	});
});
