import { createAiGym } from '../../../index';
import { linearProvider } from '../index';

describe('the linear provider', () => {
	it('loads the service it declares, with the same slug and hosts', async () => {
		const loaded = await linearProvider.load();

		expect(Object.keys(loaded)).toEqual(['linear']);
		expect(loaded.linear.slug).toBe('linear');
		expect([...loaded.linear.hosts]).toEqual(linearProvider.services[0].hosts);
	});

	it('loads no code before the first Linear call, and keeps its records in its namespace', async () => {
		const gym = await createAiGym({ enabledProviders: ['linear'] });
		const tenant = await gym.createTenant({ id: 'lazy-linear' });
		expect(gym.loadedServiceCount).toBe(0);

		const { token } = await tenant.mintCredential('linear');
		const reply = await tenant.requestHandler({ services: ['linear'] })({
			method: 'POST',
			url: 'https://api.linear.app/graphql',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { query: '{ viewer { email } }' },
		});

		expect(gym.loadedServiceCount).toBe(1);
		expect(reply?.body).toEqual({ data: { viewer: { email: 'mia@acme.test' } } });
		const state = await tenant.state('linear');
		expect(state.teams).toEqual([expect.objectContaining({ key: 'ENG', name: 'Engineering' })]);
		gym.close();
	});

	it('declares the Linear MCP server, so a test chat routes an agent MCP server to it', async () => {
		const gym = await createAiGym({ enabledProviders: ['linear'] });
		const [manifest] = (await gym.manifest()).providers;

		expect(manifest.n8n.mcpServers).toEqual({ 'https://mcp.linear.app/mcp': 'linear' });
		gym.close();
	});

	it('answers 501 for a path or a method that it does not serve', async () => {
		const gym = await createAiGym({ enabledProviders: ['linear'] });
		const tenant = await gym.createTenant({ id: 'linear-paths' });
		const { token } = await tenant.mintCredential('linear');
		const call = tenant.requestHandler({ services: ['linear'] });
		const headers = { authorization: `Bearer ${token}` };

		expect(
			(await call({ method: 'GET', url: 'https://api.linear.app/graphql', headers }))?.statusCode,
		).toBe(501);
		expect(
			(await call({ method: 'POST', url: 'https://api.linear.app/rest', headers }))?.statusCode,
		).toBe(501);
		gym.close();
	});
});
