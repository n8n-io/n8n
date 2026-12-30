import type { CustomFieldValuesInput } from '@n8n/api-types';

import type {
	PackageCustomFieldRequirement,
	PackageRequirementConsumer,
} from '../../spec/requirements.schema';

/** Values by key, as option labels or user emails. */
export type PackageCustomFieldValues = Record<string, string[]>;

export type CustomFieldResourceKind = PackageRequirementConsumer['kind'];

/** One resource that uses a key with values. Option labels only, user emails stay out. */
export interface CustomFieldUsage {
	key: string;
	labels: string[];
	consumer: PackageRequirementConsumer;
}

export type CustomFieldDropReason =
	| 'missing-definition'
	| 'type-mismatch'
	| 'not-applicable'
	| 'unknown-user'
	| 'definition-limit'
	| 'invalid-label';

export interface DroppedCustomFieldValue {
	kind: CustomFieldResourceKind;
	sourceId: string;
	key: string;
	values: string[];
	reason: CustomFieldDropReason;
}

export interface ImportCustomFieldSummary {
	created: string[];
	dropped: DroppedCustomFieldValue[];
}

export interface CustomFieldValueSource {
	kind: CustomFieldResourceKind;
	sourceId: string;
	customFields?: PackageCustomFieldValues;
}

export interface CustomFieldValueWrite {
	kind: CustomFieldResourceKind;
	sourceId: string;
	key: string;
	values: string[];
	input: CustomFieldValuesInput[string];
}

export interface CustomFieldImportPlan {
	/** False when the feature is off. The import then ignores every value. */
	enabled: boolean;
	creations: PackageCustomFieldRequirement[];
	/** Option labels to add, by definition key. */
	options: Map<string, string[]>;
	writes: CustomFieldValueWrite[];
	dropped: DroppedCustomFieldValue[];
}
