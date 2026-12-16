<script setup lang="ts">
import { N8nAlertDialog, N8nCallout } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { computed, ref } from 'vue';

import { isOpenReviewsError } from '../promotionErrors';
import {
	linkProjectToPromotionEnvironment,
	unlinkProjectFromPromotionEnvironment,
	type PromotionEnvironmentProject,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';
import PromotionOpenInboxButton from './PromotionOpenInboxButton.vue';

/**
 * Confirms one change of the project of an environment:
 * add (no project before), remove (no project after) or change (one project for another).
 */
const props = defineProps<{
	open: boolean;
	environment: PromotionEnvironmentSummary;
	from?: PromotionEnvironmentProject;
	to?: PromotionEnvironmentProject;
	/** The environment of the instance in the same direction, which a removed project goes back to. */
	instanceEnvironmentName?: string;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	done: [project: PromotionEnvironmentProject | undefined];
	outdated: [];
}>();

const i18n = useI18n();
const rootStore = useRootStore();

const isSubmitting = ref(false);
const requestError = ref<string>();
const reviewsBlock = ref(false);
const failed = ref(false);

const key = 'settings.promotions.projectEnvironments.project';
const isPromote = computed(() => props.environment.direction === 'promote');
const mode = computed(() => (!props.from ? 'add' : !props.to ? 'remove' : 'change'));

// The title names the project the user picked, or the project that leaves on remove.
const title = computed(() =>
	i18n.baseText(`${key}.dialog.${mode.value}.title`, {
		interpolate: {
			project: (props.to ?? props.from)?.name ?? '',
			environment: props.environment.name,
		},
	}),
);

/** What happens to the project that the environment gets. */
const toLine = computed(() =>
	props.to
		? i18n.baseText(isPromote.value ? `${key}.effect.to.promote` : `${key}.effect.to.apply`, {
				interpolate: { project: props.to.name, environment: props.environment.name },
			})
		: undefined,
);

/** What happens to the project that leaves the environment, plus the repository note. */
const fromLine = computed(() => {
	if (!props.from) return undefined;
	const effect = props.instanceEnvironmentName
		? i18n.baseText(isPromote.value ? `${key}.effect.from.promote` : `${key}.effect.from.apply`, {
				interpolate: { project: props.from.name, environment: props.instanceEnvironmentName },
			})
		: i18n.baseText(
				isPromote.value ? `${key}.effect.from.none.promote` : `${key}.effect.from.none.apply`,
				{ interpolate: { project: props.from.name } },
			);
	return `${effect} ${i18n.baseText(`${key}.effect.repository`)}`;
});

/**
 * Add on a Promote environment deletes the project's files from the repository of the
 * default instance environment, so the dialog says so. Only when such an environment exists.
 */
const removesFilesLine = computed(() =>
	mode.value === 'add' && isPromote.value && props.to && props.instanceEnvironmentName
		? i18n.baseText(`${key}.effect.to.removesFiles`, {
				interpolate: { project: props.to.name, environment: props.instanceEnvironmentName },
			})
		: undefined,
);

// Add says what happens to the new project, remove what happens to the old one.
// Change says both: first the project that was there, then the picked one.
const description = computed(() =>
	[fromLine.value, toLine.value, removesFilesLine.value].filter(Boolean).join(' '),
);

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	emit('update:open', false);
	if (failed.value) emit('outdated');
}

// Prototype: a change is two requests. If the second fails, the environment has no project.
// The backend should swap the project in one step (open question for engineering).
async function confirm() {
	if (isSubmitting.value) return;
	isSubmitting.value = true;
	requestError.value = undefined;
	const context = rootStore.publicApiContext;
	try {
		if (props.from)
			await unlinkProjectFromPromotionEnvironment(context, props.environment.id, props.from.id);
		if (props.to)
			await linkProjectToPromotionEnvironment(context, props.environment.id, props.to.id);
		failed.value = false;
		emit('done', props.to);
	} catch (error) {
		failed.value = true;
		requestError.value = getErrorMessage(error);
		reviewsBlock.value = isOpenReviewsError(error);
	} finally {
		isSubmitting.value = false;
	}
}
</script>

<template>
	<N8nAlertDialog
		:open="open"
		:title="title"
		:description="description"
		:action-label="i18n.baseText(`${key}.dialog.${mode}.confirm`)"
		:cancel-label="i18n.baseText('generic.cancel')"
		:action-variant="mode === 'remove' ? 'destructive' : undefined"
		:loading="isSubmitting"
		size="medium"
		data-test-id="promotion-project-change-dialog"
		@action="confirm"
		@update:open="onOpenChange"
	>
		<template v-if="requestError" #default>
			<N8nCallout theme="danger" data-test-id="promotion-project-change-error">
				{{ requestError }}
				<template v-if="reviewsBlock" #trailingContent>
					<PromotionOpenInboxButton />
				</template>
			</N8nCallout>
		</template>
	</N8nAlertDialog>
</template>
