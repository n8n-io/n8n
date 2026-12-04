import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

/**
 * After a sign-in to a service or to n8n, the server sends the browser back with
 * `?oauth=connected` and `connection=<id>` or `instance=<id>`, or with `?oauthError=<message>`.
 * Shows the result once and clears the query.
 */
export function useOAuthReturn(
	onConnected?: (id: string, kind: 'connection' | 'instance') => void | Promise<void>,
	/** `false` when `onConnected` shows its own result. */
	showSuccessToast = true,
) {
	const route = useRoute();
	const router = useRouter();
	const { showError, showSuccess } = useToast();

	onMounted(async () => {
		const { oauth, oauthError, connection, instance, ...rest } = route.query;
		if (oauth === undefined && oauthError === undefined) return;
		if (typeof oauthError === 'string') showError(oauthError, t('oauthReturn.failed'));
		if (oauth === 'connected' && typeof connection === 'string') {
			if (showSuccessToast) showSuccess(t('oauthReturn.connected'));
			await onConnected?.(connection, 'connection');
		} else if (oauth === 'connected' && typeof instance === 'string') {
			if (showSuccessToast) showSuccess(t('oauthReturn.connected'));
			await onConnected?.(instance, 'instance');
		}
		await router.replace({ query: rest });
	});
}
