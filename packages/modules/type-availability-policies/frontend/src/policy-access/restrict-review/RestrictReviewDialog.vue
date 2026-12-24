<script setup lang="ts">
import type { NodeTypeAvailabilityScope, TypeUsage } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { N8nAlertDialog, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed } from 'vue';

import {
	useRestrictReviewStore,
	type BulkRestrictReviewRequest,
	type ReviewedAccess,
} from './restrict-review.store';
import type { RestrictedTypeKind } from '../../type-availability-policies.constants';
import { TELEMETRY_POLICY_KIND } from '../../type-availability-policies.telemetry';

const {
	scope,
	projectName,
	stacked = false,
} = defineProps<{
	/** Whose counts the review shows: of the instance, or of the open project only. */
	scope: NodeTypeAvailabilityScope;
	/** The project that the review names. The project page always passes it. */
	projectName?: string;
	/** The review opens above an access dialog. */
	stacked?: boolean;
}>();

const i18n = useI18n();
const telemetry = useTelemetry();
const review = useRestrictReviewStore();

type DescriptionKeys = { known: BaseTextKey; unknown: BaseTextKey };

const RESTRICT_DESCRIPTION_KEY: Record<
	NodeTypeAvailabilityScope,
	Record<RestrictedTypeKind, DescriptionKeys>
> = {
	instance: {
		node: {
			known: 'typeAvailabilityPolicies.restrictReview.description.node',
			unknown: 'typeAvailabilityPolicies.restrictReview.descriptionUsageUnknown.node',
		},
		credential: {
			known: 'typeAvailabilityPolicies.restrictReview.description.credential',
			unknown: 'typeAvailabilityPolicies.restrictReview.descriptionUsageUnknown.credential',
		},
	},
	project: {
		node: {
			known: 'typeAvailabilityPolicies.restrictReview.project.description.node',
			unknown: 'typeAvailabilityPolicies.restrictReview.project.descriptionUsageUnknown.node',
		},
		credential: {
			known: 'typeAvailabilityPolicies.restrictReview.project.description.credential',
			unknown: 'typeAvailabilityPolicies.restrictReview.project.descriptionUsageUnknown.credential',
		},
	},
};

// Only the instance can leave a type to projects.
const DELEGATE_DESCRIPTION_KEY: Record<RestrictedTypeKind, DescriptionKeys> = {
	node: {
		known: 'typeAvailabilityPolicies.restrictReview.delegate.description.node',
		unknown: 'typeAvailabilityPolicies.restrictReview.delegate.descriptionUsageUnknown.node',
	},
	credential: {
		known: 'typeAvailabilityPolicies.restrictReview.delegate.description.credential',
		unknown: 'typeAvailabilityPolicies.restrictReview.delegate.descriptionUsageUnknown.credential',
	},
};

const PROJECT_BULK_TITLE_KEY: Record<RestrictedTypeKind, BaseTextKey> = {
	node: 'typeAvailabilityPolicies.restrictReview.project.bulk.title.node',
	credential: 'typeAvailabilityPolicies.restrictReview.project.bulk.title.credential',
};

// The design of the project page uses a shorter consequence text, for one type and for several.
const CONSEQUENCE_KEY: Record<NodeTypeAvailabilityScope, BaseTextKey> = {
	instance: 'typeAvailabilityPolicies.restrictReview.consequence',
	project: 'typeAvailabilityPolicies.restrictReview.project.consequence',
};

type ReviewKeys = {
	title: BaseTextKey;
	bulkTitle: Record<RestrictedTypeKind, BaseTextKey>;
	bulkDescription: Record<RestrictedTypeKind, BaseTextKey>;
	confirm: BaseTextKey;
	bulkConfirm: BaseTextKey;
};

