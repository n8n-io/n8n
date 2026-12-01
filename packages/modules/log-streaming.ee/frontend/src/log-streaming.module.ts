import { VIEWS } from '@n8n/frontend-constants/views';
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import { i18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';

import { LOG_STREAMING_MODALS } from './modals';

/**
 * Keep this file import-light. Views and modals load lazily, and stores are read only inside
 * getters, never at module scope: a top-level store read pulls the whole module into the boot
 * chunk, also when the module is disabled.
 */
const SettingsLogStreamingView = async () => await import('./views/SettingsLogStreamingView.vue');
const LogStreamingPlaceholderView = async () =>
	await import('./views/LogStreamingPlaceholderView.vue');

// The backend module is inactive on an unlicensed instance. The placeholder shows the paywall.
// A licensed instance that turned the module off sees nothing.
export const LogStreamingModule = defineFrontendModule({
	id: 'log-streaming',
	name: 'Log streaming',
	description: 'Send n8n events to external destinations',
	icon: 'satellite-dish',
	modals: LOG_STREAMING_MODALS,
	placeholderPage: {
		licenseFlag: 'logStreaming',
		component: LogStreamingPlaceholderView,
	},
	settingsPages: [
		{
			id: 'settings-log-streaming',
			order: 40,
			section: 'operations',
			icon: 'satellite-dish',
			get label() {
				return i18n.baseText('settings.log-streaming');
			},
			position: 'top',
			route: { to: { name: VIEWS.LOG_STREAMING_SETTINGS } },
			get available() {
				return useRBACStore().hasScope('logStreaming:manage');
			},
		},
	],
	routes: [
		{
			path: 'log-streaming',
			name: VIEWS.LOG_STREAMING_SETTINGS,
			component: SettingsLogStreamingView,
			meta: {
				middleware: ['authenticated', 'rbac'],
				middlewareOptions: {
					rbac: {
						scope: 'logStreaming:manage',
					},
				},
				telemetry: {
					pageCategory: 'settings',
				},
			},
		},
	],
});
