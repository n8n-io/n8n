import { EventService, type EventMap, type TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT, type InferTelemetryProps, type TelemetryEventDef } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import { ServiceAccountTelemetryEventRelay } from '../service-account-telemetry.event-relay';

/** Marks each value that must stay on the instance. */
const PRIVATE = 'stays-on-the-instance';

const admin = {
	id: 'admin-id',
	email: `${PRIVATE}@example.com`,
	firstName: `${PRIVATE} first name`,
	lastName: `${PRIVATE} last name`,
	role: { slug: 'global:owner' },
};

const account = {
	user: admin,
	serviceAccountId: 'account-id',
	serviceAccountName: `${PRIVATE} account name`,
	loginId: `${PRIVATE} login`,
};

const ids = { user_id: 'admin-id', service_account_id: 'account-id' };

const credential = {
	...account,
	credentialId: `${PRIVATE} credential id`,
	credentialName: `${PRIVATE} credential name`,
};

describe('ServiceAccountTelemetryEventRelay', () => {
	const telemetry = mock<TelemetryProxy>();
	let eventService: EventService;

	/** Keeps the payload and the properties of a row typed against their event. */
	const row = <Name extends keyof EventMap & string, Entry extends TelemetryEventDef>(
		title: string,
		eventName: Name,
		payload: EventMap[Name],
		entry: Entry,
		properties: InferTelemetryProps<Entry>,
	) => ({ title, emit: () => eventService.emit(eventName, payload), entry, properties });

	beforeEach(() => {
		vi.clearAllMocks();
		eventService = new EventService();
		new ServiceAccountTelemetryEventRelay(eventService, telemetry).init();
	});

	it.each([
		row(
			'the creation of an account with the member role',
			'service-account-created',
			{ ...account, role: 'global:member', clientId: `${PRIVATE} client id` },
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT,
			{ ...ids, role_type: 'member' },
		),
		row(
			'the creation of an account with a custom role',
			'service-account-created',
			{ ...account, role: `${PRIVATE}-role`, clientId: `${PRIVATE} client id` },
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT,
			{ ...ids, role_type: 'custom' },
		),
		row(
			'an update that leaves the role',
			'service-account-updated',
			{
				...account,
				changedFields: ['name', 'description'],
				previousName: `${PRIVATE} previous name`,
			},
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_UPDATED_SERVICE_ACCOUNT,
			{ ...ids, changed_fields: ['name', 'description'] },
		),
		row(
			'an update that changes the role to a custom role',
			'service-account-updated',
			{
				...account,
				changedFields: ['role'],
				previousRole: 'global:member',
				role: `${PRIVATE}-role`,
			},
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_UPDATED_SERVICE_ACCOUNT,
			{ ...ids, changed_fields: ['role'], role_type: 'custom' },
		),
		row(
			'an update that changes the role to the member role',
			'service-account-updated',
			{
				...account,
				changedFields: ['name', 'role'],
				previousName: `${PRIVATE} previous name`,
				previousRole: `${PRIVATE}-role`,
				role: 'global:member',
			},
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_UPDATED_SERVICE_ACCOUNT,
			{ ...ids, changed_fields: ['name', 'role'], role_type: 'member' },
		),
		row(
			'a disable',
			'service-account-disabled',
			account,
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_DISABLED_SERVICE_ACCOUNT,
			ids,
		),
		row(
			'an enable',
			'service-account-enabled',
			account,
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_ENABLED_SERVICE_ACCOUNT,
			ids,
		),
		row(
			'a deletion',
			'service-account-deleted',
			account,
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_DELETED_SERVICE_ACCOUNT,
			ids,
		),
		row(
			'a new credential that expires',
			'service-account-credential-created',
			{ ...credential, hasExpiry: true },
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT_CREDENTIAL,
			{ ...ids, has_expiry: true },
		),
		row(
			'a new credential that does not expire',
			'service-account-credential-created',
			{ ...credential, hasExpiry: false },
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT_CREDENTIAL,
			{ ...ids, has_expiry: false },
		),
		row(
			'the revocation of a credential',
			'service-account-credential-revoked',
			credential,
			TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_REVOKED_SERVICE_ACCOUNT_CREDENTIAL,
			ids,
		),
	])(
		'reports $title one time, with the ids and no private value',
		({ emit, entry, properties }) => {
			emit();

			// Strict equality fails on a key that is present with the value `undefined`.
			expect(telemetry.track.mock.calls).toStrictEqual([[entry, properties]]);
			const sent = telemetry.track.mock.calls.map(([, sentProperties]) => sentProperties);
			// `track` only warns when the properties do not match the registry entry, and sends them.
			expect(entry.getValidationError(sent[0])).toBeNull();
			expect(JSON.stringify(sent)).not.toContain(PRIVATE);
		},
	);

	it.each([
		['the member role', 'global:member', 'member'],
		['a custom role', `${PRIVATE}-role`, 'custom'],
	])(
		'reports an account that a trusted source provisioned with %s, with no person and no private value',
		(_title, role, roleType) => {
			eventService.emit('trusted-source-service-account-provisioned', {
				serviceAccountId: 'account-id',
				serviceAccountName: `${PRIVATE} account name`,
				role,
				sourceId: 'source-id',
				issuer: `https://${PRIVATE}.example`,
				subject: `${PRIVATE} subject`,
			});

			// Its own entry: "User created service account" stays for the accounts that an admin creates.
			const entry = Object.values<TelemetryEventDef>(TELEMETRY_EVENT.SERVICE_ACCOUNTS).find(
				({ name }) => name === 'Trusted source provisioned service account',
			);
			expect(entry).toBeDefined();
			expect(telemetry.track.mock.calls).toStrictEqual([
				[entry, { service_account_id: 'account-id', source_id: 'source-id', role_type: roleType }],
			]);
			expect(entry?.getValidationError(telemetry.track.mock.calls[0][1])).toBeNull();
			expect(JSON.stringify(telemetry.track.mock.calls)).not.toContain(PRIVATE);
		},
	);

	it('reports nothing for the service account of an agent', () => {
		const agentAccount = {
			user: admin,
			serviceAccountId: 'agent-account-id',
			agentId: 'agent-id',
			projectId: 'project-id',
		};

		eventService.emit('agent-service-account-created', agentAccount);
		eventService.emit('agent-service-account-deleted', agentAccount);

		expect(telemetry.track).not.toHaveBeenCalled();
	});
});
