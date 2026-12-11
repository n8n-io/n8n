import { DateTimeColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, PrimaryColumn } from '@n8n/typeorm';

/** `resolved`: no workflow needs the rule's node. `kept`: some workflows still use it. */
export type SecurityRuleDecision = 'resolved' | 'kept';

/** The decision of a startup security rule. A rule with a row never runs again. */
@Entity({ name: 'security_rule_state' })
export class SecurityRuleState extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 128 })
	ruleId: string;

	@DateTimeColumn()
	ranAt: Date;

	@Column({ type: 'varchar', length: 16 })
	decision: SecurityRuleDecision;
}
