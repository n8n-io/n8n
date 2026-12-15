import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

// Keep in sync with `SurfaceIdSchema` in @n8n/inbound-auth.
const surfaceSchema = z.enum([
	'public-api',
	'instance-mcp',
	'trigger',
	'apps',
	'mcp-servers',
	'sso-login',
]);

// Keep in sync with `ServiceAccountLoginFailureReason` in the cli event map.
const loginFailureReasonSchema = z.enum([
	'grant-not-allowed',
	'wrong-secret',
	'credential-revoked',
	'credential-expired',
	'account-disabled',
	'invalid-target',
	'invalid-scope',
]);

export const SERVICE_ACCOUNT_USAGE_JSON_FIELDS = {
	// Partial: a window only holds the surfaces and reasons that occurred.
	logins_by_surface: z.partialRecord(surfaceSchema, z.number().int().positive()),
	failed_logins: z.partialRecord(loginFailureReasonSchema, z.number().int().positive()),
};

export const SERVICE_ACCOUNTS_TELEMETRY = defineTelemetryEvents({
	SERVICE_ACCOUNT_USAGE: {
		name: 'Service account usage',
		description:
			'Six-hourly pulse of service account logins at the token endpoint. Also sent on shutdown. One event for each service account that had a login or a failed login in the window. Each process sends its own row. Add the rows of one service account to get its count. `logins` equals the access tokens issued. `failed_logins` counts attempts. Anyone who knows a client id can raise it, so it does not measure attacks. A high `trigger` count can mean many resources, because each trigger resource has its own token. It can also mean repeated logins after a token expires. An event can have `logins` of 0. Requests that the endpoint refuses before it checks the credentials are not counted.',
		userIdOptional: true,
		properties: z.object({
			service_account_id: z.string().describe('Internal id of the service account'),
			logins: z.number().int().nonnegative().describe('Successful logins in the window'),
			logins_by_surface: z
				.string()
				.describe(
					'JSON text. Successful logins per surface: {"public-api": 2, "trigger": 1}. The surface is public-api, instance-mcp, trigger, apps or mcp-servers',
				),
			failed_logins: z
				.string()
				.describe(
					'JSON text. Failed login attempts per reason: {"wrong-secret": 4, "invalid-scope": 1}. The reason is grant-not-allowed, wrong-secret, credential-revoked, credential-expired, account-disabled, invalid-target or invalid-scope',
				),
		}),
	},
});
