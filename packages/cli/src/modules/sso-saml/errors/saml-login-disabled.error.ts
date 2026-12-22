import { AuthError } from '@n8n/errors';

/**
 * A SAML login response that n8n refuses before it reads the response: SAML login is off, or no
 * trusted source holds an enabled SAML login. The log has the exact cause.
 */
export class SamlLoginDisabledError extends AuthError {
	constructor() {
		super('SAML login is not enabled');
	}
}
