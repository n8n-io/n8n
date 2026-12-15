import { z } from 'zod';

import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

const aiGatewayProviderConfigEntryShape = {
	gatewayPath: z.string(),
	urlField: z.string(),
	apiKeyField: z.string(),
	// Maps a credential URL field to the gateway path it should be rewritten to.
	// Lets a single credential fan out to multiple gateway providers. When present,
	// it is authoritative over `urlField`/`gatewayPath`.
	routing: z.record(z.string(), z.string()).optional(),
};

export class AiGatewayProviderConfigEntry extends Z.class(aiGatewayProviderConfigEntryShape) {}

const aiGatewayPromotionSchema = z.object({
	text: z.string(),
	// Node types to show the promotion on. A Tool variant matches its base node type.
	nodes: z.array(z.string()).max(ARRAY_MAX_LENGTH).min(1),
	startsAt: z.string().optional(),
	endsAt: z.string().optional(),
});

export type AiGatewayPromotion = z.infer<typeof aiGatewayPromotionSchema>;

export class AiGatewayConfigDto extends Z.class({
	nodes: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	credentialTypes: z.array(z.string()).max(ARRAY_MAX_LENGTH),
	providerConfig: z.record(z.string(), z.object(aiGatewayProviderConfigEntryShape)),
	supportedActions: z
		.record(z.string(), z.record(z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)))
		.optional(),
	minNodeTypeVersion: z.record(z.string(), z.number()).optional(),
	hiddenNodeProperties: z.record(z.string(), z.array(z.string()).max(ARRAY_MAX_LENGTH)).optional(),
	// Drop each malformed promotion on its own, so it cannot hide valid promotions
	// or make the whole config invalid.
	promotions: z
		.array(z.unknown())
		.max(ARRAY_MAX_LENGTH)
		.transform((items) =>
			items.flatMap((item) => {
				const parsed = aiGatewayPromotionSchema.safeParse(item);
				return parsed.success ? [parsed.data] : [];
			}),
		)
		.optional()
		.catch(undefined),
}) {}
