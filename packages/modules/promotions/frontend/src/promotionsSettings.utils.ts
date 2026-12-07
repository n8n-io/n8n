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
	/** The saved provider, so the page can show its new host. */
	provider: PromotionProvider;
	hostChanged: boolean;
	credentialsChanged: boolean;
};

export const promotionAuthTypeLabelKey = {
	'ssh-key': 'settings.promotions.providers.authType.sshKey',
	token: 'settings.promotions.providers.authType.token',
} as const satisfies Record<PromotionProviderAuthType, string>;

/** The host and path of a base URL, the part that tells two GitLab servers apart. */
export const promotionHostLabel = (baseUrl: string): string => {
	try {
		const url = new URL(baseUrl.trim());
		return `${url.host}${url.pathname.replace(/\/+$/, '')}`;
	} catch {
		return baseUrl.trim();
	}
};

/** The API still requires a provider name, so the UI stores a label that it generates. */
const PROMOTION_PROVIDER_NAME_MAX_LENGTH = 128;
export const promotionProviderName = (typeLabel: string, detail: string): string =>
	`${typeLabel} · ${detail}`.slice(0, PROMOTION_PROVIDER_NAME_MAX_LENGTH);

export const isSamePromotionHostUrl = (current: string, next: string): boolean => {
	try {
		return new URL(current).href.replace(/\/$/, '') === new URL(next).href.replace(/\/$/, '');
	} catch {
		return false;
	}
};

export const emptyProviderForm = (type: PromotionProviderType = 'git'): ProviderFormState => ({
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
	type: provider.type,
	baseUrl: 'baseUrl' in provider.config ? provider.config.baseUrl : '',
	authType: provider.authType,
	keyType: 'keyType' in provider.config ? provider.config.keyType : 'ed25519',
});

export const buildProviderCreatePayload = (
	form: ProviderFormState,
	name: string,
): CreatePromotionProviderDto => ({
	name,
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

/**
 * If credentials are absent, the API keeps them. SSH rotation keeps the key type.
 * The generated name follows a host change, so the stored label names the new host.
 */
export const buildProviderUpdatePayload = (
	form: ProviderFormState,
	current: PromotionProvider,
	name?: string,
): UpdatePromotionProviderDto => {
	const payload: UpdatePromotionProviderDto = {};

	if (
		'baseUrl' in current.config &&
		!isSamePromotionHostUrl(current.config.baseUrl, form.baseUrl)
	) {
		payload.config = { schemaVersion: 1, baseUrl: form.baseUrl.trim() };
		if (name && name !== current.name) payload.name = name;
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
