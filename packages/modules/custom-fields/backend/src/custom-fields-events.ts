import type { CustomFieldResourceType, CustomFieldType } from '@n8n/db';
import '@n8n/backend-services';

export type CustomFieldUpdatedField = 'label' | 'required' | 'applies_to' | 'options';

/** Ids and enums only, so that no relay sends the key or the labels by mistake. */
type CustomFieldFacets = {
	userId: string;
	definitionId: string;
	type: CustomFieldType;
	appliesTo: CustomFieldResourceType[];
	required: boolean;
	optionCount: number;
};

export interface CustomFieldsEventMap {
	'custom-field-created': CustomFieldFacets;
	/** The facets describe the definition after the change. */
	'custom-field-updated': CustomFieldFacets & {
		changedFields: CustomFieldUpdatedField[];
		optionsAdded: number;
		optionsRenamed: number;
		optionsDeleted: number;
	};
	/** The facets describe the definition before the delete. */
	'custom-field-deleted': CustomFieldFacets;
}

declare module '@n8n/backend-services' {
	interface EventMap extends CustomFieldsEventMap {}
}
