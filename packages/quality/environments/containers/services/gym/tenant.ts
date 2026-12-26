import { randomUUID } from 'node:crypto';

import { anthropic } from './anthropic';
import { GymClient } from './client';
import { slack } from './slack';

export const providers = { slack, anthropic };

type Provider = keyof typeof providers;
export type GymTenant = { [K in Provider]: ReturnType<(typeof providers)[K]['create']> };

export async function createGymTenant(apiUrl: string, harnessToken: string): Promise<GymTenant> {
	const id = randomUUID();
	const tenants = new GymClient(apiUrl + '/tenants', harnessToken);
	const client = new GymClient(apiUrl + '/tenants/' + id, harnessToken);
	const services = Object.keys(providers) as Provider[];
	await tenants.request('', 'POST', { id, services });

	const helpers = {} as GymTenant;
	for (const service of services) {
		const { token } = await client.request<{ token: string }>('/credentials', 'POST', {
			service,
		});
		Object.assign(helpers, { [service]: providers[service].create(client, token) });
	}

	return helpers;
}
