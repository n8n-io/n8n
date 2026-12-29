import { EventService } from '@n8n/backend-services';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from '@/metrics/prometheus/base';

const SSO_PROTOCOLS = ['saml', 'oidc'] as const;
const SSO_LOGIN_PATHS = ['trusted-source', 'settings', 'settings-fallback'] as const;

const isSsoProtocol = (method: string): method is (typeof SSO_PROTOCOLS)[number] =>
	(SSO_PROTOCOLS as readonly string[]).includes(method);

/**
 * Counts SAML and OIDC sign-ins, so a rollout of the trusted source for SSO can alert on refusals
 * and on sign-ins that the settings decide in place of the trusted source. Always enabled.
 *
 * Registers:
 * - `n8n_sso_logins_total{protocol, path}`: sign-ins by what decided them. `path` is `trusted-source`,
 *   `settings`, `settings-fallback`, or `unknown` for a method that does not report it yet.
 * - `n8n_sso_login_failures_total{protocol, reason}`: refused sign-ins by bounded reason.
 */
@Service()
export class PrometheusSsoLoginMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly eventService: EventService,
	) {}

	get enabled(): boolean {
		return true;
	}

	init() {
		const loginsTotal = new promClient.Counter({
			name: `${this.config.prefix}sso_logins_total`,
			help: 'Total number of SSO sign-ins, by protocol and by what decided them.',
			labelNames: ['protocol', 'path'],
		});
		for (const protocol of SSO_PROTOCOLS) {
			for (const path of SSO_LOGIN_PATHS) loginsTotal.inc({ protocol, path }, 0);
		}

		const loginFailuresTotal = new promClient.Counter({
			name: `${this.config.prefix}sso_login_failures_total`,
			help: 'Total number of refused SSO sign-ins, by protocol and reason.',
			labelNames: ['protocol', 'reason'],
		});

		this.eventService.on('user-logged-in', ({ authenticationMethod, ssoLoginPath }) => {
			if (!isSsoProtocol(authenticationMethod)) return;
			loginsTotal.inc({ protocol: authenticationMethod, path: ssoLoginPath ?? 'unknown' }, 1);
		});

		this.eventService.on('user-login-failed', ({ authenticationMethod, reasonCode }) => {
			if (!isSsoProtocol(authenticationMethod)) return;
			loginFailuresTotal.inc({ protocol: authenticationMethod, reason: reasonCode }, 1);
		});
	}
}
