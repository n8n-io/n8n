import { AuthError } from '@n8n/errors';

/** No trusted source holds an enabled SAML login: the login is refused with 401 and no session. */
export class SamlLoginDisabledError extends AuthError {
	constructor() {
		super('SAML login is not enabled');
	}
}
