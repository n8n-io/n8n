import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentRemoveProject extends BaseCommand {
	static override description =
		'Unlink a team project from a project-scoped promotion environment. The project then uses the instance environment of that direction. An unlink from a Promote environment first removes the project from the repository of that environment, when its base branch holds the project: n8n commits the removal to the base branch and pushes it, without a promotion branch or an approval. An unlink from an Apply environment changes nothing in Git. Open promotion reviews of the environment that hold the project stop the unlink. Close them first. When the Git host rejects the push, for example on a protected branch, the unlink fails and the link stays. Other Git errors are those of a `promote`. While project environments are off, the unlink is refused. Another operation on the environment also stops the unlink: try again when it finishes. When n8n pushed the commit but did not delete the link, the command says so: run it again.';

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
