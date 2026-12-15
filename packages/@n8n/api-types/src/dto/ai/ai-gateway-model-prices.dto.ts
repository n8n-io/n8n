import { z } from 'zod';

import { Z } from '../../zod-class';

/**
 * The models.dev providers whose list prices n8n compares with Gateway credits prices.
 * n8n keeps only the prices of these providers in memory.
 */
export const AI_MODEL_PRICE_PROVIDERS = ['openai', 'anthropic', 'google', 'xai'] as const;

export type AiModelPriceProvider = (typeof AI_MODEL_PRICE_PROVIDERS)[number];

const priceProviders: ReadonlySet<string> = new Set(AI_MODEL_PRICE_PROVIDERS);

export function isAiModelPriceProvider(value: string): value is AiModelPriceProvider {
	return priceProviders.has(value);
}

/** A model id in models.dev format: `<provider>/<model>`, for example `openai/gpt-5.5`. */
const catalogModelIdSchema = z
	.string()
	.regex(/^[a-z0-9-]+\/[A-Za-z0-9._:/-]+$/)
	.max(200)
	.refine((id) => isAiModelPriceProvider(id.slice(0, id.indexOf('/'))), {
		message: 'Unsupported provider',
	});

export class AiGatewayModelPricesQueryDto extends Z.class({
	/** Comma-separated model ids, at most 20. */
	models: z
		.string()
		.transform((value) =>
			value
				.split(',')
				.map((id) => id.trim())
				.filter(Boolean),
		)
		.pipe(z.array(catalogModelIdSchema).min(1).max(20)),
}) {}

/** List prices in USD per million tokens. */
export interface AiGatewayModelPrice {
	input: number;
	output: number;
	/** The models.dev model family, for example `gpt-sol` or `claude-haiku`. */
	family?: string;
}

/** The price of each requested model, or `null` when the catalog has no price for it. */
export type AiGatewayModelPricesResponse = Record<string, AiGatewayModelPrice | null>;
