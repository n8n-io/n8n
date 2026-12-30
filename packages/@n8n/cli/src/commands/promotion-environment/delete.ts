import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentDelete extends BaseCommand {
	static override description =
		'Delete a promotion environment, its project links, and its local checkout\n\n' +
		'n8n also deletes the provider and its credentials if no other environment uses it.\n\n' +
		'For Promote, close open reviews for the linked project first. n8n pushes a commit that removes the project from the base branch. If the host rejects the push, n8n still deletes the environment. Check the warning and remove any remaining files manually.';

	static override examples = ['<%= config.bin %> promotion-environment delete env-1'];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = { ...BaseCommand.baseFlags };

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentDelete);
		await this.execute(async () => {
			const result = await this.getClient(flags).deletePromotionEnvironment(args.id);
			const warnings = this.printWarnings(result?.warnings, flags);
			this.succeed(`Promotion environment ${args.id} deleted.`, flags, {
				id: args.id,
				deleted: true,
				...warnings,
			});
		});
	}
}
