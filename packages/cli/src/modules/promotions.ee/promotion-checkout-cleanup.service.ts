import type { PromotionEnvironmentRemote } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import { OnPubSubEvent, type PubSubCommandMap } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

import type { PromotionEnvironment } from './database/entities/promotion-environment.entity';
import { PromotionEnvironmentRepository } from './database/repositories/promotion-environment.repository';
import { resolvePromotionGitRemote } from './git-hosts/git-host-remote';
import { resolveStoredConfig } from './promotion-config-settings';
import {
	PromotionEnvironmentLockService,
	throwIfLockLost,
} from './promotion-environment-lock.service';
import { PromotionWorkingDirectoryService } from './promotion-working-directory.service';
import { buildCacheDescriptor } from './promotions-git.utils';

type EnvironmentChangedCommand = PubSubCommandMap['promotion-environment-changed'];

type EnvironmentChange = EnvironmentChangedCommand['change'];

/**
 * The one place that removes local checkouts.
 *
 * A request that cleans up runs its database change through this service. The service
 * takes the environment lock before the change, removes the descriptor and moves the
 * folders to trash inside the lock. After it releases the lock, it publishes to the
 * other mains and then deletes the trash. The environment is not busy when the other
 * mains get the message.
 *
 * The startup check and the messages from other mains take no lock: with a lock that
 * does not wait, mains that get the same message would skip each other's cleanup.
 *
 * A checkout is a disposable cache, and no operation uses one that does not match
 * the stored configuration. A failed removal only leaves disk in use, so it logs
 * a warning and does not fail the request. Disconnect is the exception.
 */
@Service()
export class PromotionCheckoutCleanupService {
	constructor(
		private readonly workingDirectory: PromotionWorkingDirectoryService,
		private readonly environmentRepository: PromotionEnvironmentRepository,
		private readonly environmentLock: PromotionEnvironmentLockService,
		private readonly logger: Logger,
		private readonly publisher: Publisher,
		private readonly instanceSettings: InstanceSettings,
	) {
		this.logger = this.logger.scoped('promotions');
	}

