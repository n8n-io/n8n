import { OidcConfigDto } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { jsonParse } from 'n8n-workflow';

/** Why a stored settings row cannot be used. A bounded code, safe to report in telemetry. */
export type InvalidOidcSettingsCode =
	| 'not_json_object'
	| 'invalid_settings'
	| 'secret_not_decryptable'
	| 'not_valid_trusted_source';

/** The OIDC settings row as the start reads it. `invalid` carries a reason an admin can read. */
export type StoredOidcSettings =
	| { kind: 'none' }
	| { kind: 'settings'; settings: OidcConfigDto }
	| { kind: 'invalid'; code: InvalidOidcSettingsCode; reason: string };

/**
 * The stored settings row, with the secret decrypted. Unlike the login's reader, it returns why a
 * row cannot be used. A row without a discovery endpoint is not configured: the env loader writes
 * one when OIDC is off. With the login on, such a row is invalid: the login cannot use it either.
 */
export async function parseStoredOidcSettings(
	value: string | undefined,
	decrypt: (secret: string) => Promise<string>,
): Promise<StoredOidcSettings> {
	if (value === undefined) return { kind: 'none' };

	const parsedJson = jsonParse<unknown>(value, { fallbackValue: null });
	if (!isRecord(parsedJson)) {
		return {
			kind: 'invalid',
			code: 'not_json_object',
			reason: 'The stored OIDC settings are not a JSON object',
		};
	}
	if (
		(parsedJson.discoveryEndpoint === undefined || parsedJson.discoveryEndpoint === '') &&
		parsedJson.loginEnabled !== true
	) {
		return { kind: 'none' };
	}

	const parsed = OidcConfigDto.safeParse(parsedJson);
	if (!parsed.success) {
		return {
			kind: 'invalid',
			code: 'invalid_settings',
			reason: `The stored OIDC settings are not valid: ${parsed.error.issues
				.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
				.join('; ')}`,
		};
	}

	try {
		const clientSecret = await decrypt(parsed.data.clientSecret);
		return { kind: 'settings', settings: { ...parsed.data, clientSecret } };
	} catch {
		return {
			kind: 'invalid',
			code: 'secret_not_decryptable',
			reason: 'The stored OIDC client secret cannot be decrypted',
		};
	}
}
