import { Flags } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionSettingsUpdate extends BaseCommand {
	static override description =
		'Update whether every GitLab promote needs a review. GitLab opens a merge request only when reviews are on. Generic Git always pushes to the base branch.';

	static override examples = [
		'<%= config.bin %> promotion-settings update --require-approval=alwaysRequired',
	];

	static override flags = {
		...BaseCommand.baseFlags,
		'require-approval': Flags.string({
			description:
				'When reviews are on, GitLab opens a merge request for every promote (alwaysRequired) or only for environments with createBranchOnPromotion on (whenConfigured, default). Generic Git always pushes to the base branch.',
			options: ['whenConfigured', 'alwaysRequired'],
		}),
	};

	async run() {
		const { flags } = await this.parse(PromotionSettingsUpdate);
		const changes = {
			requireApproval: flags['require-approval'],
		};
		if (Object.values(changes).every((value) => value === undefined)) {
			this.error('Pass --require-approval');
		}
		await this.execute(async () => {
			// The API keeps the value of a setting that the request leaves out.
			this.output(await this.getClient(flags).updatePromotionSettings(changes), flags);
		});
	}
}
