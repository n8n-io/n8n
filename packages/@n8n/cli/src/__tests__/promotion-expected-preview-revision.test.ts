import { describe, it, expect } from 'vitest';

import PromotionEnvironmentApply from '../commands/promotion-environment/apply';
import PromotionEnvironmentApplyContinue from '../commands/promotion-environment/apply-continue';
import PromotionEnvironmentApplySelection from '../commands/promotion-environment/apply-selection';
import PromotionEnvironmentApplySelectionContinue from '../commands/promotion-environment/apply-selection-continue';

describe('Apply source flag help', () => {
	it.each([
		{ command: PromotionEnvironmentApply, source: 'Apply preview' },
		{ command: PromotionEnvironmentApplySelection, source: 'Apply preview' },
		{ command: PromotionEnvironmentApplyContinue, source: 'blocked Apply result' },
		{ command: PromotionEnvironmentApplySelectionContinue, source: 'blocked Apply result' },
	])('directs $command.name users to the $source', ({ command, source }) => {
		const { expectedEnvironmentId, expectedBranch, expectedCommitSha } = command.flags;
		for (const flag of [expectedEnvironmentId, expectedBranch, expectedCommitSha]) {
			expect(flag.description).toContain(source);
		}
	});
});
