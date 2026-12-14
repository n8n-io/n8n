<script setup lang="ts">
import type { InboxPromotionReviewItem, PromotionReviewState } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nAvatar,
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nCount,
	N8nDialog,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nEmptyState,
	N8nExternalLink,
	N8nTabs,
	N8nText,
	type BadgeVariant,
} from '@n8n/design-system';
import { componentRegistry, type PromotionChangesState } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, useId, watch } from 'vue';

import type { InboxItemChange } from '../inbox.constants';
import { formatUserDisplayName, toError } from '../reviews/workflowReviews.utils';
import { approvePromotionReview, closePromotionReview } from './promotionReviews.api';

const props = defineProps<{
	item: InboxPromotionReviewItem;
	onItemChange: (change: InboxItemChange) => void;
}>();
const i18n = useI18n();
const { showError } = useToast();
const rootStore = useRootStore();
const disabledReasonId = useId();
const newCommitsId = useId();

const stateBadge: Record<PromotionReviewState, BadgeVariant> = {
	open: 'info',
	changes_requested: 'warning',
	merged: 'success',
	closed: 'subtle',
};

// The editor renders the changes.
const PromotionChanges = computed(() => componentRegistry.get('promotion-changes'));
// The dependencies that the promotion leaves out. The editor renders them, like the changes.
const PromotionIssues = computed(() => componentRegistry.get('promotion-issues'));
const tab = ref<'changes' | 'issues'>('changes');
const issueCount = computed(() =>
	changes.value.status === 'ready' ? (changes.value.issueCount ?? 0) : 0,
);
// The Issues tab exists only when the review has issues. The bar matches workflow reviews.
const tabOptions = computed(() => [
	{ label: i18n.baseText('inbox.promotionReview.detail.tabs.changes'), value: 'changes' as const },
	...(issueCount.value > 0 && PromotionIssues.value
		? [
				{
					label: i18n.baseText('inbox.promotionReview.detail.tabs.issues'),
					value: 'issues' as const,
				},
			]
		: []),
]);

// Approve sends the head of the changes that the reviewer saw. A list refresh can report a newer
// head, which the reviewer did not see.
const changes = ref<PromotionChangesState>({ status: 'loading' });
watch(
	() => props.item.id,
	() => {
		changes.value = { status: 'loading' };
		tab.value = 'changes';
	},
);
// A reload can find that no issue is left. The Issues tab then goes away.
watch(issueCount, (count) => {
	if (count === 0) tab.value = 'changes';
});

const hasNewCommits = computed(
	() =>
		changes.value.status === 'ready' &&
		!!props.item.headCommitSha &&
		changes.value.headCommitSha !== props.item.headCommitSha,
);
const withoutEnvironment = computed(() => props.item.remoteError === 'no_connection');
const endedAs = computed(() => (props.item.reviewState === 'merged' ? 'merged' : 'closed'));
// A new key mounts the Changes tab again, so it loads the newest head.
const changesKey = ref(0);

/** What the admin confirms. A later change of the selected row does not change it. */
const pendingApproval = ref<{ id: string; headCommitSha: string } | null>(null);
const approving = ref(false);

const disabledReason = computed(() => {
	const { item } = props;
	if (item.viewerApproval === 'madeRun') {
		return i18n.baseText('inbox.promotionReview.approve.disabled.madeRun');
	}
	if (item.reviewState === 'changes_requested') {
		return i18n.baseText('inbox.promotionReview.approve.disabled.changesRequested');
	}
	if (item.hasConflicts) return i18n.baseText('inbox.promotionReview.approve.disabled.conflicts');
	if (item.remoteError) {
		return i18n.baseText(`inbox.promotionReview.remoteError.${item.remoteError}`);
	}
	if (!item.headCommitSha) {
		return i18n.baseText('inbox.promotionReview.approve.disabled.noHeadCommit');
	}
	if (changes.value.status === 'unavailable') {
		return i18n.baseText('inbox.promotionReview.approve.disabled.changesUnavailable');
	}
	return null;
});
// Loading and new commits show no reason under Approve: loading is short, and the new commits
// callout above the changes explains itself. Screen readers get that callout as the reason.
const approveDisabled = computed(
	() => !!disabledReason.value || hasNewCommits.value || changes.value.status !== 'ready',
);
const approveDescribedBy = computed(() => {
	if (disabledReason.value) return disabledReasonId;
	return hasNewCommits.value ? newCommitsId : undefined;
});

