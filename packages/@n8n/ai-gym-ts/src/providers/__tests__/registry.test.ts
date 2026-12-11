import { runConformance } from '../../conformance/conformance';
import { PROVIDER_CONFORMANCE } from '../../conformance/providers';
import { createAiGym, type Tenant } from '../../index';
import { BUILT_IN_PROVIDERS, builtInProviders } from '../registry';

describe.each(BUILT_IN_PROVIDERS.map((provider) => [provider.id, provider] as const))(
	'the %s provider',
	(id, provider) => {
		it('loads a service for each service it declares, with the same slug and hosts', async () => {
			const loaded = await provider.load();

			expect(Object.keys(loaded).sort()).toEqual(
				provider.services.map((service) => service.slug).sort(),
			);
			for (const declared of provider.services) {
				expect(loaded[declared.slug].slug).toBe(declared.slug);
				expect([...loaded[declared.slug].hosts].sort()).toEqual([...declared.hosts].sort());
			}
		});

		it('names only its own services for n8n node and credential types', () => {
			const slugs = new Set(provider.services.map((service) => service.slug));

			for (const service of Object.values(provider.n8n.nodeTypes)) expect(slugs).toContain(service);
			for (const { service } of Object.values(provider.n8n.credentialTypes)) {
				expect(slugs).toContain(service);
			}
		});

		it('has conformance cases', () => {
			expect(PROVIDER_CONFORMANCE[id]?.cases.length).toBeGreaterThan(0);
		});

		it('keeps each record and index of its cases in its store namespaces', async () => {
			const gym = await createAiGym({ enabledProviders: [id] });
			try {
				let exported: Awaited<ReturnType<Tenant['export']>> | undefined;
				await runConformance(
					gym,
					PROVIDER_CONFORMANCE[id],
					'plain',
					`namespaces-${id}`,
					async (tenant) => {
						exported = await (tenant as Tenant).export();
					},
				);

				expect(exported?.providers.map((saved) => saved.id)).toEqual([id]);
				const names = [
					...(exported?.providers[0].store.kinds.map(([kind]) => kind) ?? []),
					...(exported?.providers[0].store.indexes.map(([name]) => name) ?? []),
				];
				expect(names.length).toBeGreaterThan(0);
				for (const name of names) {
					expect(provider.storeNamespaces).toContain(name.slice(0, name.indexOf('.')));
				}
			} finally {
				gym.close();
			}
		});
	},
);

describe('builtInProviders', () => {
	it('returns every built-in provider by default, and the named ones in manifest order', () => {
		expect(builtInProviders().map((provider) => provider.id)).toEqual([
			'slack',
			'linear',
			'google-sheets',
		]);
		expect(builtInProviders(['google-sheets', 'slack']).map((provider) => provider.id)).toEqual([
			'slack',
			'google-sheets',
		]);
	});

	it('refuses an unknown provider ID, with the list of the known ones', () => {
		expect(() => builtInProviders(['slack', 'jira'])).toThrow(
			'The AI Gym has no provider jira. The providers are slack, linear, google-sheets.',
		);
	});

	it('loads no provider code before the first use', async () => {
		const gym = await createAiGym();
		await gym.createTenant({ id: 'idle' });

		expect(gym.loadedServiceCount).toBe(0);
		gym.close();
	});

	it('does not answer a host of a provider that is not enabled', async () => {
		const gym = await createAiGym({ enabledProviders: ['linear'] });
		const tenant = await gym.createTenant({ id: 'no-slack' });

		await expect(
			tenant.requestHandler()({ method: 'POST', url: 'https://slack.com/api/auth.test' }),
		).resolves.toBeUndefined();
		await expect(tenant.mintCredential('slack')).rejects.toThrow('The Gym has no service slack.');
		gym.close();
	});
});
