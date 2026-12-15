import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const SamlLoginBindingSchema = z.enum(['redirect', 'post']);

/** Schema for configuring the signature in SAML requests/responses. */
const SignatureConfigSchema = z.object({
	prefix: z.string().prefault('ds'),
	location: z.object({
		reference: z.string(),
		action: z.enum(['before', 'after', 'prepend', 'append']),
	}),
});

/** Same shape without defaults — required for full-object Public API PUTs. */
const SignatureConfigRequiredSchema = z.object({
	prefix: z.string(),
	location: z.object({
		reference: z.string(),
		action: z.enum(['before', 'after', 'prepend', 'append']),
	}),
});

export class SamlPreferencesAttributeMapping extends Z.class({
	/** SAML attribute mapped to the user's email. */
	email: z.string(),
	/** SAML attribute mapped to the user's first name. */
	firstName: z.string(),
	/** SAML attribute mapped to the user's last name. */
	lastName: z.string(),
	/** SAML attribute mapped to the user's principal name. */
	userPrincipalName: z.string(),
	/**
	 * SAML attribute that states whether the identity provider verified the user's email.
	 * Accepted values are `true` and `false`, case-insensitive.
	 */
	emailVerified: z.string().optional(),
	/** SAML attribute mapped to the n8n instance role. */
	n8nInstanceRole: z.string().optional(),
	/** Each element in the array is formatted like "<projectId>:<role>" */
	n8nProjectRoles: z.array(z.string()).max(ARRAY_MAX_LENGTH).optional(),
}) {}

export class SamlPreferences extends Z.class({
	/** Mapping of SAML attributes to user fields. */
	mapping: SamlPreferencesAttributeMapping.schema.optional(),
	/** SAML metadata in XML format. */
	metadata: z.string().optional(),
	metadataUrl: z.string().optional(),

	ignoreSSL: z.boolean().prefault(false),
	loginBinding: SamlLoginBindingSchema.prefault('redirect'),
	/** Whether SAML login is enabled. */
	loginEnabled: z.boolean().optional(),
	/** Label for the SAML login button. on the Auth screen */
	loginLabel: z.string().optional(),

	authnRequestsSigned: z.boolean().prefault(false),
	wantAssertionsSigned: z.boolean().prefault(true),
	wantMessageSigned: z.boolean().prefault(true),
	/**
	 * Whether the identity provider must assert a verified email before a login is
	 * linked to an existing user by email. When disabled, only an explicit negative
	 * assertion is rejected. Optional so that stored settings and the UI stay valid.
	 */
	emailVerifiedRequired: z.boolean().optional(),

	/** PEM-encoded private key for signing SAML AuthnRequests. Stored encrypted at rest. */
	signingPrivateKey: z.string().optional(),
	/** PEM-encoded certificate containing the public key matching signingPrivateKey. */
	signingCertificate: z.string().optional(),

	acsBinding: SamlLoginBindingSchema.prefault('post'),
	signatureConfig: SignatureConfigSchema.prefault({
		prefix: 'ds',
		location: {
			reference: '/samlp:Response/saml:Issuer',
			action: 'after',
		},
	}),

	relayState: z.string().prefault(''),
}) {}

/**
 * Public API PUT body for SAML configuration. Clients must send every writable
 * field; use empty strings / empty arrays when a value is unset.
 */
export class UpdateSamlConfigurationDto extends Z.class({
	mapping: z.object({
		email: z.string(),
		firstName: z.string(),
		lastName: z.string(),
		userPrincipalName: z.string(),
		emailVerified: z.string(),
		n8nInstanceRole: z.string(),
		n8nProjectRoles: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	}),
	metadata: z.string(),
	metadataUrl: z.string(),
	ignoreSSL: z.boolean(),
	loginBinding: SamlLoginBindingSchema,
	loginEnabled: z.boolean(),
	loginLabel: z.string(),
	authnRequestsSigned: z.boolean(),
	wantAssertionsSigned: z.boolean(),
	wantMessageSigned: z.boolean(),
	emailVerifiedRequired: z.boolean(),
	signingPrivateKey: z.string(),
	signingCertificate: z.string(),
	acsBinding: SamlLoginBindingSchema,
	signatureConfig: SignatureConfigRequiredSchema,
	relayState: z.string(),
}) {}
