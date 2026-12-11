<script setup lang="ts">
import {
	supportsPromotionReviews,
	type PromotionPromoteCheck,
	type PromotionProviderType,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nLink,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import isEqual from 'lodash/isEqual';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';

import { usePromotionReviewPolicy } from '../composables/usePromotionReviewPolicy';
import { usePromotionUnresolvedSummary } from '../composables/usePromotionUnresolvedSummary';
import { httpUrl, notIncludedNote, warningSegments } from '../promotionResult';
import { fetchPromoteCheck, promotePackage } from '../promotionsSettings.api';
import type { PromotedResult } from '../promotions.types';
import PromotionCommitMessageField from './PromotionCommitMessageField.vue';
import PromotionMissingDependencyList from './PromotionMissingDependencyList.vue';
import PromotionUnresolvedSummary from './PromotionUnresolvedSummary.vue';

const props = defineProps<{
	open: boolean;
	environmentId: string;
	environmentName: string;
	createBranchOnPromotion: boolean;
	providerType: PromotionProviderType;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();
const { isAlwaysRequired, isReviewsOff, isProjectEnvironmentsOn } = usePromotionReviewPolicy();

const commitMessage = ref('');
const isSubmitting = ref(false);
const result = ref<PromotedResult | null>(null);
const messageField = useTemplateRef('messageField');

/** A Promote that found unconfirmed dependencies reports the lists, but no revision. */
type ReviewedCheck = Pick<PromotionPromoteCheck, 'missingDependencies' | 'warnings'> &
	Partial<Pick<PromotionPromoteCheck, 'revision'>>;

// The instance Promote has no preview, so the dialog reads what the Promote leaves out.
const check = ref<ReviewedCheck | null>(null);
// The check can take seconds on a large instance. It does not stop the user from promoting.
const isChecking = ref(false);
// True after a Promote that pushed nothing, because the user did not confirm the current list.
const listChanged = ref(false);
// Each load counts up, so a later load replaces the answer of an earlier one.
let generation = 0;

/** Reads the check again. Without an answer, the dialog shows `fallback`. */
async function loadCheck(fallback: ReviewedCheck | null = null) {
	const current = ++generation;
	isChecking.value = true;
	let loaded = fallback;
	try {
		loaded = await fetchPromoteCheck(rootStore.publicApiContext, props.environmentId);
	} catch {
		// The dialog then shows `fallback`. Without a list, it shows as it does when nothing is
		// missing. The Promote then sends no confirmation, and the server answers with the list.
	}
	if (current !== generation) return;
	check.value = loaded;
	isChecking.value = false;
}

watch(
	() => props.open,
	async (open) => {
		if (!open) return;
		listChanged.value = false;
		await loadCheck();
	},
	{ immediate: true },
);
// The check that the dialog shows. A check that loads again shows nothing of the one before it.
const reviewed = computed(() => (isChecking.value ? null : check.value));
// The user confirms these with the Promote. The warnings need no confirmation.
const unresolved = computed(() => reviewed.value?.missingDependencies ?? []);
const warnings = computed(() => reviewed.value?.warnings ?? []);
// The summary names the workflows that cannot be published, and the dependencies that they miss.
const { lead, rows } = usePromotionUnresolvedSummary(() => unresolved.value, 'promote');

// The title never mentions the dependencies. The summary in the dialog says what is missing.
const dialogTitle = computed(() =>
	result.value
		? i18n.baseText('settings.promotions.promote.dialog.result.title')
		: i18n.baseText('settings.promotions.promote.dialog.title', {
				interpolate: { environment: props.environmentName },
			}),
);

// The server overrides the environment setting: no branch while reviews are off, and a new
// branch for a provider with reviews when "Require approval" is "Always required". Undefined
// while the policy is unknown and could change the result.
const createsBranch = computed(() => {
	if (isReviewsOff.value === true) return false;
	if (!props.createBranchOnPromotion && !supportsPromotionReviews(props.providerType)) {
		return false;
	}
	if (isReviewsOff.value === undefined) return undefined;
	return props.createBranchOnPromotion || isAlwaysRequired.value;
});

const bodyText = computed(() => {
	if (createsBranch.value === undefined) {
		return i18n.baseText('settings.promotions.promote.dialog.body.remote', {
			interpolate: { environment: props.environmentName },
		});
	}
	if (props.providerType === 'gitlab' && createsBranch.value) {
		return i18n.baseText('settings.promotions.promote.dialog.body.mergeRequest', {
			interpolate: { environment: props.environmentName },
		});
	}
	return createsBranch.value
		? i18n.baseText('settings.promotions.promote.dialog.body.newBranch', {
				interpolate: { environment: props.environmentName },
			})
		: i18n.baseText('settings.promotions.promote.dialog.body.toBranch', {
				interpolate: { environment: props.environmentName },
			});
});

// The note about projects with their own environment shows only while that feature is on.
const introText = computed(() => {
	const parts = unresolved.value.length === 0 ? [bodyText.value] : [];
	if (isProjectEnvironmentsOn.value === true) {
		parts.push(i18n.baseText('settings.promotions.promote.dialog.body.ownEnvironments'));
	}
	return parts.join(' ');
});

const ariaDescription = computed(() => {
	if (result.value) return dialogTitle.value;
	return unresolved.value.length > 0 ? `${bodyText.value} ${lead.value}` : bodyText.value;
});

const mergeRequestUrl = computed(() => httpUrl(result.value?.review?.webUrl));

const reviewNotRecorded = computed(() => i18n.baseText('promotions.result.reviewNotRecorded'));

const pushedText = computed(() =>
	result.value
		? i18n.baseText('promotions.result.pushed', {
				interpolate: { branch: result.value.git.branchName },
			})
		: '',
);

const notIncludedText = computed(() => (result.value ? notIncludedNote(i18n, result.value) : ''));

function close() {
	emit('update:open', false);
}

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	close();
}

function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	void nextTick(() => messageField.value?.focus());
}

