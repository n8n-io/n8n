import { LicenseState, Logger } from '@n8n/backend-common';
import { InstanceSettingsLoaderConfig } from '@n8n/config';
import { SettingsRepository, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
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

	async setEnabled(enabled: boolean): Promise<void> {
		await this.settingsRepository.upsertByKey(COLLECTIONS_ENABLED_KEY, String(enabled), true, {});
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
