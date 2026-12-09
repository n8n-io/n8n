import type { SecurityCenterAffectedWorkflow } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { ref, toValue, type MaybeRefOrGetter } from 'vue';
import { useBannersStore } from '@/features/shared/banners/banners.store';

interface SecurityRuleFixOptions {
	ruleId: MaybeRefOrGetter<string>;
	/** Runs after the backend answered, also when the fix failed for some workflows. */
	onFixed: () => Promise<void> | void;
}

/** Confirms and runs the fix of a security rule, from the item view. */
export function useSecurityRuleFix({ ruleId, onFixed }: SecurityRuleFixOptions) {
	const i18n = useI18n();
	const toast = useToast();
	const rootStore = useRootStore();
	const settingsStore = useSettingsStore();
	const bannersStore = useBannersStore();

	// The open confirmation, with the workflows that the fix changes.
	const fixDialog = ref<{
		workflows: SecurityCenterAffectedWorkflow[];
		unpublishesWorkflows: boolean;
	}>();
	const isFixing = ref(false);

	/** A fix that unpublishes changes only the published workflows. Another fix changes them all. */
	function openFixDialog(
		affectedWorkflows: SecurityCenterAffectedWorkflow[],
		unpublishesWorkflows: boolean,
	) {
		fixDialog.value = {
			workflows: unpublishesWorkflows
				? affectedWorkflows.filter((workflow) => workflow.active && !workflow.isArchived)
				: affectedWorkflows,
			unpublishesWorkflows,
		};
	}

	function closeFixDialog() {
		fixDialog.value = undefined;
	}

	async function runFix() {
		// Read before the dialog closes.
		const unpublishes = fixDialog.value?.unpublishesWorkflows ?? false;
		isFixing.value = true;
		try {
			const result = await securityCenterApi.fixSecurityRule(
				rootStore.restApiContext,
				toValue(ruleId),
			);

			if (result.fixed) {
				const count = result.fixedWorkflowIds.length;
				toast.showMessage({
					type: 'success',
					title: i18n.baseText('settings.securityCenter.fix.success'),
					message:
						count > 0
							? i18n.baseText(
									unpublishes
										? 'settings.securityCenter.fix.success.unpublished'
										: 'settings.securityCenter.fix.success.fixed',
									{
										adjustToNumber: count,
										interpolate: { count: String(count) },
									},
								)
							: undefined,
				});
			} else {
				const count = result.failedWorkflowIds.length;
				toast.showMessage({
					type: 'error',
					title: i18n.baseText('settings.securityCenter.fix.partial.title', {
						adjustToNumber: count,
						interpolate: { count: String(count) },
					}),
					message: i18n.baseText('settings.securityCenter.fix.partial.message'),
				});
			}
		} catch (error) {
			toast.showError(error, i18n.baseText('settings.securityCenter.fix.error'));
			return;
		} finally {
			isFixing.value = false;
		}

		// A fixed rule has no banner in the module settings anymore, so reloading them removes it.
		try {
			await settingsStore.getModuleSettings();
			bannersStore.loadSecurityRuleBanners();
		} catch {
			// The banner stays until the next page load. The fix itself succeeded.
		}
		await onFixed();
	}

	return { fixDialog, isFixing, openFixDialog, closeFixDialog, runFix };
}
