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
