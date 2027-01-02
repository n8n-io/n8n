import { Args } from '@oclif/core';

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
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentApply extends PromotionApplyCommand {
	static override description =
		'Apply the latest package from Git to this instance\n\n' +
		'Apply can remove workflows and folders missing from the branch. Project deletions block Apply until you run apply-continue with --confirm-destructive-changes. Projects with their own Apply environment are excluded. Workflows and folders can move only within a project.\n\n' +
		'Use --expected-environment-id, --expected-branch, and --expected-commit-sha together to apply only the reviewed commit. Add --expected-preview-revision to check for local changes.\n\n' +
		'Exit 3 means the source or preview changed. Exit 4 means the import is blocked. Resolve the issues and run apply-continue.';

	static override examples = [
		'<%= config.bin %> promotion-environment apply env-1',
		'<%= config.bin %> promotion-environment apply env-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha>',
		'<%= config.bin %> promotion-environment apply env-1 --expected-environment-id=env-1 --expected-branch=main --expected-commit-sha=<full sha> --expected-preview-revision=<revision>',
	];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
		...expectedSourceFlags({ required: false }),
		...expectedPreviewRevisionFlag('apply'),
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentApply);
		await this.execute(async () => {
			const result = await this.getClient(flags).applyPackage(
				args.id,
				toExpectedSource(flags),
				flags.expectedPreviewRevision,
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
