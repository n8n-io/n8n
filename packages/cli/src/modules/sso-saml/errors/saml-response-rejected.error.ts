import { AuthError } from '@n8n/errors';

/** Why the SAML library refused a login response, as a bounded category. */
export type SamlResponseRejectionCategory =
	| 'invalid_signature'
	| 'invalid_audience_or_issuer'
	| 'expired';

/** The error codes of the SAML library for each category. Other codes have no category. */
const CATEGORY_OF_CODE: Record<string, SamlResponseRejectionCategory> = {
	FAILED_TO_VERIFY_SIGNATURE: 'invalid_signature',
	ERR_FAILED_MESSAGE_SIGNATURE_VERIFICATION: 'invalid_signature',
	ERR_MISSING_MESSAGE_SIGNATURE: 'invalid_signature',
	ERR_MISSING_SIG_ALG: 'invalid_signature',
	ERR_POTENTIAL_WRAPPING_ATTACK: 'invalid_signature',
	ERR_SIGNATURE_ALGORITHM_NOT_ALLOWED: 'invalid_signature',
	ERR_UNSUPPORTED_SIGNATURE_ALGORITHM: 'invalid_signature',
	ERROR_UNMATCH_CERTIFICATE_DECLARATION_IN_METADATA: 'invalid_signature',
	NO_SELECTED_CERTIFICATE: 'invalid_signature',
	NO_SIGNATURE_REFERENCES: 'invalid_signature',
	ERR_UNMATCH_ISSUER: 'invalid_audience_or_issuer',
	ERR_AUDIENCE_MISMATCH: 'invalid_audience_or_issuer',
	ERR_RECIPIENT_MISMATCH: 'invalid_audience_or_issuer',
	ERR_EXPIRED_SESSION: 'expired',
	ERR_SUBJECT_UNCONFIRMED: 'expired',
};

/** The category of a reason that the SAML library gives, or `undefined` when it has none. */
export const samlResponseRejectionCategoryOf = (
	reason: string,
): SamlResponseRejectionCategory | undefined => CATEGORY_OF_CODE[reason.trim()];

/** The SAML library refused a login response. `category` is set when the reason has one. */
export class SamlResponseRejectedError extends AuthError {
	readonly category: SamlResponseRejectionCategory | undefined;

	constructor(reason: string) {
		super(`SAML Authentication failed. Could not parse SAML response. ${reason}`);
		this.category = samlResponseRejectionCategoryOf(reason);
	}
}
