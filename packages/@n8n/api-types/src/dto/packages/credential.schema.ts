import '../../openapi-extend';

import { z } from 'zod';

import { credentialDescriptionSchema } from '../../schemas/credential-description.schema';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

/**
 * A plain value (boolean, number, string) can only be a setting of the credential type, or the
 * allowed domains list. The package reader checks this against the credential type and drops
 * every other plain value, so the schema accepts the shape and the reader decides.
 */
export type SerializedCredentialDataValue =
	| string
	| number
	| boolean
	| SerializedCredentialDataValue[]
	| { [key: string]: SerializedCredentialDataValue };

const serializedCredentialDataValueSchema: z.ZodType<SerializedCredentialDataValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.array(serializedCredentialDataValueSchema).max(ARRAY_MAX_LENGTH),
		z.record(z.string(), serializedCredentialDataValueSchema),
	]),
);

export const serializedCredentialDataSchema = z.record(
	z.string(),
	serializedCredentialDataValueSchema,
);

export type SerializedCredentialData = z.infer<typeof serializedCredentialDataSchema>;

export const serializedCredentialSchema = z
	.object({
		id: z.string().min(1),
		name: z.string().min(1),
		type: z.string().min(1),
		// Absent in packages that older n8n versions exported.
		description: credentialDescriptionSchema.optional(),
		data: serializedCredentialDataSchema.optional(),
		/** Names of the fields that have a value on the source but are not in the package. */
		omittedFields: z.array(z.string().min(1)).max(ARRAY_MAX_LENGTH).optional(),
		dataIsComplete: z.boolean().optional(),
	})
	.strict();

export type SerializedCredential = z.infer<typeof serializedCredentialSchema>;
