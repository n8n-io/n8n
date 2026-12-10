import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { Role } from '@n8n/permissions';
import RoleSelectDropdown from './RoleSelectDropdown.vue';

const mockPush = vi.fn();
const mockTrack = vi.fn();

vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');
	return {
		...actual,
		useRouter: () => ({
			push: mockPush,
		}),
	};
});

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({
		track: mockTrack,
	}),
}));

const mockSystemRoles: Role[] = [
	{
		slug: 'project:viewer',
		displayName: 'Project Viewer',
		description: 'Can view workflows and executions',
		systemRole: true,
		licensed: true,
		roleType: 'project',
		scopes: [],
	},
	{
		slug: 'project:chatUser',
		displayName: 'Project Chat User',
		description: 'Can chat with agents',
		systemRole: true,
		licensed: true,
		roleType: 'project',
		scopes: [],
	},
	{
		slug: 'project:editor',
		displayName: 'Project Editor',
		description: 'Can edit workflows and credentials',
		systemRole: true,
		licensed: true,
		roleType: 'project',
		scopes: [],
	},
	{
		slug: 'project:admin',
		displayName: 'Project Admin',
		description: 'Can manage project settings and members',
		systemRole: true,
		licensed: true,
		roleType: 'project',
		scopes: [],
	},
];

const renderComponent = createComponentRenderer(RoleSelectDropdown, {
	props: {
		systemRoles: mockSystemRoles,
		customRoles: [],
		currentRole: 'project:viewer',
		hasCustomRolesLicense: true,
		canManageRoles: true,
		addCustomRoleRouteName: 'ProjectNewRoleView',
	},
});

describe('RoleSelectDropdown', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia();
	});

	it('should size the dropdown menu to fit its content when opened', async () => {
		const user = userEvent.setup();
		const { getByTestId } = renderComponent();

		await user.click(getByTestId('role-dropdown'));

		const content = screen.getByTestId('select-content');
		expect(content).toHaveAttribute('data-menu-width', 'content');
		expect(screen.getByText('Project Chat User')).toBeInTheDocument();
		expect(screen.getByText('Project Editor')).toBeInTheDocument();
		expect(screen.getByText('Project Admin')).toBeInTheDocument();
	});

	it('should emit update:role when a licensed role is selected', async () => {
		const user = userEvent.setup();
		const { getByTestId, emitted } = renderComponent();

		await user.click(getByTestId('role-dropdown'));
		await user.click(screen.getByText('Project Editor'));

		expect(emitted('update:role')).toEqual([['project:editor']]);
	});
});
