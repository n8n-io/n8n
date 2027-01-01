import { Args, Flags } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionProviderListRepositories extends BaseCommand {
	static override description =
		'List GitLab repositories where the token owner has at least the Developer role\n\n' +
		'Use remoteUrl to configure a promotion environment.';

	static override examples = [
		'<%= config.bin %> promotion-provider list-repositories prov-1',
		'<%= config.bin %> promotion-provider list-repositories prov-1 --search=flows --limit=10',
	];

	static override args = { id: Args.string({ description: 'Provider ID', required: true }) };

	static override flags = {
		...BaseCommand.baseFlags,
		search: Flags.string({ description: 'Filter by repository name or namespace' }),
		limit: Flags.integer({ description: 'Maximum number of results' }),
	};

	async run() {
		const { args, flags } = await this.parse(PromotionProviderListRepositories);
		await this.execute(async () => {
			const data = await this.getClient(flags).listPromotionProviderRepositories(
				args.id,
				flags.search,
				flags.limit,
			);
			this.output(data, flags, {
				columns: ['id', 'name', 'fullPath', 'remoteUrl', 'defaultBranch'],
			});
		});
	}
}
