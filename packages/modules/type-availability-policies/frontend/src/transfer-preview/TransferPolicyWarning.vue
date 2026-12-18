<script setup lang="ts">
import { POLICY_VIOLATION_SUBJECT_TYPE, type PolicyViolation } from '@n8n/api-types';
import { N8nIcon, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, ref, useId } from 'vue';

import RestrictedTypesDialog from './RestrictedTypesDialog.vue';
import type { TransferPreview, TransferPreviewTarget } from './useTransferPreview';

const {
	preview,
	resourceType,
	projectId,
	projectName,
	labelOf,
	leadingBullets = [],
} = defineProps<{
	preview: TransferPreview | null;
	resourceType: TransferPreviewTarget['resourceType'];
	projectId: string;
	projectName: string;
	labelOf: (violation: PolicyViolation) => string | undefined;
	leadingBullets?: string[];
}>();

defineSlots<{ icon(props: { violation: PolicyViolation }): unknown }>();

const i18n = useI18n();

const isDialogOpen = ref(false);

const restricted = computed(() => preview?.restricted ?? []);
const workflowsToUnpublish = computed(() => preview?.workflowsToUnpublish ?? []);
const hasRestricted = computed(() => restricted.value.length > 0);
const unpublishesByPolicy = computed(() => {
	if (resourceType === 'workflow') return (preview?.unpublishReasons.length ?? 0) > 0;
	if (resourceType === 'folder') return workflowsToUnpublish.value.some((w) => !w.reviewRequired);
	return false;
});
const reviewRequiredCount = computed(() => {
	if (resourceType === 'workflow') return preview?.reviewRequired ? 1 : 0;
	if (resourceType === 'folder')
		return workflowsToUnpublish.value.filter((w) => w.reviewRequired).length;
	return 0;
});
const unpublishCount = computed(() => {
	if (resourceType === 'workflow')
		return unpublishesByPolicy.value || reviewRequiredCount.value > 0 ? 1 : 0;
	if (resourceType === 'folder') return workflowsToUnpublish.value.length;
	return 0;
});
const canListRestricted = computed(() => hasRestricted.value && resourceType !== 'credential');

/** Counts each type once: a folder preview can repeat a type across workflows. */
function typesPhrase(violations: PolicyViolation[]): string {
	const countOf = (subjectType: string) =>
		new Set(violations.filter((v) => v.subjectType === subjectType).map((v) => v.subject)).size;
	const phrase = (key: BaseTextKey, count: number) =>
		i18n.baseText(key, { adjustToNumber: count, interpolate: { count } });

	const nodes = countOf(POLICY_VIOLATION_SUBJECT_TYPE.nodeType);
	const credentials = countOf(POLICY_VIOLATION_SUBJECT_TYPE.credentialType);
	const nodesText = phrase('typeAvailabilityPolicies.transfer.count.nodes', nodes);
	const credentialsText = phrase(
		'typeAvailabilityPolicies.transfer.count.credentials',
		credentials,
	);

	if (nodes > 0 && credentials > 0) {
		return i18n.baseText('typeAvailabilityPolicies.transfer.count.nodesAndCredentials', {
			interpolate: { nodes: nodesText, credentials: credentialsText },
		});
	}
	if (nodes > 0) return nodesText;
	if (credentials > 0) return credentialsText;
	return phrase('typeAvailabilityPolicies.transfer.count.items', violations.length);
}

const unpublishedSentence = computed(() => {
	if (unpublishCount.value === 0) return null;
	return resourceType === 'folder'
		? i18n.baseText('typeAvailabilityPolicies.transfer.isUnpublished.folder', {
				adjustToNumber: unpublishCount.value,
				interpolate: { count: unpublishCount.value },
			})
		: i18n.baseText('typeAvailabilityPolicies.transfer.isUnpublished.workflow');
});

/** The restricted or policy-unpublish sentence. The check-failed note depends on it. */
const policySentence = computed(() => {
	if (hasRestricted.value) {
		if (resourceType === 'credential') {
			const [violation] = restricted.value;
			const type = labelOf(violation) ?? violation.subject ?? violation.message;
			return i18n.baseText('typeAvailabilityPolicies.transfer.restricted.credential', {
				interpolate: { type, project: projectName },
			});
		}
		return i18n.baseText(`typeAvailabilityPolicies.transfer.restricted.${resourceType}`, {
			interpolate: { types: typesPhrase(restricted.value), project: projectName },
		});
	}

	if (unpublishesByPolicy.value) {
		return resourceType === 'folder'
			? i18n.baseText('typeAvailabilityPolicies.transfer.unpublish.folder', {
					interpolate: { project: projectName },
				})
			: i18n.baseText('typeAvailabilityPolicies.transfer.unpublish.workflow', {
					interpolate: {
						types: typesPhrase(preview?.unpublishReasons ?? []),
						project: projectName,
					},
				});
	}

	return null;
});

const reviewSentence = computed(() => {
	if (reviewRequiredCount.value === 0) return null;
	return i18n.baseText('workflowReviews.transfer.reviewFirst', {
		adjustToNumber: reviewRequiredCount.value,
	});
});

const checkFailedSentence = computed(() => {
	if (!preview?.checkFailed) return null;
	if (policySentence.value)
		return i18n.baseText('typeAvailabilityPolicies.transfer.checkFailed.also');
	return i18n.baseText('typeAvailabilityPolicies.transfer.checkFailed', {
		interpolate: { project: projectName },
	});
});

const headingId = useId();

const hasBullets = computed(
	() =>
		leadingBullets.length > 0 ||
		[
			unpublishedSentence.value,
			policySentence.value,
			reviewSentence.value,
			checkFailedSentence.value,
		].some(Boolean),
);
</script>

<template>
	<div v-if="hasBullets" data-test-id="transfer-policy-warning">
		<div :class="$style.heading">
			<N8nIcon icon="triangle-alert" color="warning" />
			<N8nText :id="headingId" bold color="text-dark">
				{{ i18n.baseText('typeAvailabilityPolicies.transfer.afterMoving') }}
			</N8nText>
		</div>
		<N8nText tag="ul" color="text-light" :class="$style.list" :aria-labelledby="headingId">
			<li v-for="bullet in leadingBullets" :key="bullet">{{ bullet }}</li>
			<li v-if="unpublishedSentence">{{ unpublishedSentence }}</li>
			<li v-if="policySentence">
				{{ policySentence }}
				<N8nLink
					v-if="canListRestricted"
					data-test-id="transfer-policy-warning-view-restricted"
					@click="isDialogOpen = true"
				>
					{{ i18n.baseText('typeAvailabilityPolicies.transfer.viewRestricted') }}
				</N8nLink>
			</li>
			<li v-if="reviewSentence">{{ reviewSentence }}</li>
			<li v-if="checkFailedSentence">{{ checkFailedSentence }}</li>
		</N8nText>
		<RestrictedTypesDialog
			v-if="canListRestricted"
			v-model:open="isDialogOpen"
			:violations="restricted"
			:project-id="projectId"
			:project-name="projectName"
			:label-of="labelOf"
		>
			<template #icon="{ violation }">
				<slot name="icon" :violation="violation" />
			</template>
		</RestrictedTypesDialog>
	</div>
</template>

<style lang="scss" module>
.heading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.list {
	display: block;
	margin: var(--spacing--2xs) 0 0;
	padding-inline-start: var(--spacing--md);
	list-style: disc;

	li + li {
		margin-block-start: var(--spacing--4xs);
	}
}
</style>
