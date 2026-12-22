<script setup lang="ts">
import { isPromotionGitHostType } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nAlertDialog, N8nCallout } from '@n8n/design-system';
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
	removed: [stillInRepository: boolean];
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
const hasProjects = computed(() => props.environment.projects.length > 0);
const isPromote = computed(() => props.environment.direction === 'promote');

const message = computed(() => {
	const { provider, name } = props.environment;
	if (hasProjects.value) {
		return i18n.baseText(
			isPromote.value
				? 'settings.promotions.environment.remove.confirm.project.promote'
				: 'settings.promotions.environment.remove.confirm.project.apply',
			{ interpolate: { project: projectNames.value, environment: props.environment.name } },
		);
	}
	if (!isPromote.value || !isPromotionGitHostType(provider.type)) {
		return i18n.baseText('settings.promotions.environment.remove.confirm.message', {
			interpolate: { name },
		});
	}
	return i18n.baseText('settings.promotions.environment.remove.confirm.message.gitHost', {
		interpolate: { name },
	});
});

const hasBody = computed(() => hasProjects.value || requestError.value !== undefined);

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
	let stillInRepository = false;
	try {
		try {
			const { warnings = [] } = await deletePromotionEnvironment(context, props.environment.id);
			stillInRepository = warnings.length > 0;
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
	emit('removed', stillInRepository);
}
</script>

<template>
	<N8nAlertDialog
		:open="open"
		:title="
			i18n.baseText('settings.promotions.environment.remove.confirm.title.named', {
				interpolate: { environment: environment.name },
			})
		"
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
				<N8nCallout v-if="hasProjects" theme="info" role="note">
					{{
						i18n.baseText(
							isPromote
								? 'settings.promotions.projectEnvironments.otherInstance.promote'
								: 'settings.promotions.projectEnvironments.otherInstance.apply',
							{ interpolate: { project: projectNames } },
						)
					}}
				</N8nCallout>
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
