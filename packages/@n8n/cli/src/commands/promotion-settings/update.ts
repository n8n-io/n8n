import { Flags } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionSettingsUpdate extends BaseCommand {
	static override description = 'Update whether every promote needs a review';

	static override examples = [
		'<%= config.bin %> promotion-settings update --require-approval=alwaysRequired',
	];

	static override flags = {
		...BaseCommand.baseFlags,
		'require-approval': Flags.string({
			description:
				'Whether every promote needs a review. alwaysRequired pushes every promote to a new branch, and a gitlab provider also opens a merge request.',
			options: ['whenConfigured', 'alwaysRequired'],
		}),
	};

	async run() {
		const { flags } = await this.parse(PromotionSettingsUpdate);
		const changes = {
			requireApproval: flags['require-approval'],
		};
		if (Object.values(changes).every((value) => value === undefined)) {
			this.error('Pass at least one of --require-approval');
		}
		await this.execute(async () => {
			// The API keeps the value of a setting that the request leaves out.
			this.output(await this.getClient(flags).updatePromotionSettings(changes), flags);
		});
	}
}
