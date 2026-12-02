import { asN8nRouterSideCall, N8N_ROUTER_TIER_HEADER } from '../n8n-router-side-call';

const router = { id: 'n8n-router/balanced', apiKey: 'jwt', baseURL: 'https://gw/v1' };

describe('asN8nRouterSideCall', () => {
	it('marks an n8n Router call as a simple task', () => {
		expect(asN8nRouterSideCall(router)).toEqual({
			...router,
			headers: { [N8N_ROUTER_TIER_HEADER]: 'simple' },
		});
	});

	it('keeps the headers the config already has, such as a custom preset', () => {
		const custom = {
			...router,
			id: 'n8n-router/custom',
			headers: { 'x-n8n-router-preset': 'abc' },
		};
		expect(asN8nRouterSideCall(custom)).toMatchObject({
			headers: { 'x-n8n-router-preset': 'abc', [N8N_ROUTER_TIER_HEADER]: 'simple' },
		});
	});

	it.each([
		['another provider', { id: 'openai/gpt-6-luna', apiKey: 'sk' }],
		['a model id string', 'n8n-router/balanced'],
	])('leaves %s unchanged', (_name, model) => {
		expect(asN8nRouterSideCall(model)).toBe(model);
	});
});
