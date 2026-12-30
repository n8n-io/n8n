import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentRemoveProject extends BaseCommand {
	static override description =
		'Unlink a team project from a project-scoped promotion environment. The project then uses the default environment of that direction. For a Promote environment, n8n first removes the project from the base branch of its repository with a commit, when the repository holds the project. The provider credentials need push access to that base branch. When the Git host rejects the push, for example on a protected branch, n8n still unlinks the project and prints a warning: the files of the project are still in the repository, so remove them by hand if needed. Other Git errors stop the unlink, and nothing changes. An unlink from an Apply environment changes nothing in Git. n8n refuses the unlink while project environments are off, and when you cannot update the project. A project that is linked to another environment of that direction stops the unlink. Open promotion reviews of a Promote environment that hold the project stop the unlink. Close them first. Another operation on a Promote environment also stops its unlink: try again when it finishes.';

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
