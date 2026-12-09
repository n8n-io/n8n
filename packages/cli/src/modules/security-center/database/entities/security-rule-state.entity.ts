import { DateTimeColumn, WithTimestamps } from '@n8n/db';
import type { User } from '@n8n/db';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn, type Relation } from '@n8n/typeorm';

/** `resolved`: the startup run found nothing to fix. `kept`: the item needs a fix. */
export type SecurityRuleDecision = 'resolved' | 'kept';

/** `resolved`: an owner ran the fix. */
export type SecurityRuleOverride = 'resolved';

/** The decision of a Security Center startup rule. A rule with a row never runs again. */
@Entity({ name: 'security_rule_state' })
export class SecurityRuleState extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 128 })
	ruleId: string;

	@DateTimeColumn()
	ranAt: Date;

	/** When a scan last replaced the affected workflows: the startup run or a refresh. */
	@DateTimeColumn()
	scannedAt: Date;

	@Column({ type: 'varchar', length: 16 })
	decision: SecurityRuleDecision;

	@Column({ type: 'varchar', length: 16, nullable: true })
	override: SecurityRuleOverride | null;

	@Column({ type: 'uuid', nullable: true })
	overriddenById: string | null;

	@ManyToOne('User', { onDelete: 'SET NULL', nullable: true })
	@JoinColumn({ name: 'overriddenById' })
	overriddenBy: Relation<User> | null;

	@DateTimeColumn({ nullable: true })
	overriddenAt: Date | null;
}
