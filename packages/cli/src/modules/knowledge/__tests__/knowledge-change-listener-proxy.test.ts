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

		it('delegates onCollectionDeleted with the agent ids', async () => {
			await proxy.onCollectionDeleted(['agent-1', 'agent-2']);

			expect(listener.onCollectionDeleted).toHaveBeenCalledWith(['agent-1', 'agent-2']);
		});

		it('skips onCollectionDeleted when the collection was on no agent', async () => {
			await proxy.onCollectionDeleted([]);

			expect(listener.onCollectionDeleted).not.toHaveBeenCalled();
		});

		it('hands every call to the last registered listener', async () => {
			const replacement = mock<KnowledgeChangeListener>();
			proxy.register(replacement);

			await proxy.onCollectionDeleted(['agent-1']);

			expect(replacement.onCollectionDeleted).toHaveBeenCalledWith(['agent-1']);
			expect(listener.onCollectionDeleted).not.toHaveBeenCalled();
		});
	});

	describe('without a registered listener', () => {
		it('resolves onCollectionDeleted, because the delete has committed and there is no consumer to tell', async () => {
			await expect(proxy.onCollectionDeleted(['agent-1'])).resolves.toBeUndefined();
		});
	});
});
