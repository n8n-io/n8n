// Export the public API here. Do not export CustomFieldsModule from this file.
export { isCustomFieldsFeatureEnabled } from './custom-fields-flag';
export { CustomFieldsService, type CustomFieldActor } from './custom-fields.service';
export { CustomFieldValuesService } from './custom-field-values.service';
export type { CustomFieldResource } from './custom-field-value.repository';
export type {
	CustomFieldsEventMap,
	CustomFieldUpdatedField,
} from './custom-fields-events';