// The server decides. A viewer who made a run sees Approve disabled, with the reason.
const showApprove = computed(() => props.item.viewerApproval !== 'notAllowed');
const canClose = computed(() => props.item.viewerCanClose);
/** The review the user confirms. A later change of the selected row does not change it. */
const pendingClose = ref<{ id: string; title: string | null } | null>(null);
const closing = ref(false);
// The buttons stay still while the changes load. Without a Changes tab, nothing reports a state,
// so a review without an environment must not wait for one.
const closeDisabled = computed(
	() =>
		(changes.value.status === 'loading' && !withoutEnvironment.value && !!PromotionChanges.value) ||
		approving.value,
);

// Close does not call GitLab to end the merge request, but it reads GitLab first.
// The dialog stays open until the request ends.
function dismissClose() {
	if (!closing.value) pendingClose.value = null;
}

async function onClose() {
	if (!pendingClose.value || closing.value) return;
	const { id } = pendingClose.value;
	// The Inbox can reconcile this result after the viewer selects another item.
	const onItemChange = props.onItemChange;
	closing.value = true;
	try {
		const { state, updatedAt } = await closePromotionReview(rootStore.restApiContext, id);
		onItemChange({ type: 'promotion_review', id, state, updatedAt });
	} catch (error: unknown) {
		showError(toError(error), i18n.baseText('inbox.promotionReview.close.error.title'));
		// Reload the list, so the next attempt uses the current state from GitLab.
		onItemChange({ type: 'promotion_review', id });
	} finally {
		closing.value = false;
		pendingClose.value = null;
	}
}

function openClose() {
	const { id, title } = props.item;
	pendingClose.value = { id, title };
}

function openApproval() {
	if (changes.value.status !== 'ready') return;
	pendingApproval.value = { id: props.item.id, headCommitSha: changes.value.headCommitSha };
}

// A close cannot stop GitLab, so the dialog stays open until the request ends.
function closeApproval() {
	if (!approving.value) pendingApproval.value = null;
}

async function onApprove() {
	if (!pendingApproval.value || approving.value) return;
	const { id, headCommitSha } = pendingApproval.value;
	// The Inbox can reconcile this result after the viewer selects another item.
	const onItemChange = props.onItemChange;
	approving.value = true;
	try {
		const { state, updatedAt } = await approvePromotionReview(rootStore.restApiContext, id, {
			headCommitSha,
		});
		onItemChange({ type: 'promotion_review', id, state, updatedAt });
	} catch (error: unknown) {
		showError(toError(error), i18n.baseText('inbox.promotionReview.approve.error.title'));
		// Reload the list, so the next attempt uses the current state from GitLab.
		onItemChange({ type: 'promotion_review', id });
	} finally {
		approving.value = false;
		pendingApproval.value = null;
	}
}
</script>

