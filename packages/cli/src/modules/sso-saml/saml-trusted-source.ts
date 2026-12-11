import type { SamlPreferences } from '@n8n/api-types';
import type { TrustedSourceConfigInput } from '@n8n/inbound-auth';

/**
 * The trusted-source config that mirrors the SAML settings. The `saml` authentication holds the
 * identity provider metadata and the binding and signing settings. The `sso-login` block holds
 * what only the login reads. `identity` keeps its defaults.
 *
 * `metadata` is the validated document, also when the admin gave a metadata URL.
 * `signingPrivateKey` is the plain PEM: the trusted source encrypts its whole config.
 * `audience` is the entity ID of n8n as the service provider.
 */
export function fromSamlSettings(
	settings: SamlPreferences,
	{
		metadata,
		signingPrivateKey,
		audience,
	}: { metadata: string; signingPrivateKey: string | undefined; audience: string },
): TrustedSourceConfigInput {
	return {
		version: 3,
		authentication: {
			type: 'saml',
			metadata,
			metadataUrl: settings.metadataUrl || undefined,
			ignoreSSL: settings.ignoreSSL,
			loginBinding: settings.loginBinding,
			acsBinding: settings.acsBinding,
			authnRequestsSigned: settings.authnRequestsSigned,
			wantAssertionsSigned: settings.wantAssertionsSigned,
			wantMessageSigned: settings.wantMessageSigned,
			signatureConfig: settings.signatureConfig,
			signingCertificate: settings.signingCertificate || undefined,
			signingPrivateKey: signingPrivateKey || undefined,
		},
		surfaces: { 'sso-login': { audiences: [audience] } },
		'sso-login': {
			saml: {
				enabled: settings.loginEnabled ?? false,
				loginLabel: settings.loginLabel,
				emailVerifiedRequired: settings.emailVerifiedRequired,
				relayState: settings.relayState,
				mapping: settings.mapping,
			},
		},
	};
}
