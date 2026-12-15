import '../../openapi-extend';

import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { promotionDisplayNameSchema } from './promotion-common.dto';
import { n8nIdSchema } from '../../schemas/id.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const promotionProviderTypeSchema = z.enum(['git', 'gitlab']);
export type PromotionProviderType = z.infer<typeof promotionProviderTypeSchema>;

/** A token authenticates Git over HTTP(S) and can also authenticate a host API. */
export const promotionProviderAuthTypeSchema = z.enum(['ssh-key', 'token']);
export type PromotionProviderAuthType = z.infer<typeof promotionProviderAuthTypeSchema>;

export const promotionProviderTypeCapabilities = {
	git: {
		authTypes: ['ssh-key', 'token'],
		hasHostApi: false,
		supportsReviews: false,
		tokenUsername: null,
	},
	gitlab: { authTypes: ['token'], hasHostApi: true, supportsReviews: true, tokenUsername: 'n8n' },
} as const satisfies Record<
	PromotionProviderType,
	{
		authTypes: readonly PromotionProviderAuthType[];
		hasHostApi: boolean;
		/** Whether n8n can open and enforce a review, so "Always required" applies. */
		supportsReviews: boolean;
		/** Null means the user supplies the Git transport username. */
		tokenUsername: string | null;
	}
>;

export type PromotionGitHostType = {
	[T in PromotionProviderType]: (typeof promotionProviderTypeCapabilities)[T]['hasHostApi'] extends true
		? T
		: never;
}[PromotionProviderType];

export const isPromotionGitHostType = (type: PromotionProviderType): type is PromotionGitHostType =>
	promotionProviderTypeCapabilities[type].hasHostApi;

export const supportsPromotionReviews = (type: PromotionProviderType) =>
	promotionProviderTypeCapabilities[type].supportsReviews;

export const supportsPromotionAuthType = (
	type: PromotionProviderType,
	authType: PromotionProviderAuthType,
) => promotionProviderTypeCapabilities[type].authTypes.some((supported) => supported === authType);

/** Key algorithms the backend can generate for an `ssh-key` provider. */
export const promotionSshKeyTypeSchema = z.enum(['ed25519', 'rsa']);
export type PromotionSshKeyType = z.infer<typeof promotionSshKeyTypeSchema>;

/**
 * The backend writes the public key and key type when it generates the key pair.
 * No request schema accepts them.
 */
export const promotionGitSshKeyConfigSchema = z
	.object({
		schemaVersion: z.literal(1),
		publicKey: z.string().min(1),
		keyType: promotionSshKeyTypeSchema,
	})
	.strict();

/** HTTP(S) keeps the username with the password, so there is nothing public. */
export const promotionGitTokenConfigSchema = z.object({ schemaVersion: z.literal(1) }).strict();

function isPlainHttpUrl(value: string) {
	for (const char of value) {
		if (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) return false;
	}
	try {
		const url = new URL(value);
		return (
			['http:', 'https:'].includes(url.protocol) &&
			!url.username &&
			!url.password &&
			!url.search &&
			!url.hash
		);
	} catch {
		return false;
	}
}

export const promotionGitHostBaseUrlSchema = z.string().trim().refine(isPlainHttpUrl, {
	message: 'Base URL must be an HTTP(S) URL without credentials, a query, or a fragment',
});

export const promotionGitHostConfigSchema = z
	.object({
		schemaVersion: z.literal(1),
		baseUrl: promotionGitHostBaseUrlSchema,
	})
	.strict();
export type PromotionGitHostConfig = z.infer<typeof promotionGitHostConfigSchema>;

/**
 * Config schema for each auth type. Use this map once the auth type is known: the
 * union below accepts either shape and cannot tell them apart. A new provider type
 * adds its own map.
 */
export const promotionGitConfigSchemas = {
	'ssh-key': promotionGitSshKeyConfigSchema,
	token: promotionGitTokenConfigSchema,
} as const;

export const promotionProviderConfigSchema = z.union([
	promotionGitSshKeyConfigSchema,
	promotionGitTokenConfigSchema,
	promotionGitHostConfigSchema,
]);
export type PromotionProviderConfig = z.infer<typeof promotionProviderConfigSchema>;

// Trim the username, so a padded value is never saved.
const promotionUsernameSchema = z.string().trim().min(1);
// Do not trim the password. A token is saved exactly as sent, and a blank one is rejected.
const promotionSecretSchema = z.string().min(1);

/*
 * The auth payload carries its own `authType`, so it is a discriminated union and
 * a request cannot pair one auth type with another's fields. Keeping the
 * discriminator inside `auth` rather than beside it is what lets the request body
 * stay a plain object: only a field can be a union here, not the body root.
 *
 * Responses have no `auth` at all, so they report `authType` at the top level.
 */

/** The backend generates the key pair. The caller only picks the algorithm. */
export const promotionGitSshKeyAuthInputSchema = z
	.object({
		authType: z.literal('ssh-key'),
		keyType: promotionSshKeyTypeSchema.prefault('ed25519'),
	})
	.strict();