<template>
	<section :class="$style.detail" data-test-id="inbox-promotion-review-detail">
		<header :class="[$style.header, $style.gutter]">
			<div :class="$style.titleRow">
				<!-- Inline, so the state tag follows the last word of a title that wraps. -->
				<div :class="$style.title">
					<N8nText tag="h2" step="xl" bold :class="$style.titleText">
						{{ item.title ?? item.branchName ?? i18n.baseText('inbox.promotionReview.untitled') }}
					</N8nText>
					<N8nBadge
						:variant="stateBadge[item.reviewState]"
						size="xxsmall"
						:class="$style.stateBadge"
					>
						{{ i18n.baseText(`inbox.promotionReview.state.${item.reviewState}`) }}
					</N8nBadge>
				</div>
				<N8nExternalLink
					v-if="item.webUrl"
					:class="$style.gitlabLink"
					:href="item.webUrl"
					size="small"
				>
					{{ i18n.baseText('inbox.promotionReview.detail.openInGitLab') }}
				</N8nExternalLink>
			</div>
			<div :class="$style.meta">
				<span v-if="item.environmentName" :class="$style.metaItem">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('inbox.promotionReview.detail.promoteTo') }}
					</N8nText>
					<N8nText size="small" bold>{{ item.environmentName }}</N8nText>
				</span>
				<span v-if="item.approver" :class="$style.metaItem">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('inbox.promotionReview.detail.reviewer') }}
					</N8nText>
					<N8nAvatar
						:first-name="item.approver.firstName"
						:last-name="item.approver.lastName"
						size="xsmall"
					/>
					<N8nText size="small">{{ formatUserDisplayName(item.approver) }}</N8nText>
				</span>
				<span v-if="item.requester" :class="$style.metaItem">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('inbox.promotionReview.detail.requestedBy') }}
					</N8nText>
					<N8nAvatar
						:first-name="item.requester.firstName"
						:last-name="item.requester.lastName"
						size="xsmall"
					/>
					<N8nText size="small">{{ formatUserDisplayName(item.requester) }}</N8nText>
				</span>
			</div>
		</header>
		<N8nCallout
			v-if="item.remoteError && !withoutEnvironment"
			:class="$style.gutter"
			theme="warning"
			data-test-id="inbox-promotion-review-remote-error"
		>
			{{ i18n.baseText(`inbox.promotionReview.detail.remoteError.${item.remoteError}`) }}
		</N8nCallout>
		<div :class="[$style.tabRow, $style.gutter]">
			<N8nTabs
				v-model="tab"
				:options="tabOptions"
				style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs)"
				data-test-id="inbox-promotion-review-tab-bar"
			>
				<template #trailing="{ option }">
					<N8nCount v-if="option.value === 'issues'" :count="issueCount" />
				</template>
			</N8nTabs>
			<!-- In the tab row, like the Review button of workflow reviews. -->
			<div v-if="item.state === 'open' && (showApprove || canClose)" :class="$style.approve">
				<!-- Visible text, not a tooltip: a disabled button cannot take keyboard focus. -->
				<N8nText
					v-if="showApprove && disabledReason"
					:id="disabledReasonId"
					size="small"
					color="text-light"
					data-test-id="inbox-promotion-review-approve-reason"
				>
					{{ disabledReason }}
				</N8nText>
				<N8nButton
					v-if="canClose"
					variant="outline"
					size="small"
					:disabled="closeDisabled"
					:loading="closing"
					data-test-id="inbox-promotion-review-close"
					@click="openClose"
				>
					{{ i18n.baseText('inbox.promotionReview.close.button') }}
				</N8nButton>
				<N8nButton
					v-if="showApprove"
					size="small"
					:disabled="approveDisabled || closing"
					:loading="approving"
					:aria-describedby="approveDescribedBy"
					data-test-id="inbox-promotion-review-approve"
					@click="openApproval"
				>
					{{ i18n.baseText('inbox.promotionReview.approve.button') }}
				</N8nButton>
			</div>
		</div>
		<!-- The changes stay mounted under the Issues tab, so Approve keeps the head that they report. -->
		<div v-show="tab === 'changes'" :class="$style.changesArea">
			<N8nCallout
				v-if="hasNewCommits"
				theme="warning"
				slim
				:class="[$style.newCommits, $style.gutter]"
				data-test-id="inbox-promotion-review-new-commits"
			>
				<span :id="newCommitsId">{{
					i18n.baseText('inbox.promotionReview.changes.newCommits')
				}}</span>
				<template #trailingContent>
					<N8nButton
						variant="outline"
						size="small"
						data-test-id="inbox-promotion-review-reload-changes"
						@click="changesKey++"
					>
						{{ i18n.baseText('inbox.promotionReview.changes.reload') }}
					</N8nButton>
				</template>
			</N8nCallout>
			<N8nEmptyState
				v-if="withoutEnvironment"
				:class="$style.changes"
				:icon="{ type: 'icon', value: endedAs === 'merged' ? 'check' : 'circle-check' }"
				:heading="i18n.baseText(`promotions.review.outcome.${endedAs}.title`)"
				:description="i18n.baseText('inbox.promotionReview.changes.withoutEnvironment')"
				data-test-id="inbox-promotion-review-without-environment"
			/>
			<component
				:is="PromotionChanges"
				v-else
				:key="changesKey"
				:class="$style.changes"
				:review-id="item.id"
				@state="changes = $event"
			/>
		</div>
		<div v-if="tab === 'issues'" :class="$style.changesArea">
			<component :is="PromotionIssues" :class="$style.changes" :review-id="item.id" />
		</div>
		<N8nDialog
			:open="!!pendingApproval"
			size="small"
			:show-close-button="false"
			:close-on-overlay-click="!approving"
			:close-on-escape="!approving"
			@update:open="closeApproval"
		>
			<N8nDialogHeader>
				<N8nDialogTitle>
					{{ i18n.baseText('inbox.promotionReview.approve.confirm.title') }}
				</N8nDialogTitle>
				<N8nDialogDescription>
					{{ i18n.baseText('inbox.promotionReview.approve.confirm.description') }}
				</N8nDialogDescription>
			</N8nDialogHeader>
			<N8nDialogFooter>
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					:disabled="approving"
					@click="closeApproval"
				/>
				<N8nButton
					:label="i18n.baseText('inbox.promotionReview.approve.button')"
					:loading="approving"
					@click="onApprove"
				/>
			</N8nDialogFooter>
		</N8nDialog>
		<N8nDialog
			:open="!!pendingClose"
			size="small"
			:show-close-button="false"
			:close-on-overlay-click="!closing"
			:close-on-escape="!closing"
			@update:open="dismissClose"
		>
			<N8nDialogHeader>
				<N8nDialogTitle data-test-id="inbox-promotion-review-close-title">
					{{
						pendingClose?.title
							? i18n.baseText('inbox.promotionReview.close.confirm.titleNamed', {
									interpolate: { title: pendingClose.title },
								})
							: i18n.baseText('inbox.promotionReview.close.confirm.title')
					}}
				</N8nDialogTitle>
				<N8nDialogDescription>
					{{ i18n.baseText('inbox.promotionReview.close.confirm.description') }}
				</N8nDialogDescription>
			</N8nDialogHeader>
			<N8nDialogFooter>
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					:disabled="closing"
					data-test-id="inbox-promotion-review-close-cancel"
					@click="dismissClose"
				/>
				<N8nButton
					variant="destructive"
					:label="i18n.baseText('inbox.promotionReview.close.button')"
					:loading="closing"
					data-test-id="inbox-promotion-review-close-confirm"
					@click="onClose"
				/>
			</N8nDialogFooter>
		</N8nDialog>
	</section>
