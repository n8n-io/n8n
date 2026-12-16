import { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService, Publisher } from '@n8n/backend-services';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { SettingsRepository, TransactionRunner } from '@n8n/db';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { KnowledgeConfig } from '../knowledge.config';
import { KnowledgeCollectionRepository } from '../repositories/knowledge-collection.repository';

const COLLECTIONS_ENABLED_KEY = 'knowledge.collections.enabled';

/**
 * The admin switch for collections. Off by default on the Enterprise plan, on for other plans.
 * The value is read from the database on each call, because workers do not get the reloads
 * of the main processes.
 */
@Service()
export class KnowledgeCollectionsSettingsService {
	private readonly logger: Logger;

	constructor(
		private readonly loaderConfig: InstanceSettingsLoaderConfig,
		private readonly knowledgeConfig: KnowledgeConfig,
		private readonly licenseState: LicenseState,
		private readonly settingsRepository: SettingsRepository,
		private readonly collectionRepository: KnowledgeCollectionRepository,
		private readonly txRunner: TransactionRunner,
		private readonly moduleRegistry: ModuleRegistry,
		private readonly publisher: Publisher,
		private readonly eventService: EventService,
		logger: Logger,
	) {
		this.logger = logger.scoped('knowledge');
	}

	get isManagedByEnv(): boolean {
		return this.loaderConfig.knowledgeCollectionsManagedByEnv;
	}

	async isEnabled(): Promise<boolean> {
		if (this.isManagedByEnv) {
			return this.knowledgeConfig.collectionsEnabled;
		}
		const saved = await this.settingsRepository.findByKeyInContext(COLLECTIONS_ENABLED_KEY, {});
		return saved ? saved.value === 'true' : !this.licenseState.isEnterprisePlan();
	}

	async init(): Promise<void> {
		try {
			await this.keepEnabledIfInUse();
		} catch (error) {
			this.logger.warn('Failed to keep collections on at startup', {
				error: ensureError(error).message,
			});
		}
	}

	/** Saves the switch and refreshes the editor settings on every main process. Returns the saved value. */
	async setEnabled(enabled: boolean): Promise<boolean> {
		if (this.isManagedByEnv) {
			throw new ForbiddenError('Collections are managed by environment variables');
		}
		await this.settingsRepository.upsertByKey(COLLECTIONS_ENABLED_KEY, String(enabled), true, {});
		await this.moduleRegistry.refreshModuleSettings('knowledge');
		const agentIds = await this.collectionRepository.findAgentIdsWithCollections({});
		if (agentIds.length > 0) {
			this.eventService.emit('knowledge-collections-switch-changed', { enabled, agentIds });
		}
		try {
			await this.publisher.publishCommand({ command: 'reload-knowledge-collections-settings' });
		} catch (error) {
			this.logger.warn('Failed to notify other main processes of the collections setting', {
				error: ensureError(error).message,
			});
		}
		return enabled;
	}

	@OnPubSubEvent('reload-knowledge-collections-settings', { instanceType: 'main' })
	async reloadSettings(): Promise<void> {
		await this.moduleRegistry.refreshModuleSettings('knowledge');
	}

	/** An Enterprise instance that already has collections keeps them on, so its agents do not break. */
	private async keepEnabledIfInUse(): Promise<void> {
		if (this.isManagedByEnv || !this.licenseState.isEnterprisePlan()) {
			return;
		}
		if (await this.settingsRepository.findByKeyInContext(COLLECTIONS_ENABLED_KEY, {})) {
			return;
		}
		if (!(await this.collectionRepository.hasAny())) {
			return;
		}
		await this.saveOnIfUnset();
	}

	/**
	 * Saves the switch as on when no value is saved. Called when collections are first used, so a
	 * later change of plan does not change the default and turn collections off.
	 */
	async saveOnIfUnset(): Promise<void> {
		if (this.isManagedByEnv) {
			return;
		}
		await this.txRunner.run(
			{},
			async (ctx) =>
				await this.settingsRepository.getOrCreateWithReadLock(
					COLLECTIONS_ENABLED_KEY,
					'true',
					true,
					ctx,
				),
		);
	}
}
