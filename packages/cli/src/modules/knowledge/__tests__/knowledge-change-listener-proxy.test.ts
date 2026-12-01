import { mock } from 'vitest-mock-extended';

import type { KnowledgeChangeListener } from '../knowledge-change-listener';
import { KnowledgeChangeListenerProxy } from '../knowledge-change-listener-proxy';

describe('KnowledgeChangeListenerProxy', () => {
	let proxy: KnowledgeChangeListenerProxy;
	let listener: ReturnType<typeof mock<KnowledgeChangeListener>>;

	beforeEach(() => {
		proxy = new KnowledgeChangeListenerProxy();
		listener = mock<KnowledgeChangeListener>();
	});

	it('reports no listener until a consumer registers one', () => {
		expect(proxy.isRegistered).toBe(false);

		proxy.register(listener);

		expect(proxy.isRegistered).toBe(true);
	});

	describe('with a registered listener', () => {
		beforeEach(() => {
			proxy.register(listener);
		});

		it('delegates refreshAgents with the agent ids', async () => {
			await proxy.refreshAgents(['agent-1', 'agent-2']);

			expect(listener.refreshAgents).toHaveBeenCalledWith(['agent-1', 'agent-2']);
		});

		it('skips refreshAgents when there is no agent to refresh', async () => {
			await proxy.refreshAgents([]);

			expect(listener.refreshAgents).not.toHaveBeenCalled();
		});

		it('hands every call to the last registered listener', async () => {
			const replacement = mock<KnowledgeChangeListener>();
			proxy.register(replacement);

			await proxy.refreshAgents(['agent-1']);

			expect(replacement.refreshAgents).toHaveBeenCalledWith(['agent-1']);
			expect(listener.refreshAgents).not.toHaveBeenCalled();
		});
	});

	describe('without a registered listener', () => {
		it('resolves refreshAgents, because the change has committed and there is no consumer to refresh', async () => {
			await expect(proxy.refreshAgents(['agent-1'])).resolves.toBeUndefined();
		});
	});
});
