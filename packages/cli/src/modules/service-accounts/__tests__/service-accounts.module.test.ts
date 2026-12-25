import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { EventService, TelemetryProxy } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { ServiceAccountsModule } from '../service-accounts.module';

// A mocked module's factory runs on its first import, so the first `init()` that imports the
// controller is the one that proves the gate. Keep the "loaded" case last.
const { loadController } = vi.hoisted(() => ({ loadController: vi.fn() }));
vi.mock('../service-accounts.controller', () => {
	loadController();
	return {};
});

// This variable was the switch of the feature. It has no function now.
const FLAG = 'N8N_ENV_FEAT_SERVICE_ACCOUNTS';

describe('ServiceAccountsModule', () => {
	const registry = mock<ModuleRegistry>();
	const logger = mockLogger();
	const telemetry = mock<TelemetryProxy>();

	/** What the management service sends when an admin disables an account. */
	const disableAnAccount = () =>
		Container.get(EventService).emit('service-account-disabled', {
			user: { id: 'admin-id' },
			serviceAccountId: 'account-id',
			serviceAccountName: 'Deploy bot',
		});

	beforeAll(() => {
		Container.set(ModuleRegistry, registry);
		Container.set(Logger, logger);
		Container.set(TelemetryProxy, telemetry);
	});

	beforeEach(() => {
		vi.clearAllMocks();
		registry.isActive.mockReturnValue(true);
		// Listeners stay on the event service, so each case gets its own.
		Container.set(EventService, new EventService());
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it('does not register the API or its telemetry when the OAuth server module is not active', async () => {
		registry.isActive.mockImplementation((name) => name !== 'oauth-server');

		await new ServiceAccountsModule().init();
		disableAnAccount();

		expect(loadController).not.toHaveBeenCalled();
		expect(telemetry.track).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('service accounts API is off'),
			{ missing: ['oauth-server'] },
		);
	});

	it('registers the API and its telemetry with the variable absent', async () => {
		vi.stubEnv(FLAG, undefined);

		await new ServiceAccountsModule().init();
		disableAnAccount();

		expect(loadController).toHaveBeenCalledTimes(1);
		expect(telemetry.track).toHaveBeenCalledTimes(1);
	});
});

describe('ServiceAccountsController route access scopes', () => {
	it('gates each route with its own global serviceAccount scope', async () => {
		const { ServiceAccountsController } = await vi.importActual<
			typeof import('../service-accounts.controller')
		>('../service-accounts.controller');
		const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
			ServiceAccountsController as never,
		);

		const gates = Object.fromEntries(
			Array.from(metadata.routes.entries()).map(([handlerName, route]) => [
				handlerName,
				{
					skipAuth: Boolean(route.skipAuth),
					scope: route.accessScope?.scope,
					globalOnly: route.accessScope?.globalOnly,
				},
			]),
		);

		expect(gates).toEqual({
			create: { skipAuth: false, scope: 'serviceAccount:create', globalOnly: true },
			list: { skipAuth: false, scope: 'serviceAccount:list', globalOnly: true },
			get: { skipAuth: false, scope: 'serviceAccount:read', globalOnly: true },
			update: { skipAuth: false, scope: 'serviceAccount:update', globalOnly: true },
			disable: { skipAuth: false, scope: 'serviceAccount:update', globalOnly: true },
			enable: { skipAuth: false, scope: 'serviceAccount:update', globalOnly: true },
			delete: { skipAuth: false, scope: 'serviceAccount:delete', globalOnly: true },
			listCredentials: { skipAuth: false, scope: 'serviceAccount:read', globalOnly: true },
			createCredential: { skipAuth: false, scope: 'serviceAccount:update', globalOnly: true },
			revokeCredential: { skipAuth: false, scope: 'serviceAccount:update', globalOnly: true },
		});
	});
});
