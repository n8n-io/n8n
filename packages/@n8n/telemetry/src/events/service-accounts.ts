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
	accepted_requests: z.partialRecord(surfaceSchema, z.number().int().positive()),
};

const managementIds = {
	user_id: z.string().describe('The person who acted'),
	service_account_id: z.string().describe('Internal id of the service account'),
};

const roleTypeSchema = z.enum(['member', 'custom']);

export const SERVICE_ACCOUNTS_TELEMETRY = defineTelemetryEvents({
	USER_CREATED_SERVICE_ACCOUNT: {
		name: 'User created service account',
		description:
			'An admin created a service account through the management API. The accounts of agents do not report.',
		properties: z.object({
			...managementIds,
			role_type: roleTypeSchema.describe(
				"The global role of the account: 'member' is the built-in member role, 'custom' is any other role",
			),
		}),
	},
	USER_UPDATED_SERVICE_ACCOUNT: {
		name: 'User updated service account',
		description:
			'An admin changed the name, the description or the role of a service account through the management API. An update that changes no field does not report. The accounts of agents do not report.',
		properties: z.object({
			...managementIds,
			changed_fields: z
				.array(z.enum(['name', 'description', 'role']))
				.describe('The fields that changed'),
			role_type: roleTypeSchema
				.optional()
				.describe('The global role after the change. Present only when the role changed'),
		}),
	},
	USER_DISABLED_SERVICE_ACCOUNT: {
		name: 'User disabled service account',
		description:
			'An admin disabled a service account through the management API. A disable of a disabled account does not report. The accounts of agents do not report.',
		properties: z.object(managementIds),
	},
	USER_ENABLED_SERVICE_ACCOUNT: {
		name: 'User enabled service account',
		description:
			'An admin enabled a disabled service account through the management API. An enable of an enabled account does not report. The accounts of agents do not report.',
		properties: z.object(managementIds),
	},
	USER_DELETED_SERVICE_ACCOUNT: {
		name: 'User deleted service account',
		description:
			'An admin deleted a service account through the management API. The accounts of agents do not report.',
		properties: z.object(managementIds),
	},
	USER_CREATED_SERVICE_ACCOUNT_CREDENTIAL: {
		name: 'User created service account credential',
		description:
			'An admin created a credential for a service account through the management API. The accounts of agents do not report.',
		properties: z.object({
			...managementIds,
			has_expiry: z.boolean().describe('True when the admin gave the credential an expiry date'),
		}),
	},
	USER_REVOKED_SERVICE_ACCOUNT_CREDENTIAL: {
		name: 'User revoked service account credential',
		description:
			'An admin revoked a credential of a service account through the management API. A revoke of a revoked credential does not report. The accounts of agents do not report.',
		properties: z.object(managementIds),
	},
	SERVICE_ACCOUNT_USAGE: {
		name: 'Service account usage',
		description:
			'Six-hourly pulse of service account logins at the token endpoint and of the requests that the surfaces accepted. Also sent on shutdown. One event for each service account that had a login, a failed login or an accepted request in the window. Each process sends its own row. Webhook processes send rows too. Add the rows of one service account to get its count. `logins` equals the access tokens issued. `failed_logins` counts attempts. Anyone who knows a client id can raise it, so it does not measure attacks. A high `trigger` count in `logins_by_surface` can mean many resources, because each trigger resource has its own token. It can also mean repeated logins after a token expires. An event can have `logins` of 0. Requests that the token endpoint refuses before it checks the credentials are not counted. `accepted_requests` counts the HTTP requests that a surface admitted. One HTTP request is one count, not one tool call. A request that the admission refuses is not counted. A request that the surface refuses after the admission still counts, for example a 403 from a route gate. Tokens of every trusted source count. The apps surface answers repeated requests from a cache, so its count is lower than the number of its requests. The accounts of agents count. `service_account_id` is the `user_id` of the call events.',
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
			accepted_requests: z
				.string()
				.describe(
					'JSON text. Accepted requests per surface: {"public-api": 40, "trigger": 3}. The surface is public-api, instance-mcp, trigger, apps or mcp-servers',
				),
		}),
	},
	TRUSTED_SOURCE_PROVISIONED_SERVICE_ACCOUNT: {
		name: 'Trusted source provisioned service account',
		description:
			'A trusted source created a service account at the first token of an external machine identity. No person acted.',
		properties: z.object({
			service_account_id: managementIds.service_account_id,
			source_id: z.string().describe('Internal id of the trusted source'),
			role_type: roleTypeSchema.describe(
				"'member' is the built-in member role, 'custom' is any other role",
			),
		}),
	},
});
