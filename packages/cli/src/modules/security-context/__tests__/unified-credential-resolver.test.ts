import type { ExecutionSecurityContext, ICredentialProvider } from 'n8n-workflow';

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
		const noOboCtx: ExecutionSecurityContext = {
			...baseSecurityCtx,
			onBehalfOf: undefined,
		};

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
});
