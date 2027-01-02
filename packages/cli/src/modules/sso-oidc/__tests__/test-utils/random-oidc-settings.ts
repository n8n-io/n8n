import { OIDC_PROMPT_VALUES, type OidcConfigDto } from '@n8n/api-types';
import fc from 'fast-check';
import isUndefined from 'lodash/isUndefined';
import omitBy from 'lodash/omitBy';

/** Any string, including control characters, emoji and other planes. */
const anyText = fc.string({ unit: 'binary', maxLength: 64 });
const nonEmptyText = fc.string({ unit: 'binary', minLength: 1, maxLength: 64 });

/** Endpoints an admin can enter: any URL the settings page accepts, not only well-formed https. */
export const randomDiscoveryEndpoint = fc
	.oneof(
		fc.webUrl({
			validSchemes: ['https', 'http', 'HTTPS', 'Https', 'HTTP'],
			authoritySettings: { withIPv4: true, withIPv6: true, withPort: true, withUserInfo: true },
			withQueryParameters: true,
			withFragments: true,
		}),
		fc.constantFrom(
			'https://idp.example.com/.well-known/openid-configuration',
			'http://keycloak:8080/realms/n8n/.well-known/openid-configuration',
			'http://localhost/.well-known/openid-configuration',
			'HTTPS://IDP.EXAMPLE.COM/Realms/N8N/.well-known/openid-configuration',
			'https://idp.example.com:8443/.well-known/openid-configuration?tenant=a b',
			'https://xn--bcher-kva.example/.well-known/openid-configuration',
			'https://bücher.example/.well-known/openid-configuration',
			'https://[::1]:8443/.well-known/openid-configuration',
			'https://user:p%40ss@idp.example.com/.well-known/openid-configuration',
			'https://idp.example.com/path%20with%20spaces/.well-known/openid-configuration',
			'https://idp.example.com/.well-known/openid-configuration#fragment',
			'custom-scheme://idp/.well-known/openid-configuration',
			'file:///etc/openid-configuration',
		),
	)
	.filter((url) => URL.canParse(url));

/** An optional key: absent, present as `undefined` (dropped by JSON), or set. */
const optional = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined, freq: 3 });

/**
 * A settings object as any n8n version may have stored it. Older versions wrote fewer keys, so
 * every key with a default can be absent. Unknown keys stand for removed or future settings.
 */
export const randomStoredOidcSettings = fc
	.record(
		{
			clientId: nonEmptyText,
			clientSecret: nonEmptyText,
			discoveryEndpoint: randomDiscoveryEndpoint,
			loginEnabled: optional(fc.boolean()),
			prompt: optional(fc.constantFrom(...OIDC_PROMPT_VALUES)),
			authenticationContextClassReference: optional(fc.array(anyText, { maxLength: 5 })),
			additionalScopes: optional(anyText),
			emailVerifiedRequired: optional(fc.boolean()),
			rpInitiatedLogoutEnabled: optional(fc.boolean()),
			accessTokenAudience: optional(anyText),
			// The settings refuse an expression, as the trusted source does.
			userClaim: optional(anyText.filter((value) => !value.trim().startsWith('='))),
		},
		{ requiredKeys: ['clientId', 'clientSecret', 'discoveryEndpoint'] },
	)
	.chain((settings) =>
		fc
			.dictionary(
				fc.string({ minLength: 1, maxLength: 12 }).filter((key) => !(key in settings)),
				fc.jsonValue({ maxDepth: 2 }),
				{ maxKeys: 3 },
			)
			.map((extra) => ({ ...extra, ...settings })),
	);

/** A settings row value that may be anything: valid, slightly wrong, or not JSON at all. */
export const randomStoredValue = fc.oneof(
	randomStoredOidcSettings.map((settings) => JSON.stringify(settings)),
	// One valid key replaced by any JSON value.
	fc
		.tuple(
			randomStoredOidcSettings,
			fc.constantFrom(
				'clientId',
				'clientSecret',
				'discoveryEndpoint',
				'loginEnabled',
				'prompt',
				'authenticationContextClassReference',
				'additionalScopes',
				'emailVerifiedRequired',
				'rpInitiatedLogoutEnabled',
				'accessTokenAudience',
				'userClaim',
			),
			fc.jsonValue({ maxDepth: 2 }),
		)
		.map(([settings, key, value]) => JSON.stringify({ ...settings, [key]: value })),
	fc.jsonValue().map((value) => JSON.stringify(value)),
	fc.string({ unit: 'binary' }),
);

export const withoutUndefined = (value: object) => omitBy(value, isUndefined);

/** The settings as the source keeps them: an empty trigger setting is the same as none. */
export const asKeptBySource = (settings: OidcConfigDto) =>
	withoutUndefined({
		...settings,
		accessTokenAudience: settings.accessTokenAudience || undefined,
		userClaim: settings.userClaim || undefined,
	});
