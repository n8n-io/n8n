import type { Oauth2Authentication } from '@n8n/inbound-auth';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type TrustedSource,
} from '@n8n/inbound-auth';
import type { EventService } from '@n8n/backend-services';
import type { AuthenticatedRequest } from '@n8n/db';
import { BadRequestError } from '@n8n/errors';
import type { Response } from 'express';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { SsoLoginRemovalProxy, type SsoLoginRemover } from '../identity/sso-login-removal.proxy';
import type { TrustedSourceDiscoveryService } from '../trusted-source-discovery.service';
import { redact, TrustedSourceController } from '../trusted-source.controller';
import type { SsoProtocol, TrustedSourceDbStore } from '../trusted-source.store';

describe('TrustedSourceController', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		TrustedSourceController as never,
	);
	const routes = Array.from(metadata.routes.values())
		.map((route) => ({
			route: `${route.method.toUpperCase()} ${route.path}`,
			scope: route.accessScope?.scope,
			globalOnly: route.accessScope?.globalOnly,
			licenseFeature: route.licenseFeature,
		}))
		.sort((a, b) => a.route.localeCompare(b.route));

	it('is mounted at /trusted-sources', () => {
		expect(metadata.basePath).toBe('/trusted-sources');
	});

	// Every route needs a global trustedSource scope; only the two writes that create or change a
	// source are licensed, so an operator can still inspect and remove sources after a lapse.
	it('gates each route with a global scope and licenses only create and update', () => {
		expect(routes).toEqual([
			{
				route: 'DELETE /:id',
				scope: 'trustedSource:delete',
				globalOnly: true,
				licenseFeature: undefined,
			},
			{ route: 'GET /', scope: 'trustedSource:list', globalOnly: true, licenseFeature: undefined },
			{
				route: 'GET /:id',
				scope: 'trustedSource:read',
				globalOnly: true,
				licenseFeature: undefined,
			},
			{
				route: 'PATCH /:id',
				scope: 'trustedSource:update',
				globalOnly: true,
				licenseFeature: 'feat:trustedSourceManage',
			},
			{
				route: 'POST /',
				scope: 'trustedSource:create',
				globalOnly: true,
				licenseFeature: 'feat:trustedSourceManage',
			},
			{
				route: 'POST /:id/check',
				scope: 'trustedSource:update',
				globalOnly: true,
				licenseFeature: undefined,
			},
		]);
	});
});

describe('TrustedSourceController.delete', () => {
	const req = mock<AuthenticatedRequest>();
	const res = mock<Response>();

	/** A store whose delete runs the guard like the real one: refuse first, then write. */
	function setup(held: SsoProtocol[], active: SsoProtocol[] = []) {
		const store = mock<TrustedSourceDbStore>();
		const written: string[] = [];
		store.delete.mockImplementation(async (id, assertCanDelete) => {
			assertCanDelete?.(held);
			written.push(id);
			return { id, issuer: 'https://idp.example.com', ssoProtocols: held };
		});
		const proxy = new SsoLoginRemovalProxy();
		const removers = {} as Record<SsoProtocol, SsoLoginRemover>;
		for (const protocol of ['oidc', 'saml'] as const) {
			removers[protocol] = {
				isActiveLogin: () => active.includes(protocol),
				clearSettings: vi.fn(async () => {}),
			};
			proxy.registerRemover(protocol, removers[protocol]);
		}
		const eventService = mock<EventService>();
		const controller = new TrustedSourceController(
			store,
			mock<TrustedSourceDiscoveryService>(),
			eventService,
			proxy,
		);
		return { controller, written, removers, eventService };
	}

	it('refuses to delete a source whose SSO login is active and writes nothing', async () => {
		const { controller, written, removers } = setup(['oidc'], ['oidc']);

		await expect(controller.delete(req, res, 'src-1')).rejects.toThrow(
			new BadRequestError(
				'Switch the OIDC login off before you delete this source. People sign in to n8n with it.',
			),
		);
		expect(written).toEqual([]);
		expect(removers.oidc.clearSettings).not.toHaveBeenCalled();
	});

	it('deletes a source whose SSO login is off and clears the SSO settings', async () => {
		const { controller, written, removers, eventService } = setup(['oidc', 'saml'], []);

		await controller.delete(req, res, 'src-1');

		expect(written).toEqual(['src-1']);
		expect(removers.oidc.clearSettings).toHaveBeenCalled();
		expect(removers.saml.clearSettings).toHaveBeenCalled();
		expect(eventService.emit).toHaveBeenCalledWith(
			'trusted-source-deleted',
			expect.objectContaining({ sourceId: 'src-1' }),
		);
	});

	it('deletes a source without SSO login and clears nothing', async () => {
		const { controller, written, removers } = setup([], ['oidc']);

		await controller.delete(req, res, 'src-1');

		expect(written).toEqual(['src-1']);
		expect(removers.oidc.clearSettings).not.toHaveBeenCalled();
	});

	it('deletes the row when the SSO module did not register a remover', async () => {
		const store = mock<TrustedSourceDbStore>();
		store.delete.mockImplementation(async (id, assertCanDelete) => {
			assertCanDelete?.(['saml']);
			return { id, issuer: 'x', ssoProtocols: ['saml'] };
		});
		const controller = new TrustedSourceController(
			store,
			mock<TrustedSourceDiscoveryService>(),
			mock<EventService>(),
			new SsoLoginRemovalProxy(),
		);

		await expect(controller.delete(req, res, 'src-1')).resolves.toBeUndefined();
	});
});

describe('redact', () => {
	const source = (config: Record<string, unknown>): TrustedSource => ({
		id: 'source-1',
		name: 'Acme',
		type: 'oauth2',
		issuer: 'https://idp.example.com',
		managedBy: 'admin',
		status: 'unchecked',
		lastError: null,
		lastCheckedAt: null,
		firstAuthenticatedAt: null,
		createdAt: '2026-12-04T00:00:00.000Z',
		updatedAt: '2026-12-04T00:00:00.000Z',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'oauth2' },
				surfaces: {},
				...config,
			}),
			{ managedBy: 'admin' },
		),
		metadata: null,
	});

	it('blanks the client secret of the authentication block', () => {
		const redacted = redact(
			source({
				authentication: {
					type: 'oauth2',
					client: { kind: 'registered', clientId: 'trigger-client', clientSecret: 'secret' },
				},
			}),
		);

		expect((redacted.config.authentication as Oauth2Authentication).client).toEqual({
			kind: 'registered',
			clientId: 'trigger-client',
			clientSecret: CREDENTIAL_BLANKING_VALUE,
		});
	});

	it('blanks the client secret of the login block', () => {
		const redacted = redact(
			source({
				login: {
					enabled: true,
					oidc: {
						discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
						clientId: 'sso-client',
						clientSecret: 'sso-secret',
					},
				},
			}),
		);

		expect(redacted.config.login?.oidc).toMatchObject({
			clientId: 'sso-client',
			clientSecret: CREDENTIAL_BLANKING_VALUE,
		});
	});

	it('returns a source without secrets unchanged', () => {
		const plain = source({});

		expect(redact(plain)).toBe(plain);
	});
});
