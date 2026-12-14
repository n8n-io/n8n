import { z } from 'zod';

import { Z } from '../../zod-class';

/** A model id in models.dev format: `<provider>/<model>`, for example `openai/gpt-4.1-mini`. */
const catalogModelIdSchema = z
	.string()
	.regex(/^[a-z0-9-]+\/[A-Za-z0-9._:/-]+$/)
	.max(200);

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
}

/** The price of each requested model, or `null` when the catalog has no price for it. */
export type AiGatewayModelPricesResponse = Record<string, AiGatewayModelPrice | null>;
