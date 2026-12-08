import type { SamlPreferences } from '@n8n/api-types';
import {
	samlProviderOf,
	type TrustedSourceConfigInput,
	type TrustedSourceConfigLatest,
} from '@n8n/inbound-auth';

/** The name of the trusted source the SAML save creates when no source has the IdP entity ID. */
export const SAML_TRUSTED_SOURCE_NAME = 'SSO (SAML)';

const DEFAULT_SIGNATURE_CONFIG: NonNullable<SamlPreferences['signatureConfig']> = {
	prefix: 'ds',
	location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
};

/**
 * The trusted-source config that mirrors the SAML settings. The identity provider goes in
 * `authentication`; what only the n8n sign-in reads goes in `login.saml`. `signingPrivateKey` must
 * be plain PEM: the whole config document is encrypted at rest.
 */
export function fromSamlSettings(
	prefs: SamlPreferences,
	signingPrivateKey: string | undefined,
): TrustedSourceConfigInput {
	return {
		version: 3,
		authentication: {
			type: 'saml',
			metadata: prefs.metadata ?? '',
			metadataUrl: prefs.metadataUrl || undefined,
			loginBinding: prefs.loginBinding,
			acsBinding: prefs.acsBinding,
			authnRequestsSigned: prefs.authnRequestsSigned,
			wantAssertionsSigned: prefs.wantAssertionsSigned,
			wantMessageSigned: prefs.wantMessageSigned,
			signatureConfig: prefs.signatureConfig,
		},
		surfaces: { 'sso-login': {} },
		login: {
			enabled: prefs.loginEnabled ?? false,
			emailVerifiedRequired: prefs.emailVerifiedRequired,
			saml: {
				enabled: prefs.loginEnabled ?? false,
				emailVerifiedRequired: prefs.emailVerifiedRequired,
				loginLabel: prefs.loginLabel ?? 'SAML',
				ignoreSSL: prefs.ignoreSSL,
				relayState: prefs.relayState,
				mapping: prefs.mapping,
				signingPrivateKey: signingPrivateKey || undefined,
				signingCertificate: prefs.signingCertificate || undefined,
			},
		},
	};
}

/** The SAML settings a source holds, or `undefined` when it holds no SAML login. */
export function toSamlSettings(config: TrustedSourceConfigLatest): SamlPreferences | undefined {
	const saml = config.login?.saml;
	const provider = samlProviderOf(config);
	if (!saml || !provider) return undefined;
	return {
		mapping: saml.mapping,
		metadata: provider.metadata,
		metadataUrl: provider.metadataUrl ?? '',
		ignoreSSL: saml.ignoreSSL,
		loginBinding: provider.loginBinding,
		loginEnabled: saml.enabled,
		loginLabel: saml.loginLabel,
		authnRequestsSigned: provider.authnRequestsSigned,
		wantAssertionsSigned: provider.wantAssertionsSigned,
		wantMessageSigned: provider.wantMessageSigned,
		emailVerifiedRequired: saml.emailVerifiedRequired,
		signingPrivateKey: saml.signingPrivateKey,
		signingCertificate: saml.signingCertificate,
		acsBinding: provider.acsBinding,
		signatureConfig: provider.signatureConfig ?? DEFAULT_SIGNATURE_CONFIG,
		relayState: saml.relayState,
	};
}
