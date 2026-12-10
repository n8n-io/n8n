<script setup lang="ts">
import { isPromotionGitHostType } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nAlertDialog, N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { computed, ref } from 'vue';

import { isOpenReviewsError } from '../promotionErrors';
import {
	deletePromotionEnvironment,
	deleteProviderIfUnused,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';
import PromotionOpenInboxButton from './PromotionOpenInboxButton.vue';

const props = defineProps<{
	open: boolean;
	environment: PromotionEnvironmentSummary;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	removed: [];
	/** Emitted on close after a failed removal, because the server can have done part of it. */
	outdated: [];
}>();

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const isSubmitting = ref(false);
const requestError = ref<string>();
const reviewsBlock = ref(false);
const removalFailed = ref(false);

const projectNames = computed(() =>
	props.environment.projects.map((project) => project.name).join(', '),
);

// Only a Promote environment on a Git host has promotion reviews to close. Reviews that hold a
// linked project stop the removal instead.
const message = computed(() => {
	const { direction, provider, projects, name } = props.environment;
	if (direction !== 'promote' || !isPromotionGitHostType(provider.type)) {
		return i18n.baseText('settings.promotions.environment.remove.confirm.message', {
			interpolate: { name },
		});
	}
	if (projects.length === 0) {
		return i18n.baseText('settings.promotions.environment.remove.confirm.message.gitHost', {
			interpolate: { name },
		});
	}
	return i18n.baseText('settings.promotions.environment.remove.confirm.message.gitHost.linked', {
		interpolate: { name, project: projectNames.value },
	});
});

const linkedProjectText = computed(() => {
	const { projects, direction } = props.environment;
	if (projects.length === 0) return undefined;
	return i18n.baseText(
		direction === 'promote'
			? 'settings.promotions.environment.remove.confirm.linked.promote'
			: 'settings.promotions.environment.remove.confirm.linked.apply',
		{
			adjustToNumber: projects.length,
			interpolate: { project: projectNames.value },
		},
	);
});

const hasBody = computed(
	() => linkedProjectText.value !== undefined || requestError.value !== undefined,
);

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	emit('update:open', false);
	if (removalFailed.value) emit('outdated');
}

async function remove() {
	if (isSubmitting.value) return;
	isSubmitting.value = true;
	requestError.value = undefined;
	const context = rootStore.publicApiContext;
	try {
		try {
			await deletePromotionEnvironment(context, props.environment.id);
		} catch (error) {
			if (!(error instanceof ResponseError && error.httpStatusCode === 404)) {
				removalFailed.value = true;
				requestError.value = getErrorMessage(error);
				reviewsBlock.value = isOpenReviewsError(error);
				return;
			}
		}
		try {
			await deleteProviderIfUnused(context, props.environment.provider.id);
		} catch (error) {
			toast.showError(error, i18n.baseText('settings.promotions.provider.toast.error.delete'));
		}
	} finally {
		isSubmitting.value = false;
	}
	emit('removed');
}
</script>

<template>
	<N8nAlertDialog
		:open="open"
		:title="i18n.baseText('settings.promotions.environment.remove.confirm.title')"
		:description="message"
		:action-label="i18n.baseText('settings.promotions.environment.remove.confirm.button')"
		:cancel-label="i18n.baseText('generic.cancel')"
		action-variant="destructive"
		:loading="isSubmitting"
		size="medium"
		data-test-id="promotion-environment-remove-dialog"
		@action="remove"
		@update:open="onOpenChange"
	>
		<template v-if="hasBody" #default>
			<div :class="$style.body">
				<template v-if="linkedProjectText">
					<N8nText color="text-base">{{ linkedProjectText }}</N8nText>
					<N8nCallout v-if="environment.direction === 'apply'" theme="warning" role="note">
						{{ i18n.baseText('settings.promotions.projectEnvironments.repositoriesWarning') }}
					</N8nCallout>
				</template>
				<N8nCallout
					v-if="requestError"
					theme="danger"
					data-test-id="promotion-environment-remove-error"
				>
					{{ requestError }}
					<template v-if="reviewsBlock" #trailingContent>
						<PromotionOpenInboxButton />
					</template>
				</N8nCallout>
			</div>
		</template>
	</N8nAlertDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}
</style>
