import { Args } from '@oclif/core';

import { changedRows } from './list-changes';
import { applyDependencyLines } from './missing-dependencies';
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentListApplyChanges extends BaseCommand {
	static override description =
		'Preview changes to this instance before applying a package\n\n' +
		'Check for deleted projects and their contents, then review missing dependencies. Projects with their own Apply environment are excluded. Use --json to get the full preview and the revision for --expected-preview-revision.';

	static override examples = [
		'<%= config.bin %> promotion-environment list-apply-changes env-1',
		'<%= config.bin %> promotion-environment list-apply-changes env-1 --json',
	];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentListApplyChanges);
		await this.execute(async () => {
			const preview = await this.getClient(flags).listInstanceApplyChanges(args.id);
			if (this.isJsonMode(flags)) {
				this.output(preview, flags);
				return;
			}
			// A whole-instance Apply takes every change, so no row is selectable.
			this.output(changedRows(preview), flags, {
				columns: ['type', 'id', 'name', 'project', 'change', 'folder', 'usedBy'],
			});
			const dependencies = applyDependencyLines(preview.check.missingDependencies);
			// On stderr, so stdout holds only the table or the IDs.
			if (dependencies.length > 0 && !flags.quiet) {
				this.logToStderr(['', ...dependencies].join('\n'));
			}
		});
	}
}
