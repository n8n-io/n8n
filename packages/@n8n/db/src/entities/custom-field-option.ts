import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from '@n8n/typeorm';

import type { CustomFieldDefinition } from './custom-field-definition';

@Entity({ name: 'custom_field_option' })
@Index('IDX_custom_field_option_definitionId_labelKey', ['definitionId', 'labelKey'], {
	unique: true,
})
@Index('IDX_custom_field_option_id_definitionId', ['id', 'definitionId'], { unique: true })
export class CustomFieldOption {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'int' })
	definitionId: number;

	@ManyToOne('CustomFieldDefinition', 'options', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'definitionId' })
	definition: CustomFieldDefinition;

	@Column({ type: 'varchar', length: 128 })
	label: string;

	/** Lowercase `label`, for a case-insensitive unique label in each definition. */
	@Column({ type: 'varchar', length: 128 })
	labelKey: string;

	@Column({ type: 'int' })
	position: number;
}
