import { CREDENTIAL_EMPTY_VALUE } from './constants';
import type { ICredentialDataDecryptedObject } from './interfaces';

/**
 * True when a credential has no data to connect with. Gives the same answer for raw data and for
 * data redacted for the browser, because redaction keeps whether each value is empty.
 */
export function isCredentialDataEmpty(data: ICredentialDataDecryptedObject): boolean {
	return Object.values(data).every((value) => !value || value === CREDENTIAL_EMPTY_VALUE);
}
