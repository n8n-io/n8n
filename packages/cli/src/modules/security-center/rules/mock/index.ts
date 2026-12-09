import type { Constructable } from '@n8n/di';

import type { ISecurityStartupRule } from '../../security-rule.types';
import {
	MockFixFailureRule,
	MockInstanceRule,
	MockMigrationRule,
	MockResolvedAutomaticallyRule,
	MockStartupFailureRule,
} from './mock-rules';

/** Rules to try each Security Center path by hand. The module adds them outside production only. */
export const mockStartupRules: Array<Constructable<ISecurityStartupRule>> = [
	MockResolvedAutomaticallyRule,
	MockStartupFailureRule,
	MockFixFailureRule,
	MockMigrationRule,
	MockInstanceRule,
];
