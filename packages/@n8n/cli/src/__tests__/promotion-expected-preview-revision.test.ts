import { describe, it, expect } from 'vitest';

import PromotionEnvironmentApply from '../commands/promotion-environment/apply';
import PromotionEnvironmentApplyContinue from '../commands/promotion-environment/apply-continue';
import PromotionEnvironmentApplySelection from '../commands/promotion-environment/apply-selection';
import PromotionEnvironmentApplySelectionContinue from '../commands/promotion-environment/apply-selection-continue';
import PromotionEnvironmentPromote from '../commands/promotion-environment/promote';
import PromotionEnvironmentPromoteSelection from '../commands/promotion-environment/promote-selection';

const SOURCES = [
	'promote-check <id> --json',
	'list-changes <projectId> promote --json',
	'list-apply-changes <id> --json',
	'list-changes <projectId> apply --json',
];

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

describe('the help of --expected-preview-revision', () => {
	it.each([
		{
			name: 'promote',
			commandClass: PromotionEnvironmentPromote,
			description: 'Revision from `promote-check <id> --json`',
		},
		{
			name: 'promote-selection',
			commandClass: PromotionEnvironmentPromoteSelection,
			description: 'Revision from `list-changes <projectId> promote --json`',
		},
		{
			name: 'apply',
			commandClass: PromotionEnvironmentApply,
			description: 'Revision from `list-apply-changes <id> --json`',
		},
		{
			name: 'apply-continue',
			commandClass: PromotionEnvironmentApplyContinue,
			description: 'Revision from `list-apply-changes <id> --json`',
		},
		{
			name: 'apply-selection',
			commandClass: PromotionEnvironmentApplySelection,
			description: 'Revision from `list-changes <projectId> apply --json`',
		},
		{
			name: 'apply-selection-continue',
			commandClass: PromotionEnvironmentApplySelectionContinue,
			description: 'Revision from `list-changes <projectId> apply --json`',
		},
	])('names only the command that gives the revision of $name', ({ commandClass, description }) => {
		const help = commandClass.flags.expectedPreviewRevision.description;

		expect(help).toBe(description);
		expect(SOURCES.filter((source) => help?.includes(source))).toHaveLength(1);
	});
});
