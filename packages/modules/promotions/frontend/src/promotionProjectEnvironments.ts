import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';

import { getPromotionSettings } from './promotions.api';

/** The release gate and the manage scope. The stored setting needs a request. */
export const projectEnvironmentsAvailable = () =>
	useSettingsStore().moduleSettings.promotions?.projectEnvironmentsAvailable === true &&
	useRBACStore().hasScope('promotions:manageEnvironments');

/** A failed settings request counts as off. */
export async function projectEnvironmentsEnabled(): Promise<boolean> {
	if (!projectEnvironmentsAvailable()) return false;
	try {
		return (await getPromotionSettings(useRootStore().publicApiContext)).projectEnvironments;
	} catch {
		return false;
	}
}
