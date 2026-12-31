export type CustomFieldOptionResponse = {
	id: string;
	label: string;
	position: number;
};

export type CustomFieldDefinitionResponse = {
	id: string;
	key: string;
	label: string;
	type: 'single-select' | 'multi-select' | 'user';
	required: boolean;
	appliesTo: Array<'workflow' | 'agent'>;
	/** Sorted by `position`. Always empty for the `user` type. */
	options: CustomFieldOptionResponse[];
	createdAt: string;
	updatedAt: string;
};

export type CustomFieldValueRef = { id: string } | { label: string };

export type CustomFieldValuesInput = Record<
	string,
	CustomFieldValueRef | CustomFieldValueRef[] | null
>;

export type CustomFieldOptionValue = { id: string; label: string };

export type CustomFieldUserValue = { id: string; name: string; email: string };

export type CustomFieldValueResponse =
	| { type: 'single-select'; value: CustomFieldOptionValue }
	/** Sorted by option `position`. */
	| { type: 'multi-select'; value: CustomFieldOptionValue[] }
	| { type: 'user'; value: CustomFieldUserValue };

/** Keys without a value are not in the map. */
export type CustomFieldValuesResponse = Record<string, CustomFieldValueResponse>;
