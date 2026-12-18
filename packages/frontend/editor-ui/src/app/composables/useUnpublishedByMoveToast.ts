import { h } from 'vue';
import { useRouter } from 'vue-router';
import type { FolderTransferResult, WorkflowTransferResult } from '@n8n/api-types';
import { N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { VIEWS } from '@n8n/frontend-constants/views';
import { PolicyViolationList } from '@n8n/frontend-module-type-availability-policies';
import RepublishFailureList from '@/app/components/RepublishFailureList.vue';
import { usePolicyViolationLabels } from '@/app/composables/usePolicyViolationLabels';
import { SUBMIT_FOR_REVIEW_ROUTE_ACTION } from '@/features/workflow-reviews/constants';

/**
 * Tells that a move unpublished workflows, and why: a destination policy, a required review,
 * or a failed republish. A required review gets a success toast that replaces the move toast,
 * so each function returns whether the caller must skip its own move toast.
 */
export function useUnpublishedByMoveToast() {
	const i18n = useI18n();
	const toast = useToast();
	const router = useRouter();
	const { labelOf } = usePolicyViolationLabels();

	function showMovedForReview(workflow: { id: string; name: string }, projectName: string) {
		const submitForReview = {
			name: VIEWS.WORKFLOW,
			params: { workflowId: workflow.id },
			query: { action: SUBMIT_FOR_REVIEW_ROUTE_ACTION },
		};
		// The toast mounts outside the app context, where I18nT cannot resolve the i18n instance.
		// Split before the name goes in, so a name that contains `{link}` stays text.
		const [beforeLink, afterLink] = i18n
			.baseText('workflowReviews.transfer.moved.workflow.message', {
				interpolate: { name: '{name}', link: '{link}' },
			})
			.split('{link}')
			.map((part) => part.replace('{name}', () => workflow.name));

		toast.showMessage({
			type: 'success',
			duration: 8000,
			title: i18n.baseText('workflowReviews.transfer.moved.workflow.title', {
				interpolate: { project: projectName },
			}),
			message: h('p', [
				beforeLink,
				h(N8nLink, { href: router.resolve(submitForReview).href, target: '_self' }, () =>
					i18n.baseText('workflowReviews.transfer.moved.workflow.link'),
				),
				afterLink,
			]),
			onClick: (event?: MouseEvent) => {
				if (!(event?.target instanceof Element) || !event.target.closest('a')) return;
				if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // let the browser open a new tab

				event.preventDefault();
				void router.push(submitForReview);
			},
		});
	}

	function showForWorkflow(
		result: WorkflowTransferResult | undefined,
		workflow: { id: string; name: string },
		projectName: string,
	): boolean {
		if (!result) return false;

		if ('reviewRequired' in result) {
			showMovedForReview(workflow, projectName);
			return true;
		}

		let message;
		if ('unpublishReasons' in result) {
			message = h('div', [
				h(
					'p',
					i18n.baseText('typeAvailabilityPolicies.transfer.unpublished.workflow.message', {
						interpolate: { name: workflow.name, project: projectName },
					}),
				),
				h(PolicyViolationList, { violations: result.unpublishReasons, labelOf }),
			]);
		} else {
			message = h(
				'p',
				i18n.baseText('projects.move.republishFailed.workflow.message', {
					interpolate: { name: workflow.name, reason: result.error.message },
				}),
			);
		}

		toast.showMessage({
			type: 'warning',
			duration: 0,
			title: i18n.baseText('typeAvailabilityPolicies.transfer.unpublished.workflow.title'),
			message,
		});
		return false;
	}

	function showForFolder(result: FolderTransferResult | undefined, projectName: string): boolean {
		const unpublished = result?.unpublishedWorkflows ?? [];
		const quote = (workflows: Array<{ name: string }>) =>
			workflows.map(({ name }) => `'${name}'`).join(', ');
		const refused = unpublished.filter((w) => 'unpublishReasons' in w);
		const reviewRequiredCount = unpublished.filter((w) => 'reviewRequired' in w).length;
		const failed = unpublished.flatMap((w) =>
			'error' in w ? [{ id: w.id, name: w.name, reason: w.error.message }] : [],
		);
		// The list drops repeats, so a type blocked in several workflows shows once.
		const violations = unpublished.flatMap((w) =>
			'unpublishReasons' in w ? w.unpublishReasons : [],
		);

		if (reviewRequiredCount > 0) {
			toast.showMessage({
				type: 'success',
				duration: 8000,
				title: i18n.baseText('workflowReviews.transfer.moved.folder.title', {
					interpolate: { project: projectName },
				}),
				message: i18n.baseText('workflowReviews.transfer.moved.folder.message', {
					adjustToNumber: reviewRequiredCount,
					interpolate: { count: reviewRequiredCount },
				}),
			});
		}

		if (refused.length > 0 || failed.length > 0) {
			toast.showMessage({
				type: 'warning',
				duration: 0,
				title: i18n.baseText('typeAvailabilityPolicies.transfer.unpublished.folder.title'),
				// VNodes, not a string: the toast renders strings as HTML, and names are user input.
				message: h('div', [
					refused.length > 0 &&
						h(
							'p',
							i18n.baseText('typeAvailabilityPolicies.transfer.unpublished.folder.message', {
								interpolate: { project: projectName, names: quote(refused) },
							}),
						),
					refused.length > 0 && h(PolicyViolationList, { violations, labelOf }),
					failed.length > 0 && h(RepublishFailureList, { failures: failed }),
				]),
			});
		}
		return reviewRequiredCount > 0;
	}

	return { showForWorkflow, showForFolder };
}
