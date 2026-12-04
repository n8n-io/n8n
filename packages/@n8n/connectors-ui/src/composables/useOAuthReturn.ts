import { onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

/**
 * After a sign-in to a service, the server sends the browser back with
 * `?oauth=connected` or `?oauthError=<message>`. Shows the result once and clears the query.
 */
export function useOAuthReturn(onConnected?: () => void | Promise<void>) {
	const route = useRoute();
	const router = useRouter();
	const { showError, showSuccess } = useToast();

	onMounted(async () => {
		const { oauth, oauthError, connection, ...rest } = route.query;
		if (oauth === undefined && oauthError === undefined) return;
		if (typeof oauthError === 'string') showError(oauthError, t('oauthReturn.failed'));
		if (oauth === 'connected' && typeof connection === 'string') {
			showSuccess(t('oauthReturn.connected'));
			await onConnected?.();
		}
		await router.replace({ query: rest });
	});
}