const REVIEW_KEY: Record<ReviewedAccess, ReviewKeys> = {
	deny: {
		title: 'typeAvailabilityPolicies.restrictReview.title',
		bulkTitle: {
			node: 'typeAvailabilityPolicies.restrictReview.bulk.title.node',
			credential: 'typeAvailabilityPolicies.restrictReview.bulk.title.credential',
		},
		bulkDescription: {
			node: 'typeAvailabilityPolicies.restrictReview.bulk.description.node',
			credential: 'typeAvailabilityPolicies.restrictReview.bulk.description.credential',
		},
		confirm: 'typeAvailabilityPolicies.restrictReview.confirm',
		bulkConfirm: 'typeAvailabilityPolicies.restrictReview.bulk.confirm',
	},
	delegate: {
		title: 'typeAvailabilityPolicies.restrictReview.delegate.title',
		bulkTitle: {
			node: 'typeAvailabilityPolicies.restrictReview.delegate.bulk.title.node',
			credential: 'typeAvailabilityPolicies.restrictReview.delegate.bulk.title.credential',
		},
		bulkDescription: {
			node: 'typeAvailabilityPolicies.restrictReview.delegate.bulk.description.node',
			credential: 'typeAvailabilityPolicies.restrictReview.delegate.bulk.description.credential',
		},
		confirm: 'typeAvailabilityPolicies.restrictReview.delegate.confirm',
		bulkConfirm: 'typeAvailabilityPolicies.restrictReview.delegate.bulk.confirm',
	},
};

const descriptionKeys = (access: ReviewedAccess, kind: RestrictedTypeKind) =>
	access === 'delegate' ? DELEGATE_DESCRIPTION_KEY[kind] : RESTRICT_DESCRIPTION_KEY[scope][kind];

const usesText = (usage: TypeUsage) =>
	i18n.baseText('typeAvailabilityPolicies.restrictReview.uses', {
		interpolate: {
			uses: i18n.baseText('typeAvailabilityPolicies.restrictReview.usesCount', {
				adjustToNumber: usage.uses,
				interpolate: { count: String(usage.uses) },
			}),
			workflows: i18n.baseText('typeAvailabilityPolicies.usage.workflows', {
				adjustToNumber: usage.workflows,
				interpolate: { count: String(usage.workflows) },
			}),
		},
	});

const activeText = (usage: TypeUsage) =>
	i18n.baseText('typeAvailabilityPolicies.restrictReview.activeWorkflows', {
		adjustToNumber: usage.activeWorkflows,
		interpolate: { count: String(usage.activeWorkflows) },
	});

/**
 * One line for each type of a bulk review. The counts are not added together: the usage counts the
 * distinct workflows of each type, so a sum would count a workflow that uses several of them twice.
 */
const bulkItemLines = (items: BulkRestrictReviewRequest['items']) =>
	items.map(({ label, usage }) =>
		usage
			? i18n.baseText('typeAvailabilityPolicies.restrictReview.bulk.item', {
					interpolate: { name: label, uses: usesText(usage), active: activeText(usage) },
				})
			: i18n.baseText('typeAvailabilityPolicies.restrictReview.bulk.itemUsageUnknown', {
					interpolate: { name: label },
				}),
	);

type ReviewContent = {
	bulk: boolean;
	title: string;
	description: string;
	lines: string[];
	actionLabel: string;
};

/** `known` is how many of the selected types have counts that loaded. */
function projectBulkDescription(total: number, known: number): string {
	if (known === total) {
		return i18n.baseText('typeAvailabilityPolicies.restrictReview.project.bulk.description.all', {
			adjustToNumber: total,
		});
	}
	// The usage of a kind loads as a whole, so when it fails no type has counts.
	if (known === 0) {
		return i18n.baseText(
			'typeAvailabilityPolicies.restrictReview.project.bulk.description.unknown',
			{ adjustToNumber: total },
		);
	}
	return i18n.baseText('typeAvailabilityPolicies.restrictReview.project.bulk.description.some', {
		adjustToNumber: known,
		interpolate: { affected: String(known) },
	});
}

/**
 * The review of a bulk restriction on a project page, with the counts of this project only.
 * `known` is how many of the selected types have counts that loaded.
 */
function projectBulkContent(bulk: BulkRestrictReviewRequest, known: number): ReviewContent {
	return {
		bulk: true,
		title: i18n.baseText(PROJECT_BULK_TITLE_KEY[bulk.kind], {
			adjustToNumber: bulk.total,
			interpolate: {
				count: String(bulk.total),
				project: projectName ?? '',
			},
		}),
		description: projectBulkDescription(bulk.total, known),
		// With no counts, the description already says so, and a line for each type would repeat it.
		lines: known === 0 ? [] : bulkItemLines(bulk.items),
		actionLabel: i18n.baseText('typeAvailabilityPolicies.restrictReview.confirm'),
	};
}

