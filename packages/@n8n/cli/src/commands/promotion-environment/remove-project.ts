import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentRemoveProject extends BaseCommand {
	static override description =
		'Unlink a team project from a project-scoped promotion environment. The project then uses the instance environment of that direction. The unlink changes nothing in Git, and the repository of the project environment keeps its last content. n8n refuses the unlink while project environments are off, and when you cannot update the project. A project that is linked to another environment of that direction stops the unlink. Open promotion reviews of a Promote environment that hold the project stop the unlink. Close them first. Another operation on a Promote environment also stops its unlink: try again when it finishes.';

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
			await this.getClient(flags).removeProjectFromPromotionEnvironment(args.id, args.projectId);
			this.succeed(
				`Project ${args.projectId} unlinked from promotion environment ${args.id}.`,
				flags,
				{ id: args.id, projectId: args.projectId, removed: true },
			);
		});
	}
}
