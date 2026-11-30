import {
	isHostAllowedForCredential,
	type ExecutionSecurityContext,
	type ICredentialProvider,
} from 'n8n-workflow';

import { ExternalBrokerCredentialProvider } from '../providers/external-broker.provider';
import {
	CredentialResolutionError,
	UnifiedCredentialResolverService,
} from '../unified-credential-resolver.service';

const baseSecurityCtx: ExecutionSecurityContext = Object.freeze({
	actor: Object.freeze({ kind: 'agent', id: 'agent-1' }),
	onBehalfOf: Object.freeze({ kind: 'user', id: 'human-42' }),
	authMethod: 'oauth2',
	projectId: 'proj-1',
	redactionFloor: Object.freeze({
		version: 2,
		production: true,
		manual: false,
		source: 'instance',
	}),
	trustSource: 'cp-sts',
});

describe('UnifiedCredentialResolverService', () => {
	it('fails closed when ExecutionSecurityContext is missing or malformed', async () => {
		const resolver = new UnifiedCredentialResolverService();

		await expect(
			resolver.resolve({} as ExecutionSecurityContext, {
				credentialType: 'httpHeaderAuth',
				nodeType: 'n8n-nodes-base.httpRequest',
				sourceKind: 'stored',
			}),
		).rejects.toThrow(CredentialResolutionError);
	});

	it('rejects caller-obo resolution when onBehalfOf is absent', async () => {
		const resolver = new UnifiedCredentialResolverService();
		const noOboCtx: ExecutionSecurityContext = Object.freeze({
			...baseSecurityCtx,
			onBehalfOf: undefined,
		});

		await expect(
			resolver.resolve(noOboCtx, {
				credentialType: 'googleOAuth2Api',
				nodeType: 'n8n-nodes-base.gmailTool',
				sourceKind: 'caller-obo',
			}),
		).rejects.toThrow('caller-obo credential resolution requires onBehalfOf');
	});

	it('enforces allowedDomains on runtime-rule credentials and releases on violation', async () => {
		const resolver = new UnifiedCredentialResolverService();
		const releaseSpy = vi.fn();
		const runtimeProvider: ICredentialProvider = {
			sourceKind: 'runtime-rule',
			supports: (req) => req.sourceKind === 'runtime-rule',
			resolve: async () => ({
				data: { token: 'ephemeral-secret' },
				sourceKind: 'runtime-rule',
				allowedDomains: ['*.sap.corp', 'api.company.internal'],
				release: releaseSpy,
			}),
		};
		resolver.registerProvider(runtimeProvider);

		await expect(
			resolver.resolve(baseSecurityCtx, {
				credentialType: 'oAuth2Api',
				nodeType: 'n8n-nodes-base.httpRequest',
				sourceKind: 'runtime-rule',
				targetHost: 'evil.example.com',
			}),
		).rejects.toThrow('outside allowedDomains');
		expect(releaseSpy).toHaveBeenCalledTimes(1);

		const allowedLease = await resolver.resolve(baseSecurityCtx, {
			credentialType: 'oAuth2Api',
			nodeType: 'n8n-nodes-base.httpRequest',
			sourceKind: 'runtime-rule',
			targetHost: 's4.sap.corp',
		});
		expect(allowedLease.data).toEqual({ token: 'ephemeral-secret' });
	});

	it('scrubs external-broker lease data in finally even when step execution throws', async () => {
		const resolver = new UnifiedCredentialResolverService();
		const brokerProvider = new ExternalBrokerCredentialProvider();
		brokerProvider.registerAdapter({
			brokerId: 'sap-gateway',
			issueMaterial: async (ctx) => ({
				data: {
					authorization: `Bearer ${ctx.onBehalfOf?.id}:sap-placeholder`,
				},
				allowedDomains: ['*.sap.corp'],
				expiresAt: Date.now() + 60_000,
			}),
		});
		resolver.registerProvider(brokerProvider);

		let capturedData: Readonly<Record<string, unknown>> | undefined;

		await expect(
			resolver.withCredentialLease(
				baseSecurityCtx,
				{
					credentialType: 'sapProxyAuth',
					nodeType: 'n8n-nodes-base.httpRequest',
					sourceKind: 'external-broker',
					brokerId: 'sap-gateway',
					targetHost: 's4.sap.corp',
				},
				async (lease) => {
					capturedData = lease.data;
					expect(lease.data.authorization).toBe('Bearer human-42:sap-placeholder');
					throw new Error('downstream 502');
				},
			),
		).rejects.toThrow('downstream 502');

		expect(capturedData).toEqual({});
	});

	it('rejects runtime-rule resolution when targetHost is omitted or empty', async () => {
		const resolver = new UnifiedCredentialResolverService();
		const releaseSpy = vi.fn();
		resolver.registerProvider({
			sourceKind: 'runtime-rule',
			supports: () => true,
			resolve: async () => ({
				sourceKind: 'runtime-rule',
				data: { apiKey: 'secret' },
				allowedDomains: ['api.internal.example.com'],
				release: releaseSpy,
			}),
		});

		await expect(
			resolver.resolve(baseSecurityCtx, {
				sourceKind: 'runtime-rule',
				credentialType: 'httpHeaderAuth',
				nodeType: 'n8n-nodes-base.httpRequest',
			}),
		).rejects.toThrow(CredentialResolutionError);

		await expect(
			resolver.resolve(baseSecurityCtx, {
				sourceKind: 'runtime-rule',
				credentialType: 'httpHeaderAuth',
				nodeType: 'n8n-nodes-base.httpRequest',
				targetHost: '',
			}),
		).rejects.toThrow(CredentialResolutionError);

		expect(releaseSpy).toHaveBeenCalledTimes(2);
	});

	it('enforces allowedDomains and expiresAt on external-broker leases and scrubs nested secrets', async () => {
		const resolver = new UnifiedCredentialResolverService();
		const broker = new ExternalBrokerCredentialProvider();
		broker.registerAdapter({
			brokerId: 'sap-gateway',
			issueMaterial: async () => ({
				data: { oauth: { accessToken: 'nested-secret' } },
				allowedDomains: ['api.sap.internal'],
				expiresAt: Date.now() - 10_000,
			}),
		});
		resolver.registerProvider(broker);

		await expect(
			resolver.resolve(baseSecurityCtx, {
				sourceKind: 'external-broker',
				brokerId: 'sap-gateway',
				credentialType: 'oauth2',
				nodeType: 'n8n-nodes-base.httpRequest',
				targetHost: 'evil.attacker.com',
			}),
		).rejects.toThrow(CredentialResolutionError);

		await expect(
			resolver.resolve(baseSecurityCtx, {
				sourceKind: 'external-broker',
				brokerId: 'sap-gateway',
				credentialType: 'oauth2',
				nodeType: 'n8n-nodes-base.httpRequest',
				targetHost: 'api.sap.internal',
			}),
		).rejects.toThrow(CredentialResolutionError);

		const directLease = await broker.resolve(baseSecurityCtx, {
			sourceKind: 'external-broker',
			brokerId: 'sap-gateway',
			credentialType: 'oauth2',
			nodeType: 'n8n-nodes-base.httpRequest',
		});
		const nestedRef = directLease.data.oauth as { accessToken?: string };
		directLease.release();
		expect(directLease.data.oauth).toBeUndefined();
		expect(nestedRef.accessToken).toBeUndefined();
	});

	it('does not throw when releasing frozen nested objects or arrays from an external broker', async () => {
		const broker = new ExternalBrokerCredentialProvider();
		broker.registerAdapter({
			brokerId: 'entra-agent-id',
			issueMaterial: async () => ({
				data: {
					token: 'top-secret',
					nested: Object.freeze({ apiKey: 'frozen-secret' }),
					scopes: Object.freeze(['read', 'write']),
				},
			}),
		});

		const lease = await broker.resolve(baseSecurityCtx, {
			sourceKind: 'external-broker',
			brokerId: 'entra-agent-id',
			credentialType: 'oauth2',
			nodeType: 'n8n-nodes-base.httpRequest',
		});

		expect(() => lease.release()).not.toThrow();
		expect(lease.data.token).toBeUndefined();
		expect(lease.data.nested).toBeUndefined();
		expect(lease.data.scopes).toBeUndefined();
	});

	it('rejects URL injection, malformed hosts, and degenerate wildcards in isHostAllowedForCredential', () => {
		expect(isHostAllowedForCredential('https://evil.com/@api.example.com', ['*.example.com'])).toBe(
			false,
		);
		expect(isHostAllowedForCredential('evil.com/.example.com', ['*.example.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil.com?.example.com', ['*.example.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil.com#.example.com', ['*.example.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil.com:80/.example.com', ['*.example.com'])).toBe(false);
		expect(isHostAllowedForCredential('..example.com', ['*.example.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil-example.com', ['example.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil.com.', ['*.'])).toBe(false);
		expect(isHostAllowedForCredential('127.0.0.1', ['127.0.0.1'])).toBe(false);
		expect(isHostAllowedForCredential('evil.com', ['*.com'])).toBe(false);
		expect(isHostAllowedForCredential('a.b.com', ['.com'])).toBe(false);
		expect(isHostAllowedForCredential('evil.org', ['*.org'])).toBe(false);
		expect(isHostAllowedForCredential('evil.co.uk', ['*.co.uk'])).toBe(false);
		expect(isHostAllowedForCredential('api.sap.corp', ['*.sap.corp'])).toBe(true);
	});
});
