import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentDelete extends BaseCommand {
	static override description =
		'Delete a promotion environment with its project links and local checkout. Also deletes its provider, unless another environment uses it. For a Promote environment with a linked project, n8n first removes the project from the base branch of its repository with a commit, when the repository holds the project. The provider credentials need push access to that base branch. When the Git host rejects the push, for example on a protected branch, n8n still deletes the environment and prints a warning: the files of the project are still in the repository, so remove them by hand if needed. Other Git errors stop the delete, and nothing changes. Open promotion reviews of a Promote environment that hold a linked project stop the delete.';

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
