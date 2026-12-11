import type { OperationContext } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import {
	CredentialConnectionCleanupProxy,
	type CredentialConnectionCleanupProvider,
} from '../credential-connection-cleanup-proxy.service';

describe('CredentialConnectionCleanupProxy', () => {
	const ctx = mock<OperationContext>();

	it('is a no-op when no provider is registered', async () => {
		const proxy = new CredentialConnectionCleanupProxy();

		await expect(proxy.cleanupOrphanedEntriesForUsers(['user-1'], ctx)).resolves.toBeUndefined();
	});

	it('delegates to the registered provider with userIds and ctx', async () => {
		const proxy = new CredentialConnectionCleanupProxy();
		const provider = mock<CredentialConnectionCleanupProvider>();
		proxy.registerProvider(provider);

		await proxy.cleanupOrphanedEntriesForUsers(['user-1', 'user-2'], ctx);

		expect(provider.cleanupOrphanedEntriesForUsers).toHaveBeenCalledExactlyOnceWith(
			['user-1', 'user-2'],
			ctx,
		);
	});

	it('skips the provider when userIds is empty', async () => {
		const proxy = new CredentialConnectionCleanupProxy();
		const provider = mock<CredentialConnectionCleanupProvider>();
		proxy.registerProvider(provider);

		await proxy.cleanupOrphanedEntriesForUsers([], ctx);

		expect(provider.cleanupOrphanedEntriesForUsers).not.toHaveBeenCalled();
	});
});
