import type { PromotionDirection } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed, ref, type Ref } from 'vue';

/**
 * The text of the empty preview. A created binding can be the last change of an Apply, so the
 * empty preview then says that the Apply is done. The count holds only for the branch commit it
 * was made on.
 */
export function usePromotionAppliedState({
	direction,
	isInstance,
	commitSha,
}: {
	direction: Ref<PromotionDirection>;
	isInstance: Ref<boolean>;
	/** The branch commit of the preview that the page shows. */
	commitSha: Ref<string | null>;
}) {
	const i18n = useI18n();
	const createdBindings = ref(0);
	const bindingsCommitSha = ref<string | null>(null);

	const isApplied = computed(
		() =>
			direction.value === 'apply' &&
			createdBindings.value > 0 &&
			commitSha.value === bindingsCommitSha.value,
	);

	const emptyState = computed(() => {
		if (!isApplied.value) {
			return {
				heading: i18n.baseText(`promotions.preview.state.empty.${direction.value}.title`),
				description: i18n.baseText('promotions.preview.state.empty.description'),
				testId: 'promotion-preview-empty',
			};
		}
		const count = createdBindings.value;
		const scope = isInstance.value ? 'instance' : 'project';
		return {
			heading: i18n.baseText('promotions.preview.state.applied.title'),
			description: i18n.baseText(`promotions.preview.state.applied.description.${scope}`, {
				adjustToNumber: count,
				interpolate: { count: String(count) },
			}),
			testId: 'promotion-preview-applied',
		};
	});

	/** Counts a created binding. A binding on another branch commit starts a new count. */
	function recordBinding() {
		if (commitSha.value !== bindingsCommitSha.value) createdBindings.value = 0;
		bindingsCommitSha.value = commitSha.value;
		createdBindings.value++;
	}

	function reset() {
		createdBindings.value = 0;
		bindingsCommitSha.value = null;
	}

	return { isApplied, emptyState, recordBinding, reset };
}
