import { DateTimeColumn, JsonColumn, WithTimestamps } from '@n8n/db';
import { Entity, PrimaryColumn } from '@n8n/typeorm';

import type { HardeningRuleScanResult } from '../../hardening-rule.types';

/** The scan result of a startup hardening rule. A rule with a row never runs again. */
@Entity({ name: 'hardening_rule_state' })
export class HardeningRuleState extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 128 })
	ruleId: string;

	@DateTimeColumn()
	ranAt: Date;

	/** Plain JSON. Read it through the rule's `scanResultSchema`. */
	@JsonColumn()
	scanResult: HardeningRuleScanResult;
}
