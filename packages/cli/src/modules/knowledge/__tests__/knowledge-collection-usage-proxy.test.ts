import { KnowledgeCollectionUsageProxy } from '../knowledge-collection-usage-proxy';

describe('KnowledgeCollectionUsageProxy', () => {
	it('counts no agent while the agents module has not registered', async () => {
		const proxy = new KnowledgeCollectionUsageProxy();

		await expect(proxy.countAgentsByCollection(['collection-1'])).resolves.toEqual(new Map());
	});

	it('finds no agent while the agents module has not registered', async () => {
		const proxy = new KnowledgeCollectionUsageProxy();

		await expect(proxy.findAgents(['agent-1'], {})).resolves.toEqual([]);
	});

	it('counts Agents as off while the agents module has not registered', async () => {
		const proxy = new KnowledgeCollectionUsageProxy();

		await expect(proxy.isAgentsEnabled()).resolves.toBe(false);
	});

	it.each([true, false])(
		'answers the Agents switch of the registered implementation (%s)',
		async (enabled) => {
			const proxy = new KnowledgeCollectionUsageProxy();
			proxy.register({
				countAgentsByCollection: vi.fn(),
				findAgents: vi.fn(),
				isAgentsEnabled: async () => enabled,
			});

			await expect(proxy.isAgentsEnabled()).resolves.toBe(enabled);
		},
	);

	it('returns the counts of the registered implementation', async () => {
		const proxy = new KnowledgeCollectionUsageProxy();
		const countAgentsByCollection = vi.fn().mockResolvedValue(new Map([['collection-1', 2]]));
		proxy.register({ countAgentsByCollection, findAgents: vi.fn(), isAgentsEnabled: vi.fn() });

		await expect(proxy.countAgentsByCollection(['collection-1', 'collection-2'])).resolves.toEqual(
			new Map([['collection-1', 2]]),
		);
		expect(countAgentsByCollection).toHaveBeenCalledWith(['collection-1', 'collection-2']);
	});

	it('does not ask the agents module when there are no collections', async () => {
		const proxy = new KnowledgeCollectionUsageProxy();
		const countAgentsByCollection = vi.fn().mockResolvedValue(new Map());
		proxy.register({ countAgentsByCollection, findAgents: vi.fn(), isAgentsEnabled: vi.fn() });

		await expect(proxy.countAgentsByCollection([])).resolves.toEqual(new Map());
		expect(countAgentsByCollection).not.toHaveBeenCalled();
	});
});