	/**
	 * Runs `deleteRows` inside the environment lock, then removes the whole folder. Also
	 * removes the host keys, because a deleted environment cannot connect again.
	 */
	async deleteEnvironment<T>(
		environmentId: string,
		deleteRows: (signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		return await this.changeThenRemove(
			[environmentId],
			'deleted',
			async ([signal]) => await deleteRows(signal),
		);
	}

	/**
	 * Runs `resolveAgain` inside the environment lock, then resets the checkout. Nothing
	 * changes in the database, so a lost lock stops the request before the removal.
	 *
	 * Unlike the other cleanups, a failed removal fails the request. A checkout left
	 * behind still matches the stored settings, so later operations would use it.
	 */
	async disconnect<T>(environmentId: string, resolveAgain: () => Promise<T>): Promise<T> {
		let removalStarted = false;
		// The removal fills it in place, so a removal that fails halfway loses no trash path.
		const trashed: string[] = [];
		try {
			return await this.holdLocks([environmentId], async ([signal]) => {
				const resolved = await resolveAgain();
				throwIfLockLost(signal);
				removalStarted = true;
				await this.workingDirectory.resetCheckout(environmentId, trashed);
				return resolved;
			});
		} finally {
			if (removalStarted) await this.finish(trashed, [environmentId], 'checkout-disconnected');
		}
	}

	/** Runs `update` inside the environment lock, then resets the checkout. */
	async changeCheckoutSettings<T>(environmentId: string, update: () => Promise<T>): Promise<T> {
		return await this.changeThenRemove([environmentId], 'updated', update);
	}

	/**
	 * A new host URL changes the remote URL of every environment that stores a repository
	 * path. Takes one lock for each of them, then runs `update` and resets their checkouts.
	 */
	async changeHostUrl<T>(providerId: string, update: () => Promise<T>): Promise<T> {
		const environmentIds = await this.environmentRepository.findIdsWithRepositoryPathByProvider(
			providerId,
			{},
		);
		return await this.changeThenRemove(environmentIds, 'updated', update);
	}

	/**
	 * Catches the folders that a failed removal, a crash, or a lost message leaves
	 * behind: the trash, and the folders of deleted environments. Lists the folders
	 * before it reads the database, so a folder that a new environment creates during
	 * the check is never removed. Every main runs it, so it does not publish.
	 */
	async removeOrphanedCheckouts(): Promise<void> {
		try {
			await this.workingDirectory.emptyTrash();
		} catch (error) {
			this.warn('Failed to delete the promotion checkouts in the trash', {}, error);
		}
		try {
			const folderIds = await this.workingDirectory.listEnvironmentIds();
			const existingIds = await this.environmentRepository.findExistingIds(folderIds, {});
			const orphanedIds = folderIds.filter((id) => !existingIds.has(id));
			if (orphanedIds.length === 0) return;
			this.logger.debug('Removing promotion checkouts of deleted environments', {
				environmentIds: orphanedIds,
			});
			for (const environmentId of orphanedIds) {
				await this.purge(environmentId);
			}
		} catch (error) {
			this.warn('Failed to check for promotion checkouts of deleted environments', {}, error);
		}
	}

	/** The message can arrive late or twice. It never publishes, so messages cannot loop. */
	@OnPubSubEvent('promotion-environment-changed', { instanceType: 'main' })
	async handleEnvironmentChangeFromOtherMain({
		environmentIds,
		change,
	}: EnvironmentChangedCommand): Promise<void> {
		try {
			if (change === 'deleted') {
				await this.purgeIfDeleted(environmentIds);
			} else if (change === 'checkout-disconnected') {
				// The database stores no connected state, so there is nothing to check.
				await this.reset(environmentIds);
			} else {
				await Promise.all(environmentIds.map(async (id) => await this.resetIfStale(id)));
			}
		} catch (error) {
			this.warn(
				'Failed to clean up the promotion checkouts for another main',
				{ environmentIds, change },
				error,
			);
		}
	}

	private async purgeIfDeleted(environmentIds: string[]) {
		const existingIds = await this.environmentRepository.findExistingIds(environmentIds, {});
		for (const environmentId of environmentIds) {
			if (existingIds.has(environmentId)) {
				this.logger.warn('Kept the promotion checkout of an environment that still exists', {
					environmentId,
				});
				continue;
			}
			await this.purge(environmentId);
		}
	}

	private async resetIfStale(environmentId: string) {
		try {
			const environment = await this.environmentRepository.findByIdWithProvider(environmentId, {});
			if (!environment) {
				await this.purge(environmentId);
				return;
			}
			if (!(await this.matchesCurrentSettings(environment))) await this.reset([environmentId]);
		} catch (error) {
			this.warn('Failed to check the local promotion checkout', { environmentId }, error);
		}
	}

	/**
	 * Same check as `checkoutStateFor`, so the reported state and the cleanup agree.
	 * Settings or a remote that this version cannot read do not match, because no
	 * operation can use that checkout.
	 */
	private async matchesCurrentSettings(environment: PromotionEnvironment): Promise<boolean> {
		const config = resolveStoredConfig(environment);
		if (!config) return false;
		let remote: PromotionEnvironmentRemote;
		try {
			remote = resolvePromotionGitRemote(environment.provider, environment.remote);
		} catch {
			return false;
		}
		return await this.workingDirectory.matchesDescriptor(
			buildCacheDescriptor({
				environmentId: environment.id,
				providerId: environment.providerId,
				remote,
				config,
			}),
		);
	}

	/**
	 * A lost lock before the change stops the request, so nothing changes. After the
	 * change, the request finishes. It keeps the folder of an environment whose lock it
	 * lost, because another operation can now hold that lock on the new settings.
	 */
	private async changeThenRemove<T>(
		environmentIds: string[],
		environmentChange: EnvironmentChange,
		change: (signals: AbortSignal[]) => Promise<T>,
	): Promise<T> {
		const removal = environmentChange === 'deleted' ? 'purge' : 'reset';
		const { result, trashed } = await this.holdLocks(environmentIds, async (signals) => {
			signals.forEach(throwIfLockLost);
			const changed = await change(signals);
			const keptIds: string[] = [];
			// Check each lock just before its removal, because a lease can expire during the change.
			const trashed = await this.removeLocally(environmentIds, removal, (index) => {
				if (!signals[index].aborted) return true;
				keptIds.push(environmentIds[index]);
				return false;
			});
			if (keptIds.length > 0) {
				this.logger.warn(
					'Kept the local promotion checkout because n8n lost its lock on the environment',
					{ environmentIds: keptIds },
				);
			}
			return { result: changed, trashed };
		});
		await this.finish(trashed, environmentIds, environmentChange);
		return result;
	}

	/**
	 * Takes the locks one after the other. A busy lock fails at once with 423 and releases
	 * the locks already held, so the order cannot deadlock.
	 */
	private async holdLocks<T>(
		environmentIds: string[],
		fn: (signals: AbortSignal[]) => Promise<T>,
		signals: AbortSignal[] = [],
	): Promise<T> {
		if (signals.length === environmentIds.length) return await fn(signals);
		return await this.environmentLock.run(
			environmentIds[signals.length],
			async (signal) => await this.holdLocks(environmentIds, fn, [...signals, signal]),
		);
	}

	/**
	 * Runs after the locks are released. Publishes before the trash deletion, so that a
	 * Connect on another main is less likely to start before the message arrives.
	 */
	private async finish(trashed: string[], environmentIds: string[], change: EnvironmentChange) {
		this.publishToOtherMains(environmentIds, change);
		await this.deleteTrash(trashed);
	}

	/** For the paths without a lock. */
	private async purge(environmentId: string) {
		await this.deleteTrash(await this.removeLocally([environmentId], 'purge'));
	}

	/** For the paths without a lock. */
	private async reset(environmentIds: string[]) {
		await this.deleteTrash(await this.removeLocally(environmentIds, 'reset'));
	}

	/**
	 * Removes the descriptors and moves the folders to trash. Returns the trash folders.
	 * `canRemove` runs just before each removal and skips an environment when it returns false.
	 * The removals run one after the other, so each check sees the state just before its removal.
	 */
	private async removeLocally(
		environmentIds: string[],
		removal: 'purge' | 'reset',
		canRemove: (index: number) => boolean = () => true,
	): Promise<string[]> {
		const trashed: string[] = [];
		for (const [index, environmentId] of environmentIds.entries()) {
			if (!canRemove(index)) continue;
			try {
				if (removal === 'purge') {
					trashed.push(...(await this.workingDirectory.purge(environmentId)));
				} else {
					// Fills `trashed` in place, so a reset that fails halfway loses no trash path.
					await this.workingDirectory.resetCheckout(environmentId, trashed);
				}
			} catch (error) {
				this.warn(
					removal === 'purge'
						? 'Failed to remove the local promotion checkout'
						: 'Failed to reset the local promotion checkout',
					{ environmentId },
					error,
				);
			}
		}
		return trashed;
	}

	private async deleteTrash(trashed: string[]) {
		if (trashed.length === 0) return;
		try {
			await this.workingDirectory.deleteTrash(trashed);
		} catch (error) {
			this.warn('Failed to delete the promotion checkouts in the trash', { trashed }, error);
		}
	}

	/**
	 * A lost message only leaves disk in use, and the startup check removes the
	 * folders of deleted environments, so the request does not wait for the publish.
	 */
	private publishToOtherMains(environmentIds: string[], change: EnvironmentChange) {
		if (!this.instanceSettings.isMultiMain || environmentIds.length === 0) return;
		void this.publisher
			.publishCommand({
				command: 'promotion-environment-changed',
				payload: { environmentIds, change },
			})
			.catch((error: unknown) => {
				this.warn(
					'Failed to ask the other mains to remove their promotion checkouts',
					{ environmentIds, change },
					error,
				);
			});
	}

	private warn(message: string, context: Record<string, unknown>, error: unknown) {
		this.logger.warn(message, {
			...context,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}
