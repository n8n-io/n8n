import { AiGatewayModelPricesQueryDto } from '../ai-gateway-model-prices.dto';

describe('AiGatewayModelPricesQueryDto', () => {
	it('splits comma-separated model ids', () => {
		const result = AiGatewayModelPricesQueryDto.safeParse({
			models: 'openai/gpt-4.1, moonshotai/kimi-k2.6,,openrouter/openai/gpt-4o',
		});

		expect(result.success).toBe(true);
		expect(result.data?.models).toEqual([
			'openai/gpt-4.1',
			'moonshotai/kimi-k2.6',
			'openrouter/openai/gpt-4o',
		]);
	});

	it.each([
		['an empty list', ''],
		['an id without a provider', 'gpt-4.1'],
		['an id with spaces', 'openai/gpt 4.1'],
		['more than 20 ids', Array.from({ length: 21 }, (_, i) => `openai/m${i}`).join(',')],
	])('rejects %s', (_name, models) => {
		expect(AiGatewayModelPricesQueryDto.safeParse({ models }).success).toBe(false);
	});
});
