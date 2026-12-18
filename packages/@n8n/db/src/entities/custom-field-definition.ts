import { Column, Entity, Index, OneToMany } from '@n8n/typeorm';

import { JsonColumn, WithTimestampsAndStringId } from './abstract-entity';
import type { CustomFieldOption } from './custom-field-option';

export const customFieldTypes = ['single-select', 'multi-select', 'user'] as const;

export type CustomFieldType = (typeof customFieldTypes)[number];

export const customFieldResourceTypes = ['workflow', 'agent'] as const;

export type CustomFieldResourceType = (typeof customFieldResourceTypes)[number];

@Entity({ name: 'custom_field_definition' })
@Index('IDX_custom_field_definition_key', ['key'], { unique: true })
export class CustomFieldDefinition extends WithTimestampsAndStringId {
	/** Lowercase and immutable. */
	@Column({ type: 'varchar', length: 64 })
	key: string;

	@Column({ type: 'varchar', length: 128 })
	label: string;

	/** Immutable, because `singleValueKey` on the value rows depends on it. */
	@Column({ type: 'varchar', length: 32 })
	type: CustomFieldType;

	@Column({ type: 'boolean', default: false })
	required: boolean;

	/** Never empty. */
	@JsonColumn()
	appliesTo: CustomFieldResourceType[];

	@OneToMany('CustomFieldOption', 'definition')
	options: CustomFieldOption[];
}
