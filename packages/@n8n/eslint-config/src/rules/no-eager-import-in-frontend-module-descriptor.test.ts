import { RuleTester } from '@typescript-eslint/rule-tester';
import { NoEagerImportInFrontendModuleDescriptorRule } from './no-eager-import-in-frontend-module-descriptor.js';

const ruleTester = new RuleTester();

ruleTester.run(
	'no-eager-import-in-frontend-module-descriptor',
	NoEagerImportInFrontendModuleDescriptorRule,
	{
		valid: [
			{
				code: `
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import { VIEWS } from '@n8n/frontend-constants/views';
import { RouterView } from 'vue-router';
import { MY_VIEW } from './my-feature.constants';

const MyView = async () => await import('./views/MyView.vue');

export const MyFeatureModule = defineFrontendModule({ id: 'my-feature' });`,
			},
			{
				// A guard reads the store after the shell installs Pinia.
				code: `
const guard = async () => {
	const { useMyFeatureStore } = await import('./my-feature.store');
	return useMyFeatureStore().isEnabled;
};`,
			},
			{ code: "import type { MyFeatureState } from './my-feature.store';" },
			{ code: "import { type MyFeatureState } from './stores/my-feature.store';" },
			{ code: "import type MyView from './views/MyView.vue';" },
			{ code: "export type { MyFeatureState } from './my-feature.store';" },
			// A platform store is in the entry bundle before the descriptor loads.
			{ code: "import { useRBACStore } from '@n8n/stores/rbac.store';" },
			{ code: "import { storeHelpers } from './storeHelpers';" },
		],
		invalid: [
			{
				code: "import MyView from './views/MyView.vue';",
				errors: [{ messageId: 'lazyComponent' }],
			},
			{
				code: "import N8nButton from '@n8n/design-system/components/N8nButton/Button.vue';",
				errors: [{ messageId: 'lazyComponent' }],
			},
			{
				code: "import template from './views/MyView.vue?raw';",
				errors: [{ messageId: 'lazyComponent' }],
			},
			{
				code: "import { useMyFeatureStore } from './my-feature.store';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "import { useMyFeatureStore } from './my-feature.store.ts';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "import { useMyFeatureStore } from './stores/myFeature';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "import { useMyFeatureStore, type MyFeatureState } from '../stores/my-feature.store';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "import './my-feature.store';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "export { useMyFeatureStore } from './my-feature.store';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "export * from './my-feature.store';",
				errors: [{ messageId: 'lazyStore' }],
			},
			{
				code: "export { default as MyView } from './views/MyView.vue';",
				errors: [{ messageId: 'lazyComponent' }],
			},
		],
	},
);
