import type { AppShieldReport } from '@n8n/api-types';
import type { ComputedRef, InjectionKey } from 'vue';

/**
 * Sends the n8n Shield findings to the Assistant. `null` when the app is not open
 * in the Assistant, so the publish dialog shows no fix button.
 */
export const APP_SHIELD_FIX_KEY: InjectionKey<
	ComputedRef<((report: AppShieldReport) => void) | null>
> = Symbol('appShieldFix');
