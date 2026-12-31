import { Flags } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionSettingsUpdate extends BaseCommand {
	static override description =
		'Set when GitLab promotions need approval\n\n' +
		'This setting applies only when reviews are on. Generic Git always pushes to the base branch.';

	static override examples = [
		'<%= config.bin %> promotion-settings update --require-approval=alwaysRequired',
	];

	static override flags = {
		...BaseCommand.baseFlags,
		'require-approval': Flags.string({
			description:
				"Open a merge request for every promotion (alwaysRequired) or follow each environment's setting (whenConfigured, default).",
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
