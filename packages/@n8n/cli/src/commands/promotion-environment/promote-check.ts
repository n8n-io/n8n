import { Args } from '@oclif/core';

import { shellQuote } from './apply-command';
import { promoteDependencyLines } from './missing-dependencies';
import { promoteConfirmCommand } from './promote-command';
import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentPromoteCheck extends BaseCommand {
	static override description =
		'Check for missing dependencies before promoting team projects\n\n' +
		'Review credentials, sub-workflows, and error workflows that would be missing from the branch. Warnings require no confirmation. If dependencies are missing, the output includes a command to confirm the list you reviewed.\n\n' +
		"This check makes no changes. Missing dependencies don't change the exit code. Use --json for the full check.";

	static override examples = [
		'<%= config.bin %> promotion-environment promote-check env-1',
		'<%= config.bin %> promotion-environment promote-check env-1 --json',
	];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentPromoteCheck);
		await this.execute(async () => {
			const check = await this.getClient(flags).getPromoteCheck(args.id);
			if (this.isJsonMode(flags)) {
				this.output(check, flags);
				return;
			}
			if (flags.quiet) return;
			const dependencies = promoteDependencyLines(check.missingDependencies, check.warnings);
			const confirmation =
				check.missingDependencies.length > 0
					? [
							'',
							'The Promote needs --confirm-missing-dependencies. To confirm exactly this list, run:',
							`  ${promoteConfirmCommand(`promote ${shellQuote(args.id)}`, { expectedPreviewRevision: check.revision })}`,
						]
					: [];
			this.log(
				dependencies.length > 0
					? [...dependencies, ...confirmation].join('\n')
					: 'No missing dependencies and no warnings.',
			);
		});
	}
}
