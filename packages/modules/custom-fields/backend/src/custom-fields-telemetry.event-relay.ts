import './custom-fields-events';

import { EventRelay, EventService, TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

/** Each handler names the fields that it sends, so that no key or label leaves the instance. */
@Service()
export class CustomFieldsTelemetryEventRelay extends EventRelay {
	private initialized = false;

	constructor(
		readonly eventService: EventService,
		private readonly telemetry: TelemetryProxy,
	) {
		super(eventService);
	}

	init() {
		// Register the listeners one time, also when the module starts again in tests.
		if (this.initialized) return;
		this.initialized = true;

		this.setupListeners({
			'custom-field-created': (event) =>
				this.telemetry.track(TELEMETRY_EVENT.CUSTOM_FIELDS.USER_CREATED_CUSTOM_FIELD, {
					user_id: event.userId,
					custom_field_id: event.definitionId,
					custom_field_type: event.type,
					applies_to: event.appliesTo,
					required: event.required,
					option_count: event.optionCount,
				}),
			'custom-field-updated': (event) =>
				this.telemetry.track(TELEMETRY_EVENT.CUSTOM_FIELDS.USER_UPDATED_CUSTOM_FIELD, {
					user_id: event.userId,
					custom_field_id: event.definitionId,
					custom_field_type: event.type,
					applies_to: event.appliesTo,
					required: event.required,
					option_count: event.optionCount,
					changed_fields: event.changedFields,
					options_added: event.optionsAdded,
					options_renamed: event.optionsRenamed,
					options_deleted: event.optionsDeleted,
				}),
			'custom-field-deleted': (event) =>
				this.telemetry.track(TELEMETRY_EVENT.CUSTOM_FIELDS.USER_DELETED_CUSTOM_FIELD, {
					user_id: event.userId,
					custom_field_id: event.definitionId,
					custom_field_type: event.type,
					applies_to: event.appliesTo,
					required: event.required,
					option_count: event.optionCount,
				}),
		});
	}
}
