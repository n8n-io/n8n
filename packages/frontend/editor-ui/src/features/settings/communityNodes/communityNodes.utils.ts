import type {
	CommunityNodeType,
	NodeTypeAvailabilityScope,
	PackagePolicyRestrictions,
	RestrictedPackageType,
} from '@n8n/api-types';
import { i18n, type BaseTextKey } from '@n8n/i18n';
import semver from 'semver';

export async function findVettedCommunityNodeAttributes(
	nodeTypes: string[],
	getCommunityNodeAttributes: (nodeType: string) => Promise<CommunityNodeType | null>,
) {
	for (const nodeType of nodeTypes) {
		const attributes = await getCommunityNodeAttributes(nodeType);
		if (attributes) return attributes;
	}

	return null;
}

interface CommunityPackageUpdateAvailability {
	installedVersion: string;
	updateAvailable?: string;
	latestVerifiedVersion?: string;
	isCommunityNodesFeatureEnabled: boolean;
	isUnverifiedPackagesEnabled: boolean;
	isManagedByEnv: boolean;
}

export function isCommunityPackageUpdateAvailable({
	installedVersion,
	updateAvailable,
	latestVerifiedVersion,
	isCommunityNodesFeatureEnabled,
	isUnverifiedPackagesEnabled,
	isManagedByEnv,
}: CommunityPackageUpdateAvailability) {
	if (isManagedByEnv) return false;
	if (isUnverifiedPackagesEnabled && updateAvailable) return true;

	return Boolean(
		isCommunityNodesFeatureEnabled &&
			latestVerifiedVersion &&
			semver.gt(latestVerifiedVersion, installedVersion),
	);
}

interface IncompatibleNodesApiVersionErrorResponse {
	httpStatusCode: number;
	meta: {
		/** `null` if the declared value is malformed. */
		requiredNodesApiVersion: string | null;
		supportedNodesApiVersion: string;
	};
}

/** True when the error rejects a package because of its node API version. */
export const isNodesApiVersionError = (
	error: unknown,
): error is IncompatibleNodesApiVersionErrorResponse => {
	const e = error as IncompatibleNodesApiVersionErrorResponse | undefined;
	return e?.httpStatusCode === 400 && 'requiredNodesApiVersion' in (e.meta ?? {});
};

type PolicyNoteKeys = { instance: BaseTextKey; optIn: BaseTextKey; projects: BaseTextKey };

const NODE_POLICY_NOTE_KEYS: PolicyNoteKeys = {
	instance: 'settings.communityNodes.messages.install.policyNote.instance',
	optIn: 'settings.communityNodes.messages.install.policyNote.optIn',
	projects: 'settings.communityNodes.messages.install.policyNote.projects',
};

const CREDENTIAL_POLICY_NOTE_KEYS: PolicyNoteKeys = {
	instance: 'settings.communityNodes.messages.install.policyNote.credentials.instance',
	optIn: 'settings.communityNodes.messages.install.policyNote.credentials.optIn',
	projects: 'settings.communityNodes.messages.install.policyNote.credentials.projects',
};

function describeBlockedTypes(
	blocked: RestrictedPackageType[],
	keys: PolicyNoteKeys,
	instanceInterpolate: Record<string, string> = {},
): string[] {
	const onInstance = blocked.filter((type) => type.blockedOn === 'instance');
	const inProjects = blocked.filter((type) => type.blockedOn === 'projects');

	const sentences: string[] = [];
	if (onInstance.length > 0) {
		sentences.push(
			i18n.baseText(keys.instance, {
				adjustToNumber: onInstance.length,
				interpolate: { count: String(onInstance.length), ...instanceInterpolate },
			}),
		);
		if (onInstance.some((type) => type.optInAvailable)) {
			sentences.push(i18n.baseText(keys.optIn));
		}
	}
	if (inProjects.length > 0) {
		sentences.push(
			i18n.baseText(keys.projects, {
				adjustToNumber: inProjects.length,
				interpolate: { count: String(inProjects.length) },
			}),
		);
	}
	return sentences;
}

/** The install toast message, or `undefined` when no policy blocks a type from the package. */
export function describeInstallPolicyNote(
	restrictions: PackagePolicyRestrictions | undefined,
	totalNodes: number,
): string | undefined {
	const sentences = [
		...describeBlockedTypes(restrictions?.nodeTypes ?? [], NODE_POLICY_NOTE_KEYS, {
			total: String(totalNodes),
		}),
		...describeBlockedTypes(restrictions?.credentialTypes ?? [], CREDENTIAL_POLICY_NOTE_KEYS),
	];

	return sentences.length > 0 ? sentences.join(' ') : undefined;
}

/** The install toast message for the node the user installed the package to use. */
export function describeSelectedNodeRestriction(
	displayName: string,
	scope: NodeTypeAvailabilityScope | undefined,
): string {
	return i18n.baseText(
		scope === 'project'
			? 'settings.communityNodes.messages.install.policyNote.selected.project'
			: 'settings.communityNodes.messages.install.policyNote.selected.instance',
		{ interpolate: { nodeType: displayName } },
	);
}
