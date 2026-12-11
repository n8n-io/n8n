import { Args } from '@oclif/core';

import { directionArg, toDirection } from './direction';
import { applyDependencyLines, promoteDependencyLines } from './missing-dependencies';
import { BaseCommand } from '../../base-command';
import type { PromotionPreview } from '../../client';

/** The table cuts long cells, so it names a few workflows and counts the rest. */
const MAX_LISTED_WORKFLOWS = 3;

export default class PromotionEnvironmentListChanges extends BaseCommand {
	static override description =
		'Preview what Promote or Apply changes in a project: its projects, folders, workflows, credentials, data tables, variables and tags. The table lists each changed resource with its ID, so you can select it. Select workflows with --workflow, folders with --folder and credentials with --credential. Data tables and variables come with the workflows in USEDBY. A credential also shows the workflows that use it. After the table, the command lists the missing dependencies of the workflows by group, and for Promote the warnings. It names the project of a dependency only in the group "In another project". Use --json for the full preview, including the revision for --expected-preview-revision.';

	static override examples = [
		'<%= config.bin %> promotion-environment list-changes proj-abc promote',
		'<%= config.bin %> promotion-environment list-changes proj-abc apply --json',
	];

	static override args = {
		projectId: Args.string({ description: 'Project ID', required: true }),
		direction: directionArg,
	};

	static override flags = {
		...BaseCommand.baseFlags,
	};

	async run() {
		const { args, flags } = await this.parse(PromotionEnvironmentListChanges);
		await this.execute(async () => {
			const direction = toDirection(args.direction);
			const preview = await this.getClient(flags).listProjectPromotionChanges(
				args.projectId,
				direction,
			);
			if (this.isJsonMode(flags)) {
				this.output(preview, flags);
				return;
			}
			if (preview.blocker && !flags.quiet) {
				this.logToStderr(
					`The changes of this project are in an open review (${preview.blocker.reviewId}), so none are listed. You can promote again when the review is merged or closed.`,
				);
			}
			this.output(changedRows(preview), flags, {
				columns: ['type', 'id', 'name', 'change', 'folder', 'usedBy', 'selectable'],
			});
			const dependencies =
				direction === 'promote'
					? promoteDependencyLines(preview.missingDependencies, preview.warnings)
					: applyDependencyLines(preview.check?.missingDependencies);
			// On stderr, so stdout holds only the table or the IDs.
			if (dependencies.length > 0 && !flags.quiet) {
				this.logToStderr(['', ...dependencies].join('\n'));
			}
		});
	}
}

/** One row for each changed resource. Unchanged resources only give context, so they stay in --json. */
export function changedRows({ resources, dependencies }: PromotionPreview) {
	const byKey = new Map(resources.map((resource) => [resource.key, resource]));
	// Until data tables and variables can be selected (LIGO-1390), users send them by selecting a
	// workflow that carries them. Remove the column when they become selectable.
	const usedBy = new Map<string, string[]>();
	for (const { workflowKey, resourceKey, included } of dependencies) {
		const workflow = byKey.get(workflowKey);
		if (!included || !workflow) continue;
		usedBy.set(resourceKey, [...(usedBy.get(resourceKey) ?? []), workflow.id]);
	}
	return resources
		.filter(({ change }) => change !== 'unchanged')
		.map(({ key, type, id, name, change, parentKey, selectable }) => {
			const parent = parentKey === null ? undefined : byKey.get(parentKey);
			return {
				type,
				id,
				name,
				change,
				project: projectOf(parentKey, byKey),
				folder: parent?.type === 'folder' ? parent.name : undefined,
				usedBy: listIds(usedBy.get(key) ?? []),
				selectable,
			};
		});
}

/** The name of the project that holds the resource, through any number of folders. */
function projectOf(
	parentKey: string | null,
	byKey: Map<string, PromotionPreview['resources'][number]>,
): string | undefined {
	let parent = parentKey === null ? undefined : byKey.get(parentKey);
	while (parent && parent.type !== 'project') {
		parent = parent.parentKey === null ? undefined : byKey.get(parent.parentKey);
	}
	return parent?.name;
}

function listIds(ids: string[]): string | undefined {
	if (ids.length === 0) return undefined;
	const listed = ids.slice(0, MAX_LISTED_WORKFLOWS).join(', ');
	const more = ids.length - MAX_LISTED_WORKFLOWS;
	return more > 0 ? `${listed} (+${more} more)` : listed;
}
