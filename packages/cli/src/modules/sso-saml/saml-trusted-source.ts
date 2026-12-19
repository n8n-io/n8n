import type { SamlPreferences } from '@n8n/api-types';
import type { TrustedSourceConfigInput, TrustedSourceConfigLatest } from '@n8n/inbound-auth';

/**
 * The trusted-source config that mirrors the SAML settings. Every setting goes in the `sso-login`
 * block. A source that already has the issuer of the identity provider takes only that block, so
 * `authentication` holds no SAML data and `identity` keeps its defaults.
 *
 * `metadata` is the validated document, also when the admin gave a metadata URL. The signing
 * private key stays as the settings hold it: encrypted.
 */
export function fromSamlSettings(
	settings: SamlPreferences & { metadata: string },
): TrustedSourceConfigInput {
	return {
		version: 3,
		authentication: { type: 'saml' },
		// No audience: n8n derives its entity ID as the service provider from the instance URL.
		surfaces: { 'sso-login': {} },
		'sso-login': {
			saml: {
				enabled: settings.loginEnabled ?? false,
				loginLabel: settings.loginLabel,
				emailVerifiedRequired: settings.emailVerifiedRequired,
				relayState: settings.relayState,
				mapping: settings.mapping,
				metadata: settings.metadata,
				metadataUrl: settings.metadataUrl || undefined,
				ignoreSSL: settings.ignoreSSL,
				loginBinding: settings.loginBinding,
				acsBinding: settings.acsBinding,
				authnRequestsSigned: settings.authnRequestsSigned,
				wantAssertionsSigned: settings.wantAssertionsSigned,
				wantMessageSigned: settings.wantMessageSigned,
				signatureConfig: settings.signatureConfig,
				signingCertificate: settings.signingCertificate || undefined,
				signingPrivateKey: settings.signingPrivateKey || undefined,
			},
		},
	};
}

/** The SAML settings a source holds, or `undefined` when it has no SAML login. */
export function toSamlSettings(config: TrustedSourceConfigLatest): SamlPreferences | undefined {
	const saml = config['sso-login']?.saml;
	if (!saml) return undefined;
	return {
		mapping: saml.mapping,
		metadata: saml.metadata,
		metadataUrl: saml.metadataUrl,
		ignoreSSL: saml.ignoreSSL,
		loginBinding: saml.loginBinding,
		loginEnabled: saml.enabled,
		loginLabel: saml.loginLabel,
		authnRequestsSigned: saml.authnRequestsSigned,
		wantAssertionsSigned: saml.wantAssertionsSigned,
		wantMessageSigned: saml.wantMessageSigned,
		emailVerifiedRequired: saml.emailVerifiedRequired,
		signingPrivateKey: saml.signingPrivateKey,
		signingCertificate: saml.signingCertificate,
		acsBinding: saml.acsBinding,
		signatureConfig: saml.signatureConfig,
		relayState: saml.relayState,
	};
}
