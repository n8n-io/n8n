import {
	SERVICE_ACCOUNT_USAGE_JSON_FIELDS,
	SERVICE_ACCOUNTS_TELEMETRY,
} from '../events/service-accounts';
import { TELEMETRY_EVENT } from '../telemetry-events';

const { SERVICE_ACCOUNT_USAGE } = SERVICE_ACCOUNTS_TELEMETRY;

const report = {
	service_account_id: 'service-account-1',
	logins: 3,
	logins_by_surface: JSON.stringify({ 'public-api': 2, trigger: 1 }),
	failed_logins: JSON.stringify({ 'wrong-secret': 4, 'invalid-scope': 1 }),
	accepted_requests: JSON.stringify({ 'public-api': 40, 'instance-mcp': 2 }),
};

const failureOnlyReport = {
	service_account_id: 'service-account-2',
	logins: 0,
	logins_by_surface: JSON.stringify({}),
	failed_logins: JSON.stringify({ 'credential-expired': 2 }),
	accepted_requests: JSON.stringify({}),
};

const requestOnlyReport = {
	service_account_id: 'service-account-3',
	logins: 0,
	logins_by_surface: JSON.stringify({}),
	failed_logins: JSON.stringify({}),
	accepted_requests: JSON.stringify({ trigger: 3 }),
};

/** Whether the JSON text of `accepted_requests` may hold this value. */
const acceptsAcceptedRequests = (value: unknown) =>
	SERVICE_ACCOUNT_USAGE_JSON_FIELDS.accepted_requests.safeParse(value).success;

type JsonField = keyof typeof SERVICE_ACCOUNT_USAGE_JSON_FIELDS;

describe('Service account usage', () => {
	it('is named Service account usage', () => {
		expect(SERVICE_ACCOUNT_USAGE.name).toBe('Service account usage');
	});

	it('has no user_id on purpose, because it describes service accounts and not a person', () => {
		expect(SERVICE_ACCOUNT_USAGE.userIdOptional).toBe(true);
	});

	it('is composed in the registry', () => {
		expect(TELEMETRY_EVENT.SERVICE_ACCOUNTS.SERVICE_ACCOUNT_USAGE).toBe(SERVICE_ACCOUNT_USAGE);
	});

	it('accepts a complete report', () => {
		expect(SERVICE_ACCOUNT_USAGE.getValidationError(report)).toBeNull();
	});

	it('accepts a report of an account that only had failed logins', () => {
		expect(SERVICE_ACCOUNT_USAGE.getValidationError(failureOnlyReport)).toBeNull();
	});

	it('accepts a report of an account that only had accepted requests', () => {
		expect(SERVICE_ACCOUNT_USAGE.getValidationError(requestOnlyReport)).toBeNull();
	});

	it('rejects a report without the accepted requests', () => {
		const { accepted_requests: _omitted, ...withoutAcceptedRequests } = report;

		expect(SERVICE_ACCOUNT_USAGE.getValidationError(withoutAcceptedRequests)).not.toBeNull();
	});

	it('rejects a negative login count', () => {
		expect(SERVICE_ACCOUNT_USAGE.getValidationError({ ...report, logins: -1 })).not.toBeNull();
	});

	it('rejects a login count that is not an integer', () => {
		expect(SERVICE_ACCOUNT_USAGE.getValidationError({ ...report, logins: 1.5 })).not.toBeNull();
	});

	it.each([
		['report', report],
		['failure-only report', failureOnlyReport],
	] as const)('describes the JSON text of each field in a %s', (_name, row) => {
		for (const field of Object.keys(SERVICE_ACCOUNT_USAGE_JSON_FIELDS) as JsonField[]) {
			const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS[field].safeParse(JSON.parse(row[field]));

			expect(parsed.success).toBe(true);
		}
	});

	it.each(['public-api', 'instance-mcp', 'trigger', 'apps', 'mcp-servers'])(
		'accepts the surface %s in the logins by surface',
		(surface) => {
			const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.logins_by_surface.safeParse({
				[surface]: 1,
			});

			expect(parsed.success).toBe(true);
		},
	);

	it('rejects a surface outside the closed set in the logins by surface', () => {
		const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.logins_by_surface.safeParse({
			'unknown-surface': 1,
		});

		expect(parsed.success).toBe(false);
	});

	it.each([
		'grant-not-allowed',
		'wrong-secret',
		'credential-revoked',
		'credential-expired',
		'account-disabled',
		'invalid-target',
		'invalid-scope',
	])('accepts the reason %s in the failed logins', (reason) => {
		const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.failed_logins.safeParse({ [reason]: 1 });

		expect(parsed.success).toBe(true);
	});

	it('rejects a reason outside the closed set in the failed logins', () => {
		const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.failed_logins.safeParse({
			'unknown-reason': 1,
		});

		expect(parsed.success).toBe(false);
	});

	it('rejects a login count of zero for a surface in the logins by surface', () => {
		const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.logins_by_surface.safeParse({
			'public-api': 0,
		});

		expect(parsed.success).toBe(false);
	});

	it('rejects a failed login count of zero', () => {
		const parsed = SERVICE_ACCOUNT_USAGE_JSON_FIELDS.failed_logins.safeParse({
			'wrong-secret': 0,
		});

		expect(parsed.success).toBe(false);
	});

	it.each(['public-api', 'instance-mcp', 'trigger', 'apps', 'mcp-servers'])(
		'accepts the surface %s in the accepted requests',
		(surface) => {
			expect(acceptsAcceptedRequests({ [surface]: 1 })).toBe(true);
		},
	);

	it('rejects a surface outside the closed set in the accepted requests', () => {
		expect(acceptsAcceptedRequests({ 'unknown-surface': 1 })).toBe(false);
	});

	it('rejects an accepted request count of zero for a surface', () => {
		expect(acceptsAcceptedRequests({ 'public-api': 0 })).toBe(false);
	});

	it.each(['client_id', 'client_ip', 'login_id', 'secret', 'user_agent'])(
		'has no property %s',
		(property) => {
			expect(Object.keys(SERVICE_ACCOUNT_USAGE.properties.shape)).not.toContain(property);
			expect(
				SERVICE_ACCOUNT_USAGE.getValidationError({ ...report, [property]: 'value' }),
			).toContain(`${property}: unrecognized property`);
		},
	);
});
