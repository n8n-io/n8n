import { createRequire } from 'node:module';
import { defineConfig } from 'oxlint';
import { baseConfig } from './base.js';

const require = createRequire(import.meta.url);
const testingLibrary = {
	name: 'testing-library',
	specifier: require.resolve('eslint-plugin-testing-library'),
};
const localRulesPlugin = {
	name: 'n8n-local-rules',
	specifier: require.resolve('@n8n/eslint-config/plugin'),
};

/**
 * The root entry point of `@n8n/tournament` holds the legacy function evaluator
 * (`new Function`). Include this in `paths` in any frontend package config that
 * sets `no-restricted-imports`, because an override replaces the rule options
 * instead of merging them.
 *
 * The only exception is `packages/frontend/editor-ui/src/app/init/legacyExpressionEvaluator.ts`,
 * configured in `packages/frontend/editor-ui/oxlint.config.mts`.
 */
export const tournamentRootImport = {
	name: '@n8n/tournament',
	message:
		'The root entry point of @n8n/tournament holds the legacy function evaluator (new Function). Import helpers from @n8n/tournament/transform instead.',
};

export const frontendConfig = defineConfig({
	extends: [baseConfig],
	plugins: ['vue'],
	jsPlugins: [
		{
			name: '@n8n/design-system',
			specifier: require.resolve('@n8n/eslint-plugin-design-system'),
		},
	],
	env: { browser: true, node: true },
	rules: {
		'@stylistic/member-delimiter-style': 'off',
		'unicorn/filename-case': 'off',
		'@n8n/design-system/no-direct-component-imports': 'error',
		'@n8n/design-system/no-removed-components': 'error',
		'typescript/no-deprecated': 'off',
		// The base layer leaves this rule off, because its fixer can remove an
		// import that `emitDecoratorMetadata` needs. No frontend package uses decorators.
		'typescript/consistent-type-imports': ['error', { disallowTypeAnnotations: false }],
		// Oxlint reads `./X.vue?raw` as a second import of `./X.vue`. import-x
		// resolves them to different modules, so a Vite query import is not a duplicate.
		'import/no-duplicates': ['error', { considerQueryString: true }],
		'no-restricted-imports': ['error', { paths: [tournamentRootImport] }],
		// Expression.resolveWithoutWorkflow always runs the legacy evaluator.
		// Omit `object` so aliased and namespace imports of `Expression` fail too.
		'no-restricted-properties': [
			'error',
			{
				property: 'resolveWithoutWorkflow',
				message:
					'Expression.resolveWithoutWorkflow always runs the legacy evaluator. Use Expression.withStandaloneResolver instead.',
			},
		],

		// The script-side rules of `eslint-plugin-vue`. They also check
		// `defineComponent` objects in `.ts` files, so they apply to every file.
		// Vize checks the templates (`@n8n/oxlint-config/vize`).
		'vue/no-arrow-functions-in-watch': 'error',
		'vue/no-async-in-computed-properties': 'error',
		'vue/no-computed-properties-in-data': 'error',
		'vue/no-deprecated-data-object-declaration': 'error',
		'vue/no-deprecated-delete-set': 'error',
		'vue/no-deprecated-destroyed-lifecycle': 'error',
		'vue/no-deprecated-events-api': 'error',
		'vue/no-deprecated-model-definition': 'error',
		'vue/no-deprecated-props-default-this': 'error',
		'vue/no-deprecated-vue-config-keycodes': 'error',
		'vue/no-dupe-keys': 'error',
		'vue/no-export-in-script-setup': 'error',
		'vue/no-expose-after-await': 'error',
		'vue/no-lifecycle-after-await': 'error',
		'vue/no-reserved-keys': 'error',
		'vue/no-reserved-props': 'error',
		'vue/no-shared-component-data': 'error',
		'vue/no-side-effects-in-computed-properties': 'error',
		'vue/no-watch-after-await': 'error',
		'vue/prefer-import-from-vue': 'error',
		// ESLint's default options. The `**/*.vue` override below sets n8n's options.
		'vue/no-reserved-component-names': 'error',
		'vue/require-prop-type-constructor': 'error',
		'vue/require-render-return': 'error',
		'vue/require-slots-as-functions': 'error',
		'vue/return-in-computed-property': 'error',
		'vue/return-in-emits-validator': 'error',
		'vue/valid-define-emits': 'error',
		'vue/valid-define-options': 'error',
		'vue/valid-define-props': 'error',
		'vue/valid-next-tick': 'error',
	},
	overrides: [
		{
			files: ['**/*.test.ts', '**/*.spec.ts'],
			jsPlugins: [testingLibrary],
			rules: {
				'testing-library/no-wait-for-side-effects': 'error',
				'testing-library/no-wait-for-multiple-assertions': 'error',
			},
		},
		// Remove each legacy path when its warnings are fixed. All other suites fail on errors.
		{
			files: [
				'src/components/N8nDatatable/Datatable.test.ts',
				'src/components/N8nPagination/Pagination.test.ts',
				'src/components/N8nUserSelect/UserSelect.test.ts',
				'src/features/execution/logs/components/LogsPanel.test.ts',
				'src/features/workflows/workflowHistory/components/WorkflowVersionFormModal.test.ts',
			],
			jsPlugins: [testingLibrary],
			rules: { 'testing-library/no-wait-for-side-effects': 'warn' },
		},
		{
			files: [
				'src/SettingsMCPView.test.ts',
				'src/components/MCPWorkflowsSelect.test.ts',
				'src/components/N8nContextMenu/ContextMenu.test.ts',
				'src/components/N8nDataTableServer/N8nDataTableServer.test.ts',
				'src/components/N8nDropdownMenu/DropdownMenu.test.ts',
				'src/components/N8nDropdownMenu/DropdownMenu.utils.test.ts',
				'src/features/agents/__tests__/AgentChatSafeTesting.test.ts',
				'src/features/ai/chatHub/components/ChatHubArtifactViewer.test.ts',
				'src/features/core/auth/views/SigninView.test.ts',
				'src/features/credentials/components/CredentialEdit/CredentialEdit.test.ts',
				'src/features/execution/executions/components/ConcurrentExecutionsHeader.test.ts',
				'src/features/execution/executions/components/ExecutionsFilter.test.ts',
				'src/features/integrations/sourceControl.ee/components/SourceControlPushModal.test.ts',
				'src/features/ndv/parameters/components/ExpressionEditModal.test.ts',
				'src/features/ndv/parameters/components/FixedCollection/FixedCollectionParameterLegacy.test.ts',
				'src/features/ndv/parameters/components/ParameterInput.test.ts',
				'src/features/ndv/runData/components/BinaryDataViewModal.test.ts',
				'src/features/ndv/runData/components/RunInfo.test.ts',
				'src/features/ndv/runData/components/VirtualSchema.test.ts',
				'src/features/settings/migrationReport/MigrationRuleDetail.test.ts',
				'src/features/settings/migrationReport/MigrationRules.test.ts',
				'src/features/settings/usage/views/SettingsUsageAndPlan.test.ts',
				'src/features/settings/users/views/SettingsUsersView.test.ts',
				'src/features/workflows/canvas/components/elements/nodes/render-types/parts/CanvasNodeTooltip.test.ts',
				'src/features/workflows/components/WorkflowSettings/WorkflowSettings.test.ts',
				'src/features/workflows/workflowHistory/views/WorkflowHistory.test.ts',
				'src/useToast.test.ts',
				'src/v2/components/Combobox/Combobox.test.ts',
				'src/v2/components/Select/Select.test.ts',
				'src/v2/components/TagsInput/TagsInput.test.ts',
			],
			jsPlugins: [testingLibrary],
			rules: { 'testing-library/no-wait-for-multiple-assertions': 'warn' },
		},
		{
			files: ['**/*.test.ts', '**/test/**/*.ts', '**/__tests__/**/*.ts', '**/*.stories.ts'],
			jsPlugins: [localRulesPlugin],
			rules: {
				// TODO: remove these
				'n8n-local-rules/no-internal-package-import': 'warn',
			},
		},
		{
			files: ['**/*.vue'],
			// An override that names a jsPlugin rule must re-declare the plugin.
			jsPlugins: [
				localRulesPlugin,
				{
					name: '@n8n/design-system',
					specifier: require.resolve('@n8n/eslint-plugin-design-system'),
				},
			],
			rules: {
				'constructor-super': 'error',
				'getter-return': 'error',
				'no-class-assign': 'error',
				'no-const-assign': 'error',
				'no-dupe-class-members': 'error',
				'no-dupe-keys': 'error',
				'no-func-assign': 'error',
				'no-import-assign': 'error',
				'no-new-native-nonconstructor': 'error',
				'no-obj-calls': 'error',
				'no-redeclare': 'error',
				'no-setter-return': 'error',
				'no-this-before-super': 'error',
				'no-unreachable': 'error',
				'no-unsafe-negation': 'error',
				'no-with': 'error',
				'unused-imports/no-unused-imports': 'off',
				'vue/define-emits-declaration': ['error', 'type-literal'],
				'vue/no-reserved-component-names': [
					'error',
					{ disallowVueBuiltInComponents: true, disallowVue3BuiltInComponents: false },
				],
				'vue/prop-name-casing': ['error', 'camelCase'],
				'n8n-local-rules/require-macro-variable-name': 'error',
				// Oxlint runs it only on an SFC with a `<script>` block.
				'@n8n/design-system/require-teleported-tooltip-in-dropdown': 'error',

				// TODO: remove these
				'vue/no-side-effects-in-computed-properties': 'warn',
				'vue/return-in-computed-property': 'warn',
				'n8n-local-rules/no-internal-package-import': 'warn',
			},
		},
	],
});

export default frontendConfig;
