import '@n8n/design-system/style.css';
import '@n8n/design-system/theme.css';
import './styles.css';

import { IconBodyLoaderKey, loadLucideIconBody } from '@n8n/design-system/icons/lucide';
import { N8nPlugin } from '@n8n/design-system/plugin';
import { createApp } from 'vue';

import { setUnauthorizedHandler } from '@/api';
import { useAuth } from '@/composables/useAuth';
import { router } from '@/router';

import App from './App.vue';

setUnauthorizedHandler(() => {
	useAuth().clearSession();
	if (router.currentRoute.value.name !== 'signin') {
		void router.push({ name: 'signin', query: { redirect: router.currentRoute.value.fullPath } });
	}
});

const app = createApp(App);
app.use(N8nPlugin, {});
app.provide(IconBodyLoaderKey, loadLucideIconBody);
app.use(router);
app.mount('#app');
