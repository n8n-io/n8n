import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentAddProject extends BaseCommand {
	static override description =
		'Link a team project to a project-scoped promotion environment. A project can have one environment for each direction. A new link needs an environment without a linked project. Links that existed before this rule stay. A direction without a project environment uses the instance environment. A link to an Apply environment reads its repository: the repository must hold this project and no other project. An Apply link writes nothing to Git. A link to a Promote environment first removes the project from the repository of the instance Promote environment, when that repository holds the project: n8n commits the removal to the base branch and pushes it. The provider credentials need push access to the base branch of the instance Promote environment. When the Git host rejects the push, for example on a protected branch, the link fails and nothing is saved. Other Git errors are those of a `promote`.';

	static override examples = ['<%= config.bin %> promotion-environment add-project env-1 proj-abc'];

	static override args = {
		id: Args.string({ description: 'Environment ID', required: true }),
		projectId: Args.string({ description: 'Project ID', required: true }),
	};

	static override flags = { ...BaseCommand.baseFlags };

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentAddProject);
		await this.execute(async () => {
			const link = await this.getClient(flags).addProjectToPromotionEnvironment(
				args.id,
				args.projectId,
			);
			this.output(link, flags);
		});
	}
}
