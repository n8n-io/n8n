import { isPromotionGitHostType } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useMessage } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';

import {
	deletePromotionEnvironment,
	deleteProviderIfUnused,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';

export function usePromotionEnvironmentRemoval() {
	const i18n = useI18n();
	const toast = useToast();
	const message = useMessage();
	const rootStore = useRootStore();

	/** Asks first. Returns true when the environment is gone. */
	async function removeEnvironment(
		environment: PromotionEnvironmentSummary,
		onConfirmed?: () => void,
	): Promise<boolean> {
		// Only a Promote environment on a Git host has promotion reviews to close.
		const hasReviews =
			environment.direction === 'promote' && isPromotionGitHostType(environment.provider.type);
		const messageKey = hasReviews
			? 'settings.promotions.environment.remove.confirm.message.gitHost'
			: 'settings.promotions.environment.remove.confirm.message';
		const confirmed = await message.confirm(
			i18n.baseText(messageKey, { interpolate: { name: environment.name } }),
			i18n.baseText('settings.promotions.environment.remove.confirm.title'),
			{
				confirmButtonText: i18n.baseText('settings.promotions.environment.remove.confirm.button'),
				cancelButtonText: i18n.baseText('generic.cancel'),
				customClass: 'el-message-box--destructive',
				showClose: true,
			},
		);
		if (confirmed !== 'confirm') return false;
		onConfirmed?.();

		const context = rootStore.publicApiContext;
		try {
			await deletePromotionEnvironment(context, environment.id);
		} catch (error) {
			if (!(error instanceof ResponseError && error.httpStatusCode === 404)) {
				toast.showError(error, i18n.baseText('settings.promotions.environment.toast.error.remove'));
				return false;
			}
		}
		try {
			await deleteProviderIfUnused(context, environment.provider.id);
		} catch (error) {
			toast.showError(error, i18n.baseText('settings.promotions.provider.toast.error.delete'));
		}
		return true;
	}

	return { removeEnvironment };
}