/**
 * The review of a bulk change on the instance page. A type whose counts did not load gets its
 * own line, but it does not count as `used`.
 */
function instanceBulkContent(bulk: BulkRestrictReviewRequest, used: number): ReviewContent {
	return {
		bulk: true,
		title: i18n.baseText(REVIEW_KEY[bulk.access].bulkTitle[bulk.kind], {
			adjustToNumber: bulk.total,
			interpolate: { count: String(bulk.total) },
		}),
		description: i18n.baseText(REVIEW_KEY[bulk.access].bulkDescription[bulk.kind], {
			adjustToNumber: used,
			interpolate: { affected: String(used), total: String(bulk.total) },
		}),
		lines: bulkItemLines(bulk.items),
		actionLabel: i18n.baseText(REVIEW_KEY[bulk.access].bulkConfirm, {
			interpolate: { count: String(bulk.total) },
		}),
	};
}

/** What the open review shows, or `null` when no review is open. */
const content = computed((): ReviewContent | null => {
	const bulk = review.bulkRequest;
	if (bulk) {
		const known = bulk.items.filter(({ usage }) => usage !== null).length;
		return scope === 'project' ? projectBulkContent(bulk, known) : instanceBulkContent(bulk, known);
	}

	const single = review.request;
	if (!single) return null;
	return {
		bulk: false,
		title: i18n.baseText(REVIEW_KEY[single.access].title, {
			interpolate: { name: single.label },
		}),
		description: i18n.baseText(
			descriptionKeys(single.access, single.kind)[single.usage ? 'known' : 'unknown'],
		),
		lines: single.usage ? [usesText(single.usage), activeText(single.usage)] : [],
		actionLabel: i18n.baseText(REVIEW_KEY[single.access].confirm),
	};
});

// The page also cancels an open review when it closes. That is not an answer, so only the dialog reports.
// The event names one type, so the review of a bulk restriction answers without it.
function answer(confirmed: boolean) {
	const request = review.request;
	if (request) {
		telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_REVIEWED_TYPE_RESTRICTION, {
			kind: TELEMETRY_POLICY_KIND[request.kind],
			scope,
			type_name: request.name,
			access: request.access,
			decision: confirmed ? 'confirm' : 'cancel',
			use_count: request.usage?.uses ?? null,
			workflow_count: request.usage?.workflows ?? null,
			active_workflow_count: request.usage?.activeWorkflows ?? null,
		});
	}
	review.resolve(confirmed);
}

function onOpenChange(open: boolean) {
	// Escape and a click outside cancel, as the Cancel button does.
	if (!open) answer(false);
}
</script>

<template>
	<N8nAlertDialog
		v-if="content"
		open
		:title="content.title"
		:description="content.description"
		:action-label="content.actionLabel"
		:cancel-label="i18n.baseText('generic.cancel')"
		action-variant="destructive"
		:stacked="stacked"
		@action="answer(true)"
		@update:open="onOpenChange"
	>
		<div :class="$style.content" data-test-id="restrict-review-dialog">
			<ul
				v-if="content.lines.length"
				:class="[$style.usage, { [$style.bulk]: content.bulk }]"
				data-test-id="restrict-review-usage"
			>
				<li v-for="line in content.lines" :key="line">
					<N8nText size="medium" color="text-dark">{{ line }}</N8nText>
				</li>
			</ul>
			<N8nText tag="p" size="medium" color="text-dark">
				{{ i18n.baseText(CONSEQUENCE_KEY[scope]) }}
			</N8nText>
		</div>
	</N8nAlertDialog>
</template>

<style lang="scss" module>
.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.usage {
	margin: 0;
	padding-inline-start: var(--spacing--md);
	list-style: disc;
}

/* A large selection can list many types, so the list scrolls and the buttons stay in view. */
.bulk {
	max-height: var(--spacing--5xl);
	overflow-y: auto;
}
</style>
