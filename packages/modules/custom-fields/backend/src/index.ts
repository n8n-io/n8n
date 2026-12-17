// Export the public API here. Do not export CustomFieldsModule from this file.
export { isCustomFieldsFeatureEnabled } from './custom-fields-flag';
export { CustomFieldsService, type CustomFieldActor } from './custom-fields.service';
export type {
	CustomFieldsEventMap,
	CustomFieldUpdatedField,
} from './custom-fields-events';
