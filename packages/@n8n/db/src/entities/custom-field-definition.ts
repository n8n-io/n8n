import { Column, Entity, Index, OneToMany, PrimaryGeneratedColumn } from '@n8n/typeorm';

import { JsonColumn, WithTimestamps } from './abstract-entity';
import type { CustomFieldOption } from './custom-field-option';

export const customFieldTypes = ['single-select', 'multi-select', 'user'] as const;

export type CustomFieldType = (typeof customFieldTypes)[number];

export const customFieldResourceTypes = ['workflow', 'agent'] as const;

export type CustomFieldResourceType = (typeof customFieldResourceTypes)[number];

@Entity({ name: 'custom_field_definition' })
@Index('IDX_custom_field_definition_key', ['key'], { unique: true })
@Index('IDX_custom_field_definition_id_type', ['id', 'type'], { unique: true })
export class CustomFieldDefinition extends WithTimestamps {
	@PrimaryGeneratedColumn()
	id: number;

	/** Lowercase and immutable. */
	@Column({ type: 'varchar', length: 64 })
	key: string;

	@Column({ type: 'varchar', length: 128 })
	label: string;

	/** Value rows reference this type and the definition ID. */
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
