import type {
	PromotionDirection,
	PromotionMissingDependency,
	PromotionMissingDependencyReason,
	PromotionResource,
} from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

import { isBlocking, type Blocker } from '../promotionOperation';
import type { ApplyCheckResult } from '../promotions.types';
import { isContainer, type LockedDependency } from '../promotionPreview.tree';

const KEPT_BY_APPLY = new Set<PromotionResource['type']>(['credential', 'variable']);

const MOVED_DETAIL = {
	workflow: {
		existing: 'promotions.preview.blockers.movedWorkflow',
		newProject: 'promotions.preview.blockers.movedWorkflow.newProject',
	},
	folder: {
		existing: 'promotions.preview.blockers.movedFolder',
		newProject: 'promotions.preview.blockers.movedFolder.newProject',
	},
} as const;

/** Why the workflows cannot use a sub-workflow or an error workflow on this instance after an Apply. */
export const WORKFLOW_DETAILS: Partial<Record<PromotionMissingDependencyReason, BaseTextKey>> = {
	'not-on-instance': 'promotions.preview.blockers.workflow.notOnInstance',
	archived: 'promotions.preview.blockers.workflow.archived',
	'caller-policy': 'promotions.preview.blockers.workflow.callerPolicy',
};

/**
 * Apply: why the workflows cannot use a sub-workflow or an error workflow of "Outside your
 * access". The user cannot change the workflow, so no text asks the user to.
 */
const OUTSIDE_WORKFLOW_DETAILS: Partial<Record<PromotionMissingDependencyReason, BaseTextKey>> = {
	'not-on-instance': 'promotions.preview.blockers.workflow.notOnInstance',
	archived: 'promotions.preview.blockers.workflow.archived.noAccess',
	'caller-policy': 'promotions.preview.blockers.workflow.callerPolicy.noAccess',
};

const isOutsideAccess = ({ group }: PromotionMissingDependency) => group === 'outside-access';

