import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentConnect extends BaseCommand {
	static override description =
		'Clone the configured branch on this instance\n\n' +
		'This step is optional and safe to repeat. Other commands connect automatically.';

	static override examples = ['<%= config.bin %> promotion-environment connect env-1'];

	static override args = { id: Args.string({ description: 'Environment ID', required: true }) };

	static override flags = { ...BaseCommand.baseFlags };

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentConnect);
		await this.execute(async () => {
			this.output(await this.getClient(flags).connectPromotionCheckout(args.id), flags);
		});
	}
}