/**
 * The same payload for an update, but `keyType` has no default. An omitted value
 * stays omitted, so the service can rotate the key with the algorithm the provider
 * already uses. A default here would turn an `rsa` provider into an `ed25519` one
 * on an edit that never mentioned the key.
 */
export const promotionGitSshKeyAuthUpdateSchema = z
	.object({
		authType: z.literal('ssh-key'),
		keyType: promotionSshKeyTypeSchema.optional(),
	})
	.strict();

export const promotionGitTokenAuthInputSchema = z
	.object({
		authType: z.literal('token'),
		username: promotionUsernameSchema.optional().openapi({
			description:
				'Required for plain Git token authentication. For GitLab, the service ignores this field and uses n8n for Git transport.',
		}),
		password: promotionSecretSchema,
	})
	.strict();

const promotionGitTokenAuthVariant =
	promotionGitTokenAuthInputSchema.openapi('PromotionGitTokenAuth');

export const promotionProviderAuthInputSchema = z.discriminatedUnion('authType', [
	promotionGitSshKeyAuthInputSchema.openapi('PromotionGitSshKeyAuth'),
	promotionGitTokenAuthVariant,
]);
export type PromotionProviderAuthInput = z.infer<typeof promotionProviderAuthInputSchema>;

export const promotionProviderAuthUpdateSchema = z.discriminatedUnion('authType', [
	promotionGitSshKeyAuthUpdateSchema.openapi('PromotionGitSshKeyAuthUpdate'),
	promotionGitTokenAuthVariant,
]);
export type PromotionProviderAuthUpdate = z.infer<typeof promotionProviderAuthUpdateSchema>;

/**
 * The auth type is stated once, inside `auth`, so it always matches the credentials
 * beside it. The service reads it from there for the `authType` column.
 *
 * A Git host takes a public config with its base URL. Plain Git generates its
 * config. The service checks the provider, auth method, and config together.
 */
export class CreatePromotionProviderDto extends Z.class(
	{
		name: promotionDisplayNameSchema,
		type: promotionProviderTypeSchema,
		auth: promotionProviderAuthInputSchema,
		config: promotionGitHostConfigSchema.optional(),
	},
	{ strict: true },
) {}

/**
 * Type cannot change. A host can change its base URL. Plain Git keeps its generated
 * config. Leaving out auth keeps the stored credentials. Sending it replaces them.
 *
 * `auth.authType` states which credentials are being sent, and the auth type itself
 * cannot change, so the service compares it with the stored one and rejects a
 * mismatch. It also reads an omitted `keyType` from the provider's current key type,
 * so rotating an `rsa` key keeps it `rsa`.
 */
const updatePromotionProviderSchema = z
	.object({
		name: promotionDisplayNameSchema.optional(),
		auth: promotionProviderAuthUpdateSchema.optional(),
		config: promotionGitHostConfigSchema.optional(),
	})
	.strict()
	.refine(
		({ name, auth, config }) => name !== undefined || auth !== undefined || config !== undefined,
		{
			message: 'At least one field is required',
		},
	)
	.openapi({ minProperties: 1 });

type UpdatePromotionProvider = z.infer<typeof updatePromotionProviderSchema>;

export class UpdatePromotionProviderDto implements UpdatePromotionProvider {
	name?: string;

	auth?: PromotionProviderAuthUpdate;

	config?: PromotionGitHostConfig;

	static schema = updatePromotionProviderSchema;

	constructor(data: UpdatePromotionProvider) {
		Object.assign(this, updatePromotionProviderSchema.parse(data));
	}

	static safeParse(data: unknown) {
		return updatePromotionProviderSchema.safeParse(data);
	}

	static parse(data: unknown) {
		return updatePromotionProviderSchema.parse(data);
	}
}

/** Leaves out `auth`, which is never returned. */
export const promotionProviderPublicSchema = z.object({
	id: n8nIdSchema,
	name: z.string(),
	type: promotionProviderTypeSchema,
	authType: promotionProviderAuthTypeSchema,
	config: promotionProviderConfigSchema,
	createdAt: isoDateTime(),
	updatedAt: isoDateTime(),
});

export class PromotionProviderPublicDto extends Z.class(promotionProviderPublicSchema.shape) {}

/**
 * A provider without its public config. Used for list rows and inside an
 * environment, neither of which shows the public config. Only the provider detail
 * route does.
 */
export const promotionProviderSummarySchema = promotionProviderPublicSchema.omit({ config: true });

export class PromotionProviderListPublicDto extends Z.class({
	data: z.array(promotionProviderSummarySchema).max(ARRAY_MAX_LENGTH),
	nextCursor: z.string().nullable(),
}) {}

/**
 * Returns the generated public key on its own, so a client does not have to read
 * the config variant. `token` providers have none.
 */
export class PromotionProviderCreatedPublicDto extends Z.class({
	provider: promotionProviderPublicSchema,
	publicKey: z.string().nullable(),
}) {}

export class ListPromotionProvidersQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}
