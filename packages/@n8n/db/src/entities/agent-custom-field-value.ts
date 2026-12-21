import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn } from '@n8n/typeorm';

import type { CustomFieldDefinition, CustomFieldType } from './custom-field-definition';
import type { CustomFieldOption } from './custom-field-option';
import type { User } from './user';

/** Exactly one of `optionId` and `userId` is set. A check constraint enforces this. */
@Entity({ name: 'agent_custom_field_value' })
@Index('IDX_agent_field_value_def_option_resource', ['definitionId', 'optionId', 'agentId'], {
	unique: true,
	where: '"optionId" IS NOT NULL',
})
@Index('IDX_agent_field_value_definitionId', ['definitionId'])
@Index('IDX_agent_field_value_single_value_resource', ['definitionId', 'agentId'], {
	unique: true,
	where: '"definitionType" <> \'multi-select\'',
})
@Index('IDX_agent_field_value_optionId', ['optionId'])
@Index('IDX_agent_field_value_userId', ['userId'])
@Index('IDX_agent_field_value_agentId', ['agentId'])
export class AgentCustomFieldValue {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'int' })
	definitionId: number;

	@Column({ type: 'varchar', length: 32 })
	definitionType: CustomFieldType;

	@ManyToOne('CustomFieldDefinition', { onDelete: 'CASCADE' })
	@JoinColumn([
		{ name: 'definitionId', referencedColumnName: 'id' },
		{ name: 'definitionType', referencedColumnName: 'type' },
	])
	definition: CustomFieldDefinition;

	/**
	 * Plain column, no relation to the `Agent` entity: `Agent` lives in
	 * `packages/cli`, and a cross-package relation target breaks `@n8n/db`-only
	 * test data sources. The migration adds the foreign key to `agents(id)`.
	 */
	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'int', nullable: true })
	optionId: number | null;

	@ManyToOne('CustomFieldOption', { onDelete: 'CASCADE', nullable: true })
	@JoinColumn([
		{ name: 'optionId', referencedColumnName: 'id' },
		{ name: 'definitionId', referencedColumnName: 'definitionId' },
	])
	option: CustomFieldOption | null;

	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	@ManyToOne('User', { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'userId' })
	user: User | null;
}
