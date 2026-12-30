import { EventRelay, EventService, TelemetryProxy } from '@n8n/backend-services';
import { GLOBAL_MEMBER_ROLE } from '@n8n/db';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

/** Telemetry gets the kind of the role only. The slug of a custom role stays on the instance. */
const roleTypeOf = (slug: string) => (slug === GLOBAL_MEMBER_ROLE.slug ? 'member' : 'custom');

/**
 * Reports each management action on a service account. Each handler names the
 * fields that it sends: `track` sends properties that are not in the registry
 * entry, so a spread of the event can send names and client ids.
 */
@Service()
export class ServiceAccountTelemetryEventRelay extends EventRelay {
	constructor(
		readonly eventService: EventService,
		private readonly telemetry: TelemetryProxy,
	) {
		super(eventService);
	}

	init() {
		this.setupListeners({
			'service-account-created': ({ user, serviceAccountId, role }) =>
				this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT, {
					user_id: user.id,
					service_account_id: serviceAccountId,
					role_type: roleTypeOf(role),
				}),
			'service-account-updated': ({ user, serviceAccountId, changedFields, role }) =>
				this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_UPDATED_SERVICE_ACCOUNT, {
					user_id: user.id,
					service_account_id: serviceAccountId,
					changed_fields: changedFields,
					...(role !== undefined && { role_type: roleTypeOf(role) }),
				}),
			'service-account-disabled': ({ user, serviceAccountId }) =>
				this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_DISABLED_SERVICE_ACCOUNT, {
					user_id: user.id,
					service_account_id: serviceAccountId,
				}),
			'service-account-enabled': ({ user, serviceAccountId }) =>
				this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_ENABLED_SERVICE_ACCOUNT, {
					user_id: user.id,
					service_account_id: serviceAccountId,
				}),
			'service-account-deleted': ({ user, serviceAccountId }) =>
				this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_DELETED_SERVICE_ACCOUNT, {
					user_id: user.id,
					service_account_id: serviceAccountId,
				}),
			'service-account-credential-created': ({ user, serviceAccountId, hasExpiry }) =>
				this.telemetry.track(
					TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_CREATED_SERVICE_ACCOUNT_CREDENTIAL,
					{
						user_id: user.id,
						service_account_id: serviceAccountId,
						has_expiry: hasExpiry,
					},
				),
			'service-account-credential-revoked': ({ user, serviceAccountId }) =>
				this.telemetry.track(
					TELEMETRY_EVENT.SERVICE_ACCOUNTS.USER_REVOKED_SERVICE_ACCOUNT_CREDENTIAL,
					{
						user_id: user.id,
						service_account_id: serviceAccountId,
					},
				),
			'trusted-source-service-account-provisioned': ({ serviceAccountId, sourceId, role }) =>
				this.telemetry.track(
					TELEMETRY_EVENT.SERVICE_ACCOUNTS.TRUSTED_SOURCE_PROVISIONED_SERVICE_ACCOUNT,
					{
						service_account_id: serviceAccountId,
						source_id: sourceId,
						role_type: roleTypeOf(role),
					},
				),
		});
	}
}
