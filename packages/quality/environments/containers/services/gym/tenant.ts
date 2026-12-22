import { randomUUID } from 'node:crypto';

import { anthropic } from './anthropic';
import { GymClient } from './client';
import { slack } from './slack';

export const providers = { slack, anthropic };

type Provider = keyof typeof providers;
export type GymTenant = { [K in Provider]: ReturnType<(typeof providers)[K]['create']> };

export class GymHelper {
	constructor(private readonly apiUrl: string) {}

	async withTenant(use: (tenant: GymTenant) => Promise<void>) {
		const id = randomUUID();
		const tenants = new GymClient(this.apiUrl + '/tenants');
		const client = new GymClient(this.apiUrl + '/tenants/' + id);
		const services = Object.keys(providers) as Provider[];
		await tenants.request('', 'POST', { id, services });
		try {
			const helpers = {} as GymTenant;
			for (const service of services) {
				const { token } = await client.request<{ token: string }>('/credentials', 'POST', {
					service,
				});
				Object.assign(helpers, { [service]: providers[service].create(client, token) });
			}
			await use(helpers);
		} finally {
			await client.request('', 'DELETE');
		}
	}
}
