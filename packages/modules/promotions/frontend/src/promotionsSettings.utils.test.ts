import type { PromotionProvider } from './promotionsSettings.api';
import {
	buildProviderCreatePayload,
	buildProviderUpdatePayload,
	emptyProviderForm,
	isLikelyRepositoryUrl,
	promotionRepositoryLabel,
	providerFormFrom,
} from './promotionsSettings.utils';

const sshProvider = (overrides: Partial<PromotionProvider> = {}): PromotionProvider =>
	({
		id: 'provider-ssh',
		name: 'Production key',
		type: 'git',
		authType: 'ssh-key',
		config: { schemaVersion: 1, publicKey: 'ssh-ed25519 STORED', keyType: 'rsa' },
		createdAt: '2026-09-01T00:00:00.000Z',
		updatedAt: '2026-09-01T00:00:00.000Z',
		...overrides,
	}) as PromotionProvider;

const tokenProvider = (): PromotionProvider =>
	({
		id: 'provider-token',
		name: 'Mirror',
		type: 'git',
		authType: 'token',
		config: { schemaVersion: 1 },
		createdAt: '2026-09-01T00:00:00.000Z',
		updatedAt: '2026-09-01T00:00:00.000Z',
	}) as PromotionProvider;

describe('buildProviderCreatePayload', () => {
	it('uses the selected SSH key type', () => {
		const payload = buildProviderCreatePayload({
			...emptyProviderForm(),
			name: '  Production key  ',
			keyType: 'rsa',
		});

		expect(payload).toEqual({
			name: 'Production key',
			type: 'git',
			auth: { authType: 'ssh-key', keyType: 'rsa' },
		});
	});

	it('trims the username and preserves password spaces', () => {
		const payload = buildProviderCreatePayload({
			...emptyProviderForm(),
			name: 'Mirror',
			authType: 'token',
			username: '  deploy  ',
			password: ' secret ',
		});

		expect(payload.auth).toEqual({
			authType: 'token',
			username: 'deploy',
			password: ' secret ',
		});
	});
});

describe('buildProviderUpdatePayload', () => {
	it('renames the provider without changing its credentials', () => {
		const current = sshProvider();
		const payload = buildProviderUpdatePayload(
			{ ...providerFormFrom(current), name: 'Renamed' },
			current,
		);

		expect(payload).toEqual({ name: 'Renamed' });
	});

	it('keeps the SSH key type when regenerating the key', () => {
		const current = sshProvider();
		const state = providerFormFrom(current);
		expect(state.keyType).toBe('rsa');
		const payload = buildProviderUpdatePayload({ ...state, regenerateKey: true }, current);

		expect(payload).toEqual({ auth: { authType: 'ssh-key' } });
	});

	it('keeps stored credentials when the username is missing', () => {
		const current = tokenProvider();
		const payload = buildProviderUpdatePayload(
			{ ...providerFormFrom(current), password: 'new-secret' },
			current,
		);

		expect(payload).toEqual({});
	});

	it('updates credentials when both username and password are set', () => {
		const current = tokenProvider();
		const payload = buildProviderUpdatePayload(
			{ ...providerFormFrom(current), username: 'deploy', password: 'new-secret' },
			current,
		);

		expect(payload.auth).toEqual({
			authType: 'token',
			username: 'deploy',
			password: 'new-secret',
		});
	});
});

describe('promotionRepositoryLabel', () => {
	it.each([
		['https://git.example.com/acme/billing.git', undefined, 'acme/billing'],
		['git@git.example.com:acme/billing.git', undefined, 'acme/billing'],
		['ssh://git@git.example.com:2222/acme/billing.git', undefined, 'acme/billing'],
		['https://gitlab.example.com/acme/sub/billing.git', 'acme/sub/billing', 'acme/sub/billing'],
		['https://git.example.com', undefined, 'https://git.example.com'],
	])('names %s by its repository path', (remoteUrl, repositoryPath, label) => {
		expect(promotionRepositoryLabel({ schemaVersion: 1, remoteUrl, repositoryPath })).toBe(label);
	});
});

describe('isLikelyRepositoryUrl', () => {
	it.each([
		'https://gitlab.com/acme/workflows.git',
		'https://gitlab.com/acme/workflows',
		'https://gitlab.example.com/acme/workflows.git',
		'https://gitlab.example.com/acme/workflows/-/tree/main',
		'https://gitlab.example.com/acme/workflows%2Egit',
		'https://gitlab.example.com/acme/workflows.GIT',
		'git@gitlab.com:acme/workflows.git',
		'ssh://git@gitlab.example.com/acme/workflows.git',
	])('flags %s', (value) => {
		expect(isLikelyRepositoryUrl(value)).toBe(true);
	});

	it.each([
		'',
		'https://gitlab.com',
		'https://gitlab.com/',
		'https://GITLAB.example.com:443/',
		'https://gitlab.example.com/gitlab',
		'https://gitlab.example.com/gitlab%E0',
		'not a url',
	])('accepts %s', (value) => {
		expect(isLikelyRepositoryUrl(value)).toBe(false);
	});
});
