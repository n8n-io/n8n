import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { BLOCK_ACCESS_ASSIGNMENT } from '@n8n/api-types';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import type { AllRolesMap } from '@n8n/permissions';
import type { RoleMappingRuleResponse } from '@n8n/rest-api-client/api/roleMappingRule';
import RuleRow from './RuleRow.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { hasPermission } from '@/app/utils/rbac/permissions';

// Expose the grouped instance-role dropdown's items as buttons. The project
// select also uses N8nSelect2 and is covered by the same stub.
// A multiple select emits an array. A single select emits the chosen value.
vi.mock('@n8n/design-system', async (importOriginal) => {
	const original = await importOriginal<object>();
	return {
		...original,
		N8nSelect2: {
			name: 'N8nSelect2',
			props: {
				items: { type: Array, default: () => [] },
				modelValue: { type: [String, Number, Array], default: undefined },
				multiple: { type: Boolean, default: false },
			},
			emits: ['update:modelValue', 'update:open'],
			template: `
				<div>
					<ul>
						<template v-for="entry in items" :key="entry.value || entry.label">
							<template v-if="entry.items">
								<li v-for="item in entry.items" :key="item.value">
									<button
										:data-test-id="'role-' + item.value"
										@click="$emit('update:modelValue', multiple ? [item.value] : item.value)"
									>
										<slot name="item" :item="item" />
									</button>
								</li>
							</template>
							<li v-else-if="entry.value">
								<button
									:data-test-id="'role-' + entry.value"
									@click="$emit('update:modelValue', multiple ? [entry.value] : entry.value)"
								>
									<slot name="item" :item="entry" />
								</button>
							</li>
						</template>
					</ul>
					<slot name="footer" />
				</div>
			`,
		},
		N8nSelect2Item: {
			name: 'N8nSelect2Item',
			template: '<span><slot name="item-label" /><slot name="item-trailing" /></span>',
		},
	};
});

// Stub out heavy sub-components that rely on router / dialogs.
const roleComponentStubs = {
	RoleHoverPopover: { template: '<div><slot /></div>' },
	RoleContactAdminModal: { template: '<div />' },
	CustomRolesUpgradeModal: { template: '<div />' },
};

vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: vi.fn(),
}));

const makeGlobalRole = (
	overrides: Partial<AllRolesMap['global'][number]>,
): AllRolesMap['global'][number] => ({
	slug: 'global:member',
	displayName: 'Member',
	description: null,
	systemRole: true,
	licensed: true,
	roleType: 'global',
	scopes: [],
	...overrides,
});

const pinia = () =>
	createTestingPinia({
		initialState: {
			roles: {
				roles: {
					global: [
						makeGlobalRole({ slug: 'global:admin', displayName: 'Admin' }),
						makeGlobalRole({ slug: 'global:member', displayName: 'Member' }),
					],
					project: [
						{
							slug: 'project:editor',
							displayName: 'Project Editor',
							description: null,
							systemRole: true,
							licensed: true,
							roleType: 'project',
							scopes: [],
						},
					],
					credential: [],
					workflow: [],
					secretsProviderConnection: [],
				},
			},
		},
	});

const makeRule = (overrides: Partial<RoleMappingRuleResponse> = {}): RoleMappingRuleResponse => ({
	id: 'rule-1',
	expression: '',
	role: '',
	type: 'instance',
	order: 0,
	projectIds: [],
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	...overrides,
});

const renderRow = (props: Record<string, unknown>) =>
	createComponentRenderer(RuleRow, {
		pinia: pinia(),
		global: { stubs: roleComponentStubs },
	})({
		props: { priority: 1, ...props },
	});

describe('RuleRow — assign dropdown', () => {
	beforeEach(() => {
		vi.mocked(hasPermission).mockReturnValue(true);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('offers instance roles on an instance rule', () => {
		renderRow({ rule: makeRule({ type: 'instance' }), type: 'instance' });

		expect(screen.getByTestId('role-global:admin')).toBeInTheDocument();
		expect(screen.getByTestId('role-global:member')).toBeInTheDocument();
	});

	it('emits role update with the selected role slug', async () => {
		const { emitted } = renderRow({ rule: makeRule({ type: 'instance' }), type: 'instance' });

		await userEvent.click(screen.getByTestId('role-global:admin'));

		expect(emitted().update[0]).toEqual(['rule-1', { role: 'global:admin' }]);
	});

	it('does not offer Block access on a mapping rule (default condition only)', () => {
		renderRow({ rule: makeRule({ type: 'instance' }), type: 'instance' });

		expect(screen.queryByTestId(`role-${BLOCK_ACCESS_ASSIGNMENT}`)).toBeNull();
	});

	// IAM-2220: Use the English text so the test does not depend on translation key names.
	it('localizes the project label and picker placeholder', ({ onTestFinished }) => {
		const originalLocale = i18nInstance.global.locale.value;
		const messages: Record<string, unknown> = { ...i18nInstance.global.getLocaleMessage('en') };
		for (const [key, text] of Object.entries(messages)) {
			if (text === 'assign') messages[key] = 'attribuer';
			if (text === 'in') messages[key] = 'dans';
			if (text === 'Select proj...') messages[key] = 'Sélectionner un projet...';
		}
		i18nInstance.global.setLocaleMessage('fr-test', messages);
		setLanguage('fr-test');
		onTestFinished(() => {
			setLanguage(originalLocale);
			i18nInstance.global.setLocaleMessage('fr-test', {});
		});

		renderRow({ rule: makeRule({ type: 'project' }), type: 'project' });

		expect(screen.getByText('attribuer')).toBeInTheDocument();
		expect.soft(screen.getByTestId('rule-row')).toHaveTextContent('dans');
		expect
			.soft(screen.getByTestId('rule-project-select'))
			.toHaveAttribute('placeholder', 'Sélectionner un projet...');
	});

	it('does not offer Block access on a project rule', () => {
		renderRow({
			rule: makeRule({ type: 'project' }),
			type: 'project',
			projects: [{ id: 'proj-1', name: 'Project One' }],
		});

		// Project rules use the project-role select, not the instance grouped dropdown.
		expect(screen.queryByTestId(`role-${BLOCK_ACCESS_ASSIGNMENT}`)).toBeNull();
	});
});
