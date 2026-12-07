import type { PromotionProvider } from './promotionsSettings.api';
import {
	buildProviderCreatePayload,
	buildProviderUpdatePayload,
	emptyProviderForm,
	promotionHostLabel,
	promotionProviderName,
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
		const payload = buildProviderCreatePayload(
			{ ...emptyProviderForm(), keyType: 'rsa' },
			'Generic Git · SSH key',
		);

		expect(payload).toEqual({
			name: 'Generic Git · SSH key',
			type: 'git',
			auth: { authType: 'ssh-key', keyType: 'rsa' },
		});
	});

	it('trims the username and preserves password spaces', () => {
		const payload = buildProviderCreatePayload(
			{
				...emptyProviderForm(),
				authType: 'token',
				username: '  deploy  ',
				password: ' secret ',
			},
			'Generic Git · Username and password',
		);

		expect(payload.auth).toEqual({
			authType: 'token',
			username: 'deploy',
			password: ' secret ',
		});
	});
});

describe('buildProviderUpdatePayload', () => {
	it('stores the generated name when the host changes', () => {
		const current = sshProvider({
			name: 'GitLab · gitlab.example.com',
			type: 'gitlab',
			authType: 'token',
			config: { schemaVersion: 1, baseUrl: 'https://gitlab.example.com' },
		});
		const payload = buildProviderUpdatePayload(
			{ ...providerFormFrom(current), baseUrl: 'https://git.acme.test' },
			current,
			'GitLab · git.acme.test',
		);

		expect(payload).toEqual({
			name: 'GitLab · git.acme.test',
			config: { schemaVersion: 1, baseUrl: 'https://git.acme.test' },
		});
	});

	it('keeps the stored name when the host does not change', () => {
		const current = sshProvider();
		const payload = buildProviderUpdatePayload(
			providerFormFrom(current),
			current,
			'Generic Git · SSH key',
		);

		expect(payload).toEqual({});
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

describe('promotionHostLabel', () => {
	it.each([
		['https://gitlab.com', 'gitlab.com'],
		['https://gitlab.example.com:8443/gitlab/', 'gitlab.example.com:8443/gitlab'],
		['not a url', 'not a url'],
	])('labels %s as %s', (baseUrl, label) => {
		expect(promotionHostLabel(baseUrl)).toBe(label);
	});
});

describe('promotionProviderName', () => {
	it('fits the name into the API limit', () => {
		expect(promotionProviderName('GitLab', 'a'.repeat(200))).toHaveLength(128);
	});
});
