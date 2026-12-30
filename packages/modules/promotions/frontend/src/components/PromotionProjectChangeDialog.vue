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

const props = defineProps<{
	open: boolean;
	environment: PromotionEnvironmentSummary;
	from?: PromotionEnvironmentProject;
	to?: PromotionEnvironmentProject;
	/** The default environment of the same direction. */
	defaultEnvironmentName?: string;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	done: [stillInEnvironmentRepository: boolean, stillInDefaultRepository: boolean];
	/** Emitted on close after a failure, because the server can have saved a part. */
	outdated: [];
}>();

const i18n = useI18n();
const rootStore = useRootStore();

const isSubmitting = ref(false);
const requestError = ref<string>();
const reviewsBlock = ref(false);
const failed = ref(false);
/** The old project left the environment, but the new one was not added. */
const fromRemoved = ref(false);
const stillInEnvironmentRepository = ref(false);

const key = 'settings.promotions.projectEnvironments.project';
const isPromote = computed(() => props.environment.direction === 'promote');
const mode = computed(() => (!props.from ? 'add' : !props.to ? 'remove' : 'change'));

const title = computed(() =>
	i18n.baseText(`${key}.dialog.${mode.value}.title`, {
		interpolate: {
			project: (props.to ?? props.from)?.name ?? '',
			environment: props.environment.name,
		},
	}),
);

const fromLine = computed(() => {
	if (!props.from || fromRemoved.value) return undefined;
	const effect = props.defaultEnvironmentName
		? i18n.baseText(isPromote.value ? `${key}.effect.from.promote` : `${key}.effect.from.apply`, {
				interpolate: { project: props.from.name, environment: props.defaultEnvironmentName },
			})
		: i18n.baseText(
				isPromote.value ? `${key}.effect.from.none.promote` : `${key}.effect.from.none.apply`,
				{ interpolate: { project: props.from.name } },
			);
	const repository = isPromote.value
		? i18n.baseText(`${key}.effect.to.removesFiles`, {
				interpolate: { project: props.from.name, environment: props.environment.name },
			})
		: i18n.baseText(`${key}.effect.repository`);
	return `${effect} ${repository}`;
});

const toLine = computed(() =>
	props.to
		? i18n.baseText(isPromote.value ? `${key}.effect.to.promote` : `${key}.effect.to.apply`, {
				interpolate: { project: props.to.name, environment: props.environment.name },
			})
		: undefined,
);

// A Promote link removes the project's files from the default repository, on add and on change.
const removesFilesLine = computed(() =>
	isPromote.value && props.to && props.defaultEnvironmentName
		? i18n.baseText(`${key}.effect.to.removesFiles`, {
				interpolate: { project: props.to.name, environment: props.defaultEnvironmentName },
			})
		: undefined,
);

const description = computed(() =>
	[fromLine.value, toLine.value, removesFilesLine.value].filter(Boolean).join(' '),
);

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	emit('update:open', false);
	if (failed.value) emit('outdated');
}

// The server has no swap, so a change removes the old project, then adds the new one.
async function confirm() {
	if (isSubmitting.value) return;
	isSubmitting.value = true;
	requestError.value = undefined;
	const context = rootStore.publicApiContext;
	try {
		if (props.from && !fromRemoved.value) {
			const { warnings = [] } = await unlinkProjectFromPromotionEnvironment(
				context,
				props.environment.id,
				props.from.id,
			);
			stillInEnvironmentRepository.value = warnings.length > 0;
			fromRemoved.value = !!props.to;
		}
		const linked = props.to
			? await linkProjectToPromotionEnvironment(context, props.environment.id, props.to.id)
			: undefined;
		failed.value = false;
		emit('done', stillInEnvironmentRepository.value, (linked?.warnings ?? []).length > 0);
	} catch (error) {
		failed.value = true;
		const reason = getErrorMessage(error);
		requestError.value =
			fromRemoved.value && props.from && props.to
				? [
						i18n.baseText(`${key}.dialog.partial`, {
							interpolate: {
								old: props.from.name,
								new: props.to.name,
								environment: props.environment.name,
								reason,
							},
						}),
						stillInEnvironmentRepository.value &&
							i18n.baseText('settings.promotions.projectEnvironments.toast.removed.notRemoved', {
								interpolate: { project: props.from.name, environment: props.environment.name },
							}),
					]
						.filter(Boolean)
						.join(' ')
				: reason;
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
