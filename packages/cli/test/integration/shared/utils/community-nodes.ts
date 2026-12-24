import { randomName } from '@n8n/backend-test-utils';

import { NODE_PACKAGE_PREFIX } from '@/constants';
import { InstalledNodes } from '@/modules/community-packages/installed-nodes.entity';
import { InstalledPackages } from '@/modules/community-packages/installed-packages.entity';

import { COMMUNITY_NODE_VERSION, COMMUNITY_PACKAGE_VERSION } from '../constants';

export const mockPackageName = () => NODE_PACKAGE_PREFIX + randomName();

export const mockPackage = (overrides: Partial<InstalledPackages> = {}): InstalledPackages => {
	const now = new Date();

	return Object.assign(new InstalledPackages(), {
		packageName: mockPackageName(),
		installedVersion: COMMUNITY_PACKAGE_VERSION.CURRENT,
		installedNodes: [],
		createdAt: now,
		updatedAt: now,
		...overrides,
	});
};

export const mockNode = (packageName: string): InstalledNodes => {
	const nodeName = randomName();

	return Object.assign(new InstalledNodes(), {
		name: nodeName,
		type: `${packageName}.${nodeName}`,
		latestVersion: COMMUNITY_NODE_VERSION.CURRENT,
		package: Object.assign(new InstalledPackages(), { packageName }),
	});
};

export function mockPackagePair(): InstalledPackages[] {
	const packageNameA = mockPackageName();
	const packageNameB = mockPackageName();

	return [
		mockPackage({ packageName: packageNameA, installedNodes: [mockNode(packageNameA)] }),
		mockPackage({
			packageName: packageNameB,
			installedNodes: [mockNode(packageNameB), mockNode(packageNameB)],
		}),
	];
}
