import { describe, it, expect } from 'vitest';
import { isGatewayTrialRequestCostLimitError } from './gatewayErrors';

describe('isGatewayTrialRequestCostLimitError()', () => {
	const gatewayMessage =
		'Request is over your Gateway credits limit for trial plan. This execution was estimated to cost over the $0.50 limit. Upgrade to a paid plan, or use your own credential.';
	const gatewayBody = {
		error: {
			code: 'trial_request_cost_limit',
			type: 'ai_gateway_request_error',
			message: gatewayMessage,
		},
	};

	it('matches the gateway error code in the error data (Anthropic and Gemini nodes)', () => {
		expect(
			isGatewayTrialRequestCostLimitError({
				description: 'Some other text',
				context: { data: gatewayBody },
			}),
		).toBe(true);
	});

	it('matches the raw gateway response in messages (OpenAI node, Anthropic chat model)', () => {
		expect(
			isGatewayTrialRequestCostLimitError({
				description: null,
				context: {},
				messages: [`403 - ${JSON.stringify(gatewayBody)}`],
			}),
		).toBe(true);
	});

	it('matches the gateway message in the description when the code is lost (OpenAI and Gemini chat models)', () => {
		expect(
			isGatewayTrialRequestCostLimitError({
				description: gatewayMessage,
				context: {},
			}),
		).toBe(true);
	});

	it('does not match other forbidden errors', () => {
		expect(
			isGatewayTrialRequestCostLimitError({
				description: 'Forbidden - perhaps check your credentials?',
				context: { data: { error: { code: 'forbidden' } } },
				messages: ['403 - {"error":"forbidden"}'],
			}),
		).toBe(false);
	});
});
