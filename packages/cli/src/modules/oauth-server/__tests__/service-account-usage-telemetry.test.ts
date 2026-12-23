import type { Logger } from '@n8n/backend-common';
import { EventService, TelemetryProxy, type PostHogClient } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { SurfaceIdSchema, type SurfaceId } from '@n8n/inbound-auth';
import { SERVICE_ACCOUNT_USAGE_JSON_FIELDS, TELEMETRY_EVENT } from '@n8n/telemetry';
import type RudderStack from '@rudderstack/rudder-sdk-node';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { ServiceAccountLoginFailureReason } from '@/events/maps/relay.event-map';
import type { License } from '@/license';
import { Telemetry } from '@/telemetry';

import { ServiceAccountUsageTelemetryEventRelay } from '../service-account-usage-telemetry.event-relay';
import { ServiceAccountUsageTelemetryService } from '../service-account-usage-telemetry.service';

vi.unmock('@/telemetry');

const EVENT_NAME = TELEMETRY_EVENT.SERVICE_ACCOUNTS.SERVICE_ACCOUNT_USAGE.name;

describe('service account usage telemetry', () => {
	let rudderStack: ReturnType<typeof mock<RudderStack>>;
	let logger: ReturnType<typeof mock<Logger>>;
	let telemetry: Telemetry;
	let proxy: TelemetryProxy;
	let eventService: EventService;

	const setRudderStack = (value: RudderStack | undefined) => {
		(telemetry as unknown as { rudderStack?: RudderStack }).rudderStack = value;
	};

	const login = (serviceAccountId: string, surface: SurfaceId) =>
		eventService.emit('service-account-login-succeeded', {
			serviceAccountId,
			clientId: 'client-id',
			credentialId: 'credential-id',
			loginId: 'login-id',
			loginSourceId: 'n8n-internal',
			resource: 'https://n8n.test/resource',
			surface,
			scopes: ['workflow:read'],
			clientIp: '203.0.113.7',
		});

	const failure = (serviceAccountId: string, reason: ServiceAccountLoginFailureReason) =>
		eventService.emit('service-account-login-failed', {
			serviceAccountId,
			clientId: 'client-id',
			reason,
			clientIp: '203.0.113.7',
		});

	const request = (serviceAccountId: string, surface: SurfaceId) =>
		eventService.emit('service-account-request-accepted', { serviceAccountId, surface });

	/** The accepted requests of each usage row that left the process, by service account id. */
	const acceptedRequests = () =>
		Object.fromEntries(
			rudderStack.track.mock.calls
				.map(([payload]) => payload)
				.filter((payload) => payload.event === EVENT_NAME)
				.map(({ properties }) => {
					const { service_account_id, accepted_requests } = properties as {
						service_account_id: string;
						accepted_requests: string;
					};
					// A key outside the closed set or a count of 0 throws here.
					return [
						service_account_id,
						SERVICE_ACCOUNT_USAGE_JSON_FIELDS.accepted_requests.parse(
							JSON.parse(accepted_requests),
						),
					];
				}),
		);

	/** The `track` calls of the usage event, as the payload that leaves the process. */
	const usageRows = () =>
		rudderStack.track.mock.calls
			.map(([payload]) => payload)
			.filter((payload) => payload.event === EVENT_NAME)
			.map(({ properties }) => {
				const { service_account_id, logins, logins_by_surface, failed_logins } = properties as {
					service_account_id: string;
					logins: number;
					logins_by_surface: string;
					failed_logins: string;
				};
				// A key outside the closed set or a count of 0 throws here.
				return {
					service_account_id,
					logins,
					logins_by_surface: SERVICE_ACCOUNT_USAGE_JSON_FIELDS.logins_by_surface.parse(
						JSON.parse(logins_by_surface),
					),
					failed_logins: SERVICE_ACCOUNT_USAGE_JSON_FIELDS.failed_logins.parse(
						JSON.parse(failed_logins),
					),
				};
			});

	beforeEach(() => {
		Container.reset();
		rudderStack = mock<RudderStack>();
		logger = mock<Logger>();
		telemetry = new Telemetry(
			logger,
			mock<PostHogClient>(),
			mock<License>(),
			mock<InstanceSettings>({ instanceId: 'instance-id', installId: undefined }),
			mock(),
			mock<GlobalConfig>({ diagnostics: { enabled: true } }),
			mock(),
			mock(),
		);
		setRudderStack(rudderStack);

		proxy = new TelemetryProxy();
		proxy.registerProvider(telemetry);
		Container.set(TelemetryProxy, proxy);

		eventService = Container.get(EventService);
		Container.get(ServiceAccountUsageTelemetryService);
		Container.get(ServiceAccountUsageTelemetryEventRelay).init();
	});

	it('sends one row for an account with its logins, logins by surface and failed logins', () => {
		login('account-a', 'public-api');
		login('account-a', 'public-api');
		login('account-a', 'trigger');
		failure('account-a', 'wrong-secret');

		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(usageRows()).toEqual([
			{
				service_account_id: 'account-a',
				logins: 3,
				logins_by_surface: { 'public-api': 2, trigger: 1 },
				failed_logins: { 'wrong-secret': 1 },
			},
		]);
	});

	it('sends a row with zero logins for an account that only had failed logins', () => {
		failure('account-b', 'credential-expired');
		failure('account-b', 'credential-expired');

		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(usageRows()).toEqual([
			{
				service_account_id: 'account-b',
				logins: 0,
				logins_by_surface: {},
				failed_logins: { 'credential-expired': 2 },
			},
		]);
	});

	it('sends one row for each active account, none for an idle account, and none on a second flush', () => {
		login('account-a', 'apps');
		failure('account-b', 'account-disabled');

		telemetry.flushBuffers();
		const firstFlush = usageRows();
		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(firstFlush.map((row) => row.service_account_id).sort()).toEqual([
			'account-a',
			'account-b',
		]);
		expect(usageRows()).toHaveLength(2);
	});

	it('sends nothing when no account had activity', () => {
		telemetry.flushBuffers();

		expect(usageRows()).toEqual([]);
	});

	it('records nothing while diagnostics are off', () => {
		setRudderStack(undefined);
		login('account-a', 'public-api');
		failure('account-a', 'wrong-secret');
		setRudderStack(rudderStack);

		telemetry.flushBuffers();

		expect(usageRows()).toEqual([]);
	});

	it('adds the accepted requests by surface to the row of an account that also logged in', () => {
		login('account-a', 'public-api');
		request('account-a', 'public-api');
		request('account-a', 'public-api');
		request('account-a', 'trigger');

		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(usageRows()).toEqual([
			{
				service_account_id: 'account-a',
				logins: 1,
				logins_by_surface: { 'public-api': 1 },
				failed_logins: {},
			},
		]);
		expect(acceptedRequests()).toEqual({ 'account-a': { 'public-api': 2, trigger: 1 } });
	});

	it('sends a row with zero logins for an account that only had accepted requests', () => {
		request('account-b', 'instance-mcp');

		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(usageRows()).toEqual([
			{ service_account_id: 'account-b', logins: 0, logins_by_surface: {}, failed_logins: {} },
		]);
		expect(acceptedRequests()).toEqual({ 'account-b': { 'instance-mcp': 1 } });
	});

	it('sends an empty map of accepted requests for an account that only logged in', () => {
		login('account-a', 'apps');

		telemetry.flushBuffers();

		expect(logger.warn).not.toHaveBeenCalled();
		expect(acceptedRequests()).toEqual({ 'account-a': {} });
	});

	it('counts no accepted request while diagnostics are off', () => {
		setRudderStack(undefined);
		request('account-a', 'public-api');
		setRudderStack(rudderStack);
		request('account-a', 'trigger');

		telemetry.flushBuffers();

		expect(acceptedRequests()).toEqual({ 'account-a': { trigger: 1 } });
	});

	it('keeps the counts of each service instance separate', () => {
		const otherProcess = new ServiceAccountUsageTelemetryService(proxy);

		login('account-a', 'public-api');
		login('account-a', 'public-api');
		otherProcess.recordLogin('account-a', 'public-api');

		telemetry.flushBuffers();

		const rows = usageRows();
		expect(logger.warn).not.toHaveBeenCalled();
		expect(rows).toHaveLength(2);
		expect(rows.reduce((total, row) => total + row.logins, 0)).toBe(3);
	});

	it('sends no client id, address, login id, credential id, resource or scope', () => {
		const canaries = {
			clientId: 'canary-client-id-7f3a',
			clientIp: 'canary-client-ip-7f3a',
			loginId: 'canary-login-id-7f3a',
			loginSourceId: 'canary-login-source-id-7f3a',
			credentialId: 'canary-credential-id-7f3a',
			resource: 'https://canary-resource-7f3a.test/',
			scope: 'canary-scope-7f3a',
		};
		eventService.emit('service-account-login-succeeded', {
			serviceAccountId: 'account-a',
			clientId: canaries.clientId,
			credentialId: canaries.credentialId,
			loginId: canaries.loginId,
			loginSourceId: canaries.loginSourceId,
			resource: canaries.resource,
			surface: 'mcp-servers',
			scopes: [canaries.scope],
			clientIp: canaries.clientIp,
		});
		eventService.emit('service-account-login-failed', {
			serviceAccountId: 'account-a',
			clientId: canaries.clientId,
			reason: 'invalid-scope',
			clientIp: canaries.clientIp,
		});

		telemetry.flushBuffers();

		const sent = JSON.stringify(rudderStack.track.mock.calls);
		expect(sent).toContain('account-a');
		for (const canary of Object.values(canaries)) {
			expect(sent).not.toContain(canary);
		}
	});

	describe('event definition', () => {
		it('accepts every surface that a login can have', () => {
			for (const surface of SurfaceIdSchema.options) {
				const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.logins_by_surface.safeParse({
					[surface]: 1,
				});

				expect(parsed.success, surface).toBe(true);
			}
		});

		it('accepts every reason that a login can fail with', () => {
			const all = {
				'grant-not-allowed': true,
				'wrong-secret': true,
				'credential-revoked': true,
				'credential-expired': true,
				'account-disabled': true,
				'invalid-target': true,
				'invalid-scope': true,
			} satisfies Record<ServiceAccountLoginFailureReason, true>;

			for (const reason of Object.keys(all)) {
				const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.failed_logins.safeParse({ [reason]: 1 });

				expect(parsed.success, reason).toBe(true);
			}
		});
	});
});
