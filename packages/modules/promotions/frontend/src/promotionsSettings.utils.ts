import type {
	CreatePromotionProviderDto,
	PromotionDirection,
	PromotionProviderAuthType,
	PromotionProviderType,
	PromotionSshKeyType,
	UpdatePromotionProviderDto,
} from '@n8n/api-types';
import { promotionProviderTypeCapabilities } from '@n8n/api-types';
import type { IconName } from '@n8n/design-system';

import type { PromotionEnvironmentSummary, PromotionProvider } from './promotionsSettings.api';

export type ProviderFormState = {
	name: string;
	type: PromotionProviderType;
	baseUrl: string;
	/** Cannot change after creation. */
	authType: PromotionProviderAuthType;
	keyType: PromotionSshKeyType;
	username: string;
	password: string;
	regenerateKey: boolean;
};

export const promotionProviderIcon = {
	git: 'git-branch',
	gitlab: 'gitlab',
} satisfies Record<PromotionProviderType, IconName>;

export const promotionDirectionIcon = {
	apply: 'arrow-down',
	promote: 'arrow-up',
} satisfies Record<PromotionDirection, IconName>;

export const promotionEnvironmentBranch = (environment: PromotionEnvironmentSummary): string =>
	environment.direction === 'apply'
		? environment.settings.branchName
		: environment.settings.baseBranchName;

/** The part of a remote that tells repositories apart. SCP-style remotes are not URLs. */
export const promotionRepositoryLabel = (remote: PromotionEnvironmentSummary['remote']): string => {
	if (remote.repositoryPath) return remote.repositoryPath;
	let path: string;
	try {
		path = new URL(remote.remoteUrl).pathname;
	} catch {
		path = remote.remoteUrl.slice(remote.remoteUrl.indexOf(':') + 1);
	}
	return path.replace(/^\/+/, '').replace(/\.git$/, '') || remote.remoteUrl;
};

// `URL.pathname` keeps percent-escapes, so `%2Egit` would hide a `.git` suffix.
const decodedPath = (pathname: string): string => {
	try {
		return decodeURIComponent(pathname);
	} catch {
		return pathname;
	}
};

/**
 * Flags values that are clearly a repository address, not a GitLab server address.
 * Self-managed GitLab can live under a path, so a path alone is not enough.
 */
export const isLikelyRepositoryUrl = (value: string): boolean => {
	const trimmed = value.trim();
	if (/^(git@|ssh:\/\/)/i.test(trimmed)) return true;
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return false;
	}
	const path = decodedPath(url.pathname).replace(/\/+$/, '').toLowerCase();
	if (path.endsWith('.git') || path.includes('/-/')) return true;
	// GitLab.com never runs under a path, so any path there is a repository or group.
	return url.hostname.toLowerCase() === 'gitlab.com' && path !== '';
};

export const promotionEnvironmentDirectionFields = (
	direction: PromotionDirection,
	branch: string,
	createBranchOnPromotion: boolean,
) =>
	direction === 'apply'
		? { direction, settings: { schemaVersion: 1 as const, branchName: branch } }
		: {
				direction,
				settings: { schemaVersion: 1 as const, baseBranchName: branch, createBranchOnPromotion },
			};

export type PromotionProviderChange = {
	id: string;
	name: string;
	hostChanged: boolean;
	credentialsChanged: boolean;
};

export const isSamePromotionHostUrl = (current: string, next: string): boolean => {
	try {
		return new URL(current).href.replace(/\/$/, '') === new URL(next).href.replace(/\/$/, '');
	} catch {
		return false;
	}
};

export const emptyProviderForm = (type: PromotionProviderType = 'git'): ProviderFormState => ({
	name: '',
	type,
	baseUrl: '',
	authType: promotionProviderTypeCapabilities[type].authTypes[0],
	keyType: 'ed25519',
	username: '',
	password: '',
	regenerateKey: false,
});

export const providerFormFrom = (provider: PromotionProvider): ProviderFormState => ({
	...emptyProviderForm(),
	name: provider.name,
	type: provider.type,
	baseUrl: 'baseUrl' in provider.config ? provider.config.baseUrl : '',
	authType: provider.authType,
	keyType: 'keyType' in provider.config ? provider.config.keyType : 'ed25519',
});

export const buildProviderCreatePayload = (
	form: ProviderFormState,
): CreatePromotionProviderDto => ({
	name: form.name.trim(),
	type: form.type,
	...(promotionProviderTypeCapabilities[form.type].hasHostApi && {
		config: { schemaVersion: 1, baseUrl: form.baseUrl.trim() },
	}),
	auth:
		form.authType === 'ssh-key'
			? { authType: 'ssh-key', keyType: form.keyType }
			: {
					authType: 'token',
					...(form.type === 'git' && { username: form.username.trim() }),
					password: form.password,
				},
});

/** If credentials are absent, the API keeps them. SSH rotation keeps the key type. */
export const buildProviderUpdatePayload = (
	form: ProviderFormState,
	current: PromotionProvider,
): UpdatePromotionProviderDto => {
	const payload: UpdatePromotionProviderDto = {};

	const name = form.name.trim();
	if (name !== current.name) payload.name = name;
	if (
		'baseUrl' in current.config &&
		!isSamePromotionHostUrl(current.config.baseUrl, form.baseUrl)
	) {
		payload.config = { schemaVersion: 1, baseUrl: form.baseUrl.trim() };
	}
	const username = form.username.trim();

	if (form.authType === 'ssh-key' && form.regenerateKey) {
		payload.auth = { authType: 'ssh-key' };
	} else if (form.authType === 'token' && form.password && (current.type !== 'git' || username)) {
		payload.auth = {
			authType: 'token',
			...(current.type === 'git' && { username }),
			password: form.password,
		};
	}

	return payload;
};