export function usePromotionPreviewLabels() {
	const i18n = useI18n();

	function changeLabel(
		resource: PromotionResource,
		direction: PromotionDirection,
	): string | undefined {
		switch (resource.change) {
			case 'added':
				return direction === 'apply' && KEPT_BY_APPLY.has(resource.type)
					? i18n.baseText('promotions.preview.side.notOnInstance')
					: i18n.baseText('promotions.preview.change.added');
			case 'archived':
				return i18n.baseText('promotions.preview.change.archived');
			case 'deleted':
				return i18n.baseText('promotions.preview.change.deleted');
			case 'modified':
				if (resource.previousParentKey !== undefined) {
					return i18n.baseText('promotions.preview.change.moved');
				}
				if (resource.previousId !== undefined) {
					return i18n.baseText('promotions.preview.change.linked');
				}
				if (resource.previousName !== undefined) {
					return i18n.baseText('promotions.preview.change.renamed');
				}
				return i18n.baseText('promotions.preview.change.modified');
			case 'unchanged':
				return undefined;
		}
	}

	function blockerMessage(
		resource: PromotionResource,
		blockers: readonly Blocker[] = [],
		missing: readonly PromotionMissingDependency[] = [],
	): string | undefined {
		const blocking = blockers.filter(isBlocking);
		if (blocking.length === 0) return undefined;
		if (resource.type === 'workflow') {
			if (resource.movedToProject) {
				return i18n.baseText('promotions.preview.marker.movedOut', {
					interpolate: {
						project:
							resource.movedToProject.name ?? i18n.baseText('promotions.preview.personalProject'),
					},
				});
			}
			if (resource.movedFromProject) {
				return i18n.baseText('promotions.preview.marker.movedIn', {
					interpolate: { project: resource.movedFromProject.name },
				});
			}
			const needsAction = i18n.baseText('promotions.preview.marker.workflow', {
				adjustToNumber: blocking.length,
				interpolate: { count: String(blocking.length) },
			});
			const outside = missing.filter((entry) => !entry.blocking && isOutsideAccess(entry)).length;
			return outside > 0
				? `${needsAction} ${i18n.baseText('promotions.preview.marker.outsideAlso', {
						adjustToNumber: outside,
						interpolate: { count: String(outside) },
					})}`
				: needsAction;
		}
		const [first] = blocking;
		if (first.kind === 'moved' && resource.type === 'folder') {
			return i18n.baseText('promotions.preview.marker.movedFolder');
		}
		// A credential that no workflow uses lists its own key, which is not a workflow.
		const count = new Set(
			blocking
				.flatMap(({ workflowKeys }) => workflowKeys)
				.filter((key) => resource.type !== 'credential' || key !== resource.key),
		).size;
		const options = { adjustToNumber: count, interpolate: { count: String(count) } };
		// In both cases the credential exists, and the project cannot use it.
		if (first.kind === 'access' || first.kind === 'outside') {
			return i18n.baseText('promotions.preview.marker.access', options);
		}
		if (first.kind === 'missing' && resource.type === 'credential' && count === 0) {
			return i18n.baseText('promotions.preview.marker.missingCredentialUnused');
		}
		if (first.kind === 'missing' && resource.type === 'credential') {
			return i18n.baseText('promotions.preview.marker.missingCredential', options);
		}
		if (first.kind === 'missing' && resource.type === 'variable') {
			return i18n.baseText('promotions.preview.marker.missingVariable', options);
		}
		return i18n.baseText('promotions.preview.marker.conflict', options);
	}

	function missingDependencyMarker(
		dependencies: readonly PromotionMissingDependency[],
		direction: PromotionDirection,
	): string {
		const options = {
			adjustToNumber: dependencies.length,
			interpolate: { count: String(dependencies.length) },
		};
		if (
			dependencies.every(
				(entry) =>
					isOutsideAccess(entry) ||
					(direction === 'promote' && entry.group === 'personal' && !entry.accessible),
			)
		) {
			return i18n.baseText(`promotions.preview.marker.outside.${direction}`, options);
		}
		if (direction === 'promote') {
			return i18n.baseText('promotions.preview.marker.notIncluded', options);
		}
		return i18n.baseText(
			dependencies.every(({ reason }) => reason === 'not-on-branch')
				? 'promotions.preview.marker.notOnBranch'
				: 'promotions.preview.marker.notUsable',
			options,
		);
	}

	function selectLabel(resource: PromotionResource): string {
		const interpolate = { name: resource.name };
		return isContainer(resource)
			? i18n.baseText('promotions.preview.selectContainer', { interpolate })
			: i18n.baseText('promotions.preview.select', { interpolate });
	}

	function moveDetail(
		type: keyof typeof MOVED_DETAIL,
		move: ApplyCheckResult['movedWorkflows'][number],
	): string {
		return i18n.baseText(MOVED_DETAIL[type][move.projectExists ? 'existing' : 'newProject'], {
			interpolate: {
				project: move.project.name,
				instanceProject:
					move.instanceProject.name ?? i18n.baseText('promotions.preview.personalProject'),
			},
		});
	}

	/** Apply: why the workflows cannot use a dependency outside the access of the user. */
	function outsideDetailOnApply({
		kind,
		reason,
	}: Pick<PromotionMissingDependency, 'kind' | 'reason'>): string | undefined {
		// The credential is on this instance.
		if (reason === 'not-shared' || reason === 'incompatible-usage-scope') {
			return i18n.baseText('promotions.preview.blockers.credential.notUsable');
		}
		// The data table does not exist where the workflows look for it.
		if (kind === 'dataTable') {
			return i18n.baseText('promotions.preview.blockers.dataTable.notFound');
		}
		const detail = kind === 'workflow' ? OUTSIDE_WORKFLOW_DETAILS[reason] : undefined;
		return detail && i18n.baseText(detail);
	}

	/** Why users cannot select a locked row, on the lock of the row. */
	function lockedReason(dependency: LockedDependency, direction: PromotionDirection): string {
		const { kind, group, reason, accessible, project } = dependency;
		const type = i18n.baseText(`promotions.preview.blockers.type.${kind}`).toLowerCase();
		if (direction === 'apply') {
			// The same text as the row of the dependency on the Issues tab.
			const ownDetail =
				kind === 'workflow' && group === 'needs-action' ? WORKFLOW_DETAILS[reason] : undefined;
			if (ownDetail) return i18n.baseText(ownDetail);
			return (
				outsideDetailOnApply(dependency) ??
				i18n.baseText('promotions.preview.blockers.disabled.outside.apply', {
					interpolate: { type },
				})
			);
		}
		let key: BaseTextKey = 'promotions.preview.blockers.disabled.outside.promote';
		if (group === 'personal') {
			key = accessible
				? 'promotions.preview.blockers.disabled.personal'
				: 'promotions.preview.blockers.disabled.personal.noAccess';
		} else if (group === 'other-project') {
			key = project
				? 'promotions.preview.blockers.disabled.otherProject.named'
				: 'promotions.preview.blockers.disabled.otherProject';
		}
		return i18n.baseText(key, { interpolate: { type, project: project?.name ?? '' } });
	}

	return {
		changeLabel,
		blockerMessage,
		missingDependencyMarker,
		selectLabel,
		moveDetail,
		outsideDetailOnApply,
		lockedReason,
	};
}