</template>

<style module lang="scss">
.detail {
	display: flex;
	flex: 1;
	flex-direction: column;
	gap: var(--spacing--md);
	min-height: 0;
}

.tabRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	/* Holds the active-tab indicator, so the border sits under it. */
	padding-bottom: var(--review-tab-bar--indicator-overhang);
	border-bottom: var(--border);

	> :global(.n8n-tabs) {
		transform: translateY(var(--spacing--sm));
	}
}

.changesArea {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-height: 0;
	/* The tab row border already separates the changes from the header. */
	margin-top: calc(-1 * var(--spacing--md));
}

.newCommits {
	/* The same space as the warnings of the changes. */
	margin-top: var(--spacing--sm);
}

.changes {
	flex: 1;
	min-height: 0;
}

/* The right gutter of workflow reviews, so Approve sits where their Review button does. */
.gutter {
	margin-right: var(--spacing--md);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
	/* Matches the title row of workflow reviews, so both headings sit at the same height. */
	min-height: var(--spacing--xl);
}

.title {
	flex: 1;
	min-width: 0;
	/* The font of the heading, so the tag lines up with the title text. */
	font-size: var(--font-size--xl);
	line-height: var(--line-height--sm);
}

.titleText {
	display: inline;
}

.stateBadge {
	margin-left: var(--spacing--xs);
	vertical-align: middle;
}

.approve {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--xs);
}

.gitlabLink {
	/* A standalone external link takes the font size around it. The text next to it is smaller. */
	font-size: var(--font-size--sm);
	white-space: nowrap;
}

.meta {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--lg);
}

.metaItem {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}
</style>
