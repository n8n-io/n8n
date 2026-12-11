import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

export interface CredentialConnectionCleanupProvider {
	cleanupOrphanedEntriesForUsers(userIds: string[], ctx: OperationContext): Promise<void>;
}

/**
 * Proxy through which core services trigger per-user dynamic credential
 * connection cleanup inside the active transaction without importing the
 * dynamic-credentials module.
 *
 * `DynamicCredentialsModule.init()` registers the concrete provider. When no
 * provider is registered (feature disabled or module not loaded), calls are a
 * no-op.
 */
@Service()
export class CredentialConnectionCleanupProxy implements CredentialConnectionCleanupProvider {
	private provider: CredentialConnectionCleanupProvider | null = null;

	registerProvider(provider: CredentialConnectionCleanupProvider): void {
		this.provider = provider;
	}

	async cleanupOrphanedEntriesForUsers(userIds: string[], ctx: OperationContext): Promise<void> {
		if (!this.provider || userIds.length === 0) return;
		await this.provider.cleanupOrphanedEntriesForUsers(userIds, ctx);
	}
}
