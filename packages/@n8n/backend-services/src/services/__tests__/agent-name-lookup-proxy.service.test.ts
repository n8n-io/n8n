import { mock } from 'vitest-mock-extended';

import { AgentNameLookupProxy, type AgentNameLookup } from '../agent-name-lookup-proxy.service';

describe('AgentNameLookupProxy', () => {
	it('gives no names when no provider is registered', async () => {
		const proxy = new AgentNameLookupProxy();

		await expect(proxy.findNamesByIds(['agent-1'])).resolves.toEqual(new Map());
	});

	it('delegates to the registered provider', async () => {
		const proxy = new AgentNameLookupProxy();
		const provider = mock<AgentNameLookup>();
		provider.findNamesByIds.mockResolvedValue(new Map([['agent-1', 'Support agent']]));
		proxy.registerProvider(provider);

		await expect(proxy.findNamesByIds(['agent-1'])).resolves.toEqual(
			new Map([['agent-1', 'Support agent']]),
		);
		expect(provider.findNamesByIds).toHaveBeenCalledWith(['agent-1']);
	});

	it('does not ask the provider for an empty list', async () => {
		const proxy = new AgentNameLookupProxy();
		const provider = mock<AgentNameLookup>();
		proxy.registerProvider(provider);

		await expect(proxy.findNamesByIds([])).resolves.toEqual(new Map());
		expect(provider.findNamesByIds).not.toHaveBeenCalled();
	});
});
