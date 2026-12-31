import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentRemoveProject extends BaseCommand {
	static override description =
		'Unlink a team project and return it to the default environment for this direction\n\n' +
		'You need permission to update the project. Unlinking an Apply environment leaves Git unchanged.\n\n' +
		'For Promote, close open reviews for the project first. n8n pushes a commit that removes the project from the base branch. If the host rejects the push, n8n still unlinks the project. Check the warning and remove any remaining files manually.';

	static override examples = [
		'<%= config.bin %> promotion-environment remove-project env-1 proj-abc',
	];

	static override args = {
		id: Args.string({ description: 'Environment ID', required: true }),
		projectId: Args.string({ description: 'Project ID', required: true }),
	};

	static override flags = { ...BaseCommand.baseFlags };

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentRemoveProject);
		await this.execute(async () => {
			const result = await this.getClient(flags).removeProjectFromPromotionEnvironment(
				args.id,
				args.projectId,
			);
			const warnings = this.printWarnings(result?.warnings, flags);
			this.succeed(
				`Project ${args.projectId} unlinked from promotion environment ${args.id}.`,
				flags,
				{ id: args.id, projectId: args.projectId, removed: true, ...warnings },
			);
		});
	}
}
