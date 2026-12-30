import { Args, Flags } from '@oclif/core';

import {
	PromotionApplyCommand,
	environmentContinueCommand,
	environmentPreviewCommand,
} from './apply-command';
import {
	expectedPreviewRevisionFlag,
	expectedSourceFlags,
	toExpectedSource,
} from './expected-source';
import { confirmMissingDependenciesFlag } from './missing-dependencies';
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentApplyContinue extends PromotionApplyCommand {
	static override description =
		'Continue a blocked instance Apply\n\n' +
		'Resolve the reported issues, then use the environment ID, branch, and commit SHA from the blocked result. Use --expected-preview-revision to confirm only the changes you reviewed.\n\n' +
		'Exit 3 means the source or preview changed. Exit 4 means issues or confirmations remain. In either case, n8n imports nothing.';

	static override examples = [
		'<%= config.bin %> promotion-environment apply-continue env-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha>',
		'<%= config.bin %> promotion-environment apply-continue env-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha> --expected-preview-revision=<revision> --confirm-destructive-changes',
		'<%= config.bin %> promotion-environment apply-continue env-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha> --confirm-missing-dependencies',
	];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
		...expectedSourceFlags({ required: true }),
		...expectedPreviewRevisionFlag('apply'),
		confirmDestructiveChanges: Flags.boolean({
			description:
				'Delete team projects missing from the branch and all their contents. Projects with their own Apply environment are excluded. Without --expected-preview-revision, this can include projects created since your review. Also allow column removals and type changes. Both delete all values in those columns.',
			aliases: ['confirm-destructive-changes'],
		}),
		...confirmMissingDependenciesFlag('Apply'),
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentApplyContinue);
		const expectedSource = toExpectedSource(flags);
		// oclif enforces the required flags, so this only narrows the type.
		if (!expectedSource) this.error('Pass all three --expected-* flags');
		await this.execute(async () => {
			const result = await this.getClient(flags).continueApplyPackage(
				args.id,
				expectedSource,
				flags.confirmDestructiveChanges,
				flags.expectedPreviewRevision,
				flags.confirmMissingDependencies,
			);
			this.reportApplyResult(
				result,
				flags,
				environmentContinueCommand(args.id),
				environmentPreviewCommand(args.id),
			);
		});
	}
}
