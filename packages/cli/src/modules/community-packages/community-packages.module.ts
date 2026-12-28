import { Logger } from '@n8n/backend-common';
import type { EntityClass, ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import glob from 'fast-glob';
import { InstanceSettings } from 'n8n-core';
import path from 'node:path';

@BackendModule({ name: 'community-packages' })
export class CommunityPackagesModule implements ModuleInterface {
	async init() {
		await import('./community-packages.controller');
		await import('./community-node-types.controller');
	}

	async entities() {
		const { InstalledNodes } = await import('./installed-nodes.entity');
		const { InstalledPackages } = await import('./installed-packages.entity');

		return [InstalledNodes, InstalledPackages] as EntityClass[];
	}

	async settings() {
		const { CommunityPackagesConfig } = await import('./community-packages.config');

		return {
			communityNodesEnabled: Container.get(CommunityPackagesConfig).enabled,
			unverifiedCommunityNodesEnabled: Container.get(CommunityPackagesConfig).unverifiedEnabled,
		};
	}

	async loadDir() {
		const { CommunityPackagesConfig } = await import('./community-packages.config');
		const { enabled, preventLoading } = Container.get(CommunityPackagesConfig);

		const dir = path.join(Container.get(InstanceSettings).nodesDownloadDir, 'node_modules');

		if (enabled && !preventLoading) return dir;

		const packageNames = await this.findInstalledPackageNames(dir);

		if (packageNames.length > 0) {
			const setting = enabled
				? 'N8N_COMMUNITY_PACKAGES_PREVENT_LOADING'
				: 'N8N_COMMUNITY_PACKAGES_ENABLED';
			Container.get(Logger).warn(
				`Community packages are not loaded because of ${setting}. Workflows that use nodes from these installed packages will fail: ${packageNames.join(', ')}`,
			);
		}

		return null;
	}

	/** Uses the same patterns as `LoadNodesAndCredentials.loadNodesFromNodeModules`. */
	private async findInstalledPackageNames(dir: string) {
		const globOptions = { cwd: dir, onlyDirectories: true, deep: 1 };

		try {
			return [
				...(await glob('n8n-nodes-*', globOptions)),
				...(await glob('@*/n8n-nodes-*', { ...globOptions, deep: 2 })),
			];
		} catch {
			return [];
		}
	}
}
