import { Args } from '@oclif/core';

import { BaseCommand } from '../../base-command';

export default class PromotionEnvironmentAddProject extends BaseCommand {
	static override description =
		'Link a team project to a project-scoped promotion environment. A project can have one environment for each direction. A new link needs an environment without a linked project. A direction without a project environment uses the default environment. A link to an Apply environment reads its repository: the repository must hold this project and no other project. An Apply link writes nothing to Git. A link to a Promote environment first removes the project from the repository of the default Promote environment, when that repository holds the project: n8n commits the removal to the base branch and pushes it. The provider credentials need push access to the base branch of the default Promote environment. When the Git host refuses the push, for example on a protected branch or through a server hook, n8n still links the project and prints a warning: the repository of the default Promote environment still holds the project, and the next Promote of the default environment includes its removal. Other Git errors are those of a `promote`, and nothing is saved. Open promotion reviews of the default Promote environment that hold the project stop the link. Another operation on the environment also stops it.';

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
			if (this.isJsonMode(flags)) {
				this.output(result, flags);
				return;
			}
			const { warnings = [], ...link } = result;
			if (!flags.quiet) {
				for (const warning of warnings) this.logToStderr(`Warning: ${warning.message}`);
			}
			this.output(link, flags);
		});
	}
}
