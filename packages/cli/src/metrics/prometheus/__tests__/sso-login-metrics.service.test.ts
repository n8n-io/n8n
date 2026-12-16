import type { EventService } from '@n8n/backend-services';
import type { Mock } from 'vitest';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import { mock } from 'vitest-mock-extended';
import promClient from 'prom-client';

import { PrometheusSsoLoginMetricsService } from '../sso-login-metrics.service';

vi.mock('prom-client');

describe('PrometheusSsoLoginMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, { prefix: 'n8n_' });
	const eventService = mock<EventService>();
	let service: PrometheusSsoLoginMetricsService;
	let inc: Mock;

	function handlerOf(eventName: string) {
		const handler = eventService.on.mock.calls.find(([name]) => name === eventName)?.[1];
		if (!handler) throw new Error(`No handler for ${eventName}`);
		return handler as (payload: unknown) => void;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(config, { prefix: 'n8n_' });
		service = new PrometheusSsoLoginMetricsService(config, eventService);
		inc = vi.fn();
		promClient.Counter.prototype.inc = inc;
	});

	it('is always enabled', () => {
		expect(service.enabled).toBe(true);
	});

	it('registers the two counters with the configured prefix', () => {
		Object.assign(config, { prefix: 'custom_' });

		service.init();

		expect(promClient.Counter).toHaveBeenCalledWith({
			name: 'custom_sso_logins_total',
			help: 'Total number of SSO sign-ins, by protocol and by what decided them.',
			labelNames: ['protocol', 'path'],
		});
		expect(promClient.Counter).toHaveBeenCalledWith({
			name: 'custom_sso_login_failures_total',
			help: 'Total number of refused SSO sign-ins, by protocol and reason.',
			labelNames: ['protocol', 'reason'],
		});
	});

	it('starts each protocol and path at zero, so a rate query has a series before the first sign-in', () => {
		service.init();

		expect(inc.mock.calls).toEqual(
			['saml', 'oidc'].flatMap((protocol) =>
				['trusted-source', 'settings', 'settings-fallback'].map((path) => [{ protocol, path }, 0]),
			),
		);
	});

	it.each([
		['saml', 'trusted-source', 'trusted-source'],
		['saml', 'settings-fallback', 'settings-fallback'],
		['oidc', undefined, 'unknown'],
	] as const)('counts a %s sign-in on the %s path', (protocol, ssoLoginPath, path) => {
		service.init();
		inc.mockClear();

		handlerOf('user-logged-in')({
			user: { id: 'user-1' },
			authenticationMethod: protocol,
			ssoLoginPath,
		});

		expect(inc).toHaveBeenCalledWith({ protocol, path }, 1);
	});

	it('counts a refused SSO sign-in by reason', () => {
		service.init();
		inc.mockClear();

		handlerOf('user-login-failed')({
			userEmail: 'unknown',
			authenticationMethod: 'saml',
			reasonCode: 'invalid_signature',
		});

		expect(inc).toHaveBeenCalledWith({ protocol: 'saml', reason: 'invalid_signature' }, 1);
	});

	it('ignores sign-ins that are not SSO', () => {
		service.init();
		inc.mockClear();

		handlerOf('user-logged-in')({ user: { id: 'user-1' }, authenticationMethod: 'email' });
		handlerOf('user-login-failed')({
			userEmail: 'a@b.c',
			authenticationMethod: 'ldap',
			reasonCode: 'wrong_credentials',
		});

		expect(inc).not.toHaveBeenCalled();
	});
});
