import { IconBodyLoaderKey, loadLucideIconBody } from '@n8n/design-system/icons/lucide';
import { N8nPlugin } from '@n8n/design-system/plugin';
import type { App } from 'vue';

/**
 * Sets up each Vue island. Design system components need the directives, such as `v-n8n-html`,
 * and an icon loader, because the docs use the design system source and not its built `dist`.
 */
export default function setupApp(app: App) {
	app.use(N8nPlugin, {});
	app.provide(IconBodyLoaderKey, loadLucideIconBody);
}