/**
 * The confirmation of the list that the dialog shows, with the revision of its check. `null` when
 * the dialog now shows a different list. The user must see that list first.
 */
async function confirmShownList() {
	const shown = unresolved.value;
	// Without a list, as while the check loads, the Promote sends no confirmation.
	if (shown.length === 0) return {};
	let revision = reviewed.value?.revision;
	if (!revision) {
		// The list of a Promote that pushed nothing has no revision. A confirmation without a
		// revision covers the list that the next Promote finds, so the check runs again first.
		const current = ++generation;
		const loaded = await fetchPromoteCheck(rootStore.publicApiContext, props.environmentId);
		if (current !== generation) return null;
		check.value = loaded;
		if (!isEqual(loaded.missingDependencies, shown)) return null;
		revision = loaded.revision;
	}
	return { confirmMissingDependencies: true, expectedPreviewRevision: revision };
}

async function submit() {
	if (isSubmitting.value) return;

	const message = commitMessage.value.trim();
	isSubmitting.value = true;
	try {
		const confirmation = await confirmShownList();
		if (!confirmation) return;
		const answer = await promotePackage(rootStore.publicApiContext, props.environmentId, {
			...(message && { commitMessage: message }),
			...confirmation,
		});
		if (answer.status === 'promoted') {
			result.value = answer;
			return;
		}
		// Nothing was pushed. The user must see the current list before the next Promote.
		listChanged.value = true;
		await loadCheck(
			answer.status === 'missing-dependencies'
				? { missingDependencies: answer.missingDependencies, warnings: answer.dependencyWarnings }
				: null,
		);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.promotions.promote.toast.error'));
	} finally {
		isSubmitting.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:aria-description="ariaDescription"
		data-test-id="promote-instance-dialog"
		@open-auto-focus="onOpenAutoFocus"
		@update:open="onOpenChange"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{ dialogTitle }}
			</N8nDialogTitle>
		</N8nDialogHeader>

		<template v-if="!result">
			<N8nDialogBody>
				<form id="promote-instance-form" :class="$style.body" @submit.prevent="submit">
					<!-- One paragraph: the body, then the note on projects that are left out. -->
					<N8nText v-if="introText" color="text-base">{{ introText }}</N8nText>

					<!-- The region is in the page before the list, so a list that arrives later is announced. -->
					<div
						v-if="isChecking || listChanged || unresolved.length + warnings.length > 0"
						role="status"
					>
						<div v-if="isChecking" :class="$style.checking" data-test-id="promote-check-loading">
							<N8nSpinner type="dots" size="small" />
							<N8nText size="small" color="text-light">
								{{ i18n.baseText('settings.promotions.promote.dialog.missing.checking') }}
							</N8nText>
						</div>
						<div v-else :class="$style.missing" data-test-id="promote-missing-dependencies">
							<N8nCallout
								v-if="listChanged"
								theme="warning"
								slim
								data-test-id="promote-missing-changed"
							>
								{{ i18n.baseText('settings.promotions.promote.dialog.missing.changed') }}
							</N8nCallout>
							<PromotionUnresolvedSummary v-if="unresolved.length > 0" :lead="lead" :rows="rows" />
							<template v-if="warnings.length > 0">
								<N8nText color="text-base">
									{{ i18n.baseText('settings.promotions.promote.dialog.missing.warnings') }}
								</N8nText>
								<PromotionMissingDependencyList :dependencies="warnings" />
							</template>
						</div>
					</div>

					<PromotionCommitMessageField
						ref="messageField"
						v-model="commitMessage"
						:disabled="isSubmitting"
					/>
				</form>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton
					type="button"
					variant="outline"
					:disabled="isSubmitting"
					data-test-id="promote-cancel-button"
					@click="close"
				>
					{{ i18n.baseText('generic.cancel') }}
				</N8nButton>
				<N8nButton
					type="submit"
					form="promote-instance-form"
					:disabled="isSubmitting"
					:loading="isSubmitting"
					data-test-id="promote-confirm-button"
				>
					{{ i18n.baseText('settings.promotions.promote.dialog.confirm') }}
				</N8nButton>
			</N8nDialogFooter>
		</template>

		<template v-else>
			<N8nDialogBody>
				<div :class="$style.body">
					<N8nLink
						v-if="mergeRequestUrl"
						:to="mergeRequestUrl"
						new-window
						data-test-id="promote-merge-request-link"
					>
						{{ i18n.baseText('promotions.result.viewMergeRequest') }}
					</N8nLink>
					<N8nText v-else color="text-base" data-test-id="promote-result-summary">
						{{ pushedText }}
					</N8nText>
					<N8nText
						v-if="notIncludedText"
						color="text-base"
						data-test-id="promote-result-not-included"
					>
						{{ notIncludedText }}
					</N8nText>
					<N8nText
						v-for="(warning, index) in result.warnings"
						:key="index"
						color="text-base"
						data-test-id="promote-warning"
					>
						<template
							v-for="(segment, segmentIndex) in warningSegments(warning, reviewNotRecorded)"
							:key="segmentIndex"
						>
							<N8nLink v-if="segment.kind === 'link'" :to="segment.url" new-window>
								{{ segment.url }}
							</N8nLink>
							<template v-else>{{ segment.text }}</template>
						</template>
					</N8nText>
				</div>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton type="button" data-test-id="promote-close-button" @click="close">
					{{ i18n.baseText('generic.close') }}
				</N8nButton>
			</N8nDialogFooter>
		</template>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.checking {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	color: var(--text-color--subtler);
}

.missing {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
