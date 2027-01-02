import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentAddProject extends BaseCommand {
	static override description =
		'Link a team project to a promotion environment\n\n' +
		'Use an unlinked project environment. Each project can have one per direction. An Apply branch must contain only this project.\n\n' +
		'For Promote, close any open reviews for this project first. n8n removes the project from the default repository with a direct push to the base branch. If the host rejects the push, n8n saves the link and warns you. The next default promotion includes the removal.';

	static override examples = ['<%= config.bin %> promotion-environment add-project env-1 proj-abc'];

	static override args = {
		id: Args.string({ description: 'Environment ID', required: true }),
		projectId: Args.string({ description: 'Project ID', required: true }),
	};

	static override flags = { ...BaseCommand.baseFlags };

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentAddProject);
		await this.execute(async () => {
			const result = await this.getClient(flags).addProjectToPromotionEnvironment(
				args.id,
				args.projectId,
			);
			const { warnings, ...link } = result;
			this.printWarnings(warnings, flags);
			this.output(this.isJsonMode(flags) ? result : link, flags);
		});
	}
}
