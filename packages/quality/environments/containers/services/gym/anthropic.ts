import type { GymClient } from './client';

export const anthropic = {
	hostname: 'api.anthropic.com',
	create(client: GymClient, token: string) {
		return {
			token,
			async reply(match: string, text: string) {
				const { seeded } = await client.request<{ seeded: number }>('/seed/anthropic', 'POST', {
					scripts: [{ service: 'anthropic', match, text }],
				});
				if (seeded !== 1) throw new Error('Gym did not seed the Anthropic reply');
			},
		};
	},
};

export type AnthropicHelper = ReturnType<typeof anthropic.create>;
