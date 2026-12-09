import { createComponentRenderer } from '@/__tests__/render';
import ProjectCardBadge from './ProjectCardBadge.vue';
import type { CredentialsResource, WorkflowResource } from '@/Interface';
import type { Project, ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import { ResourceType } from '../projects.utils';
import { truncate } from '@n8n/utils/string/truncate';

const renderComponent = createComponentRenderer(ProjectCardBadge, {
	global: {
		stubs: {
			RouterLink: {
				template: '<div><slot /></div>',
			},
		},
	},
});

describe('ProjectCardBadge', () => {
	it('shows a border by default and can suppress it with breadcrumbs', async function testBadgeBorder() {
		const { getByTestId, rerender } = renderComponent({
			props: {
				resource: {} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				personalProject: null,
			},
			slots: {
				default: '<span data-test-id="breadcrumbs">Folder / Workflow</span>',
			},
		});

		const badge = getByTestId('card-badge');
		expect(badge).toHaveClass('n8n-badge', 'outline');
		expect(badge).toContainElement(getByTestId('breadcrumbs'));

		await rerender({ showBadgeBorder: false });

		expect(badge).toHaveClass('ghost');
		expect(badge).not.toHaveClass('outline');
		expect(getByTestId('breadcrumbs')).toBeVisible();

		await rerender({ showBadgeBorder: true });

		expect(badge).toHaveClass('outline');
		expect(badge).not.toHaveClass('ghost');
	});

	it('should show "Personal" badge if there is no homeProject', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {} as WorkflowResource,
				personalProject: {} as Project,
			},
		});

		expect(getByText('Personal')).toBeVisible();
	});

	it('should show "Personal" badge if homeProject ID equals personalProject ID', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					homeProject: {
						id: '1',
						name: 'John',
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '1',
				} as Project,
			},
		});

		expect(getByText('Personal')).toBeVisible();
	});

	it('should show shared with count', () => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					sharedWithProjects: [{}, {}, {}],
					homeProject: {
						id: '1',
						name: 'John',
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '1',
				} as Project,
			},
		});

		expect(getByText('+3')).toBeVisible();
	});

	test.each([
		['First Last <email@domain.com>', 'First Last'],
		['First Last Third <email@domain.com>', 'First Last Third'],
		['First Last Third Fourth <email@domain.com>', 'First Last Third Fourth'],
		['<email@domain.com>', 'email@domain.com'],
		[' <email@domain.com>', 'email@domain.com'],
		['My project', 'My project'],
		['MyProject', 'MyProject'],
	])('should show the correct owner badge for project name: "%s"', (name, result) => {
		const { getByText } = renderComponent({
			props: {
				resource: {
					homeProject: {
						id: '1',
						name,
					},
				} as WorkflowResource,
				resourceType: ResourceType.Workflow,
				personalProject: {
					id: '2',
				} as Project,
			},
		});
		expect(getByText(truncate(result, 20))).toBeVisible();
	});

	describe('global badge', () => {
		it('should show global badge when global prop is true', () => {
			const { getByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					global: true,
				},
			});

			const globalBadge = getByTestId('credential-global-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveTextContent('Global');
		});

		it('should not show global badge when global prop is false', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					global: false,
				},
			});

			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
		});

		it('should not show global badge when global prop is undefined', () => {
			const { queryByTestId } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
				},
			});

			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
		});

		it('should show both project badge and global badge together', () => {
			const { getByTestId, getByText } = renderComponent({
				props: {
					resource: {
						homeProject: {
							id: '1',
							name: 'Test Project',
						},
					} as WorkflowResource,
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '2',
					} as Project,
					global: true,
				},
			});

			// Project badge should be visible
			expect(getByTestId('card-badge')).toBeVisible();
			expect(getByText('Test Project')).toBeVisible();

			// Global badge should also be visible
			const globalBadge = getByTestId('credential-global-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveTextContent('Global');
		});
	});

	describe('shared credential badges', () => {
		const createProjectSharingData = (id: string, name: string): ProjectSharingData => ({
			id,
			name,
			icon: null,
			type: ProjectTypes.Personal,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
		});

		const createCredentialResource = (
			overrides: Partial<CredentialsResource>,
		): CredentialsResource => ({
			id: 'cred-1',
			name: 'Test Credential',
			resourceType: 'credential',
			type: 'oAuth2Api',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-01T00:00:00.000Z',
			readOnly: false,
			needsSetup: false,
			...overrides,
		});

		it('renders only the project badge for an unshared credential', () => {
			const { getByTestId, queryByTestId, queryByText } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'John'),
						sharedWithProjects: [],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					showBadgeBorder: false,
				},
			});

			expect(getByTestId('card-badge')).toBeVisible();
			expect(queryByTestId('credential-global-badge')).not.toBeInTheDocument();
			expect(queryByTestId('card-count-badge')).not.toBeInTheDocument();
			expect(queryByText(/^\+\d+$/)).not.toBeInTheDocument();
		});

		it('renders the share count as an outline N8nBadge', () => {
			const { getByTestId } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'John'),
						sharedWithProjects: [createProjectSharingData('2', 'Other Project')],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '1',
					} as Project,
					showBadgeBorder: false,
				},
			});

			expect(getByTestId('card-badge')).toBeVisible();

			const countBadge = getByTestId('card-count-badge');
			expect(countBadge).toBeVisible();
			expect(countBadge).toHaveClass('n8n-badge', 'outline');
			expect(countBadge).toHaveTextContent('+1');
		});

		it('renders both global and share count indicators as outline N8nBadge components', () => {
			const { getByTestId } = renderComponent({
				props: {
					resource: createCredentialResource({
						homeProject: createProjectSharingData('1', 'Admin User'),
						sharedWithProjects: [
							createProjectSharingData('2', 'Project A'),
							createProjectSharingData('3', 'Project B'),
							createProjectSharingData('4', 'Project C'),
						],
					}),
					resourceType: ResourceType.Credential,
					resourceTypeLabel: 'credential',
					personalProject: {
						id: '99',
					} as Project,
					showBadgeBorder: false,
					global: true,
				},
			});

			expect(getByTestId('card-badge')).toBeVisible();

			const globalBadge = getByTestId('credential-global-badge');
			const countBadge = getByTestId('card-count-badge');
			expect(globalBadge).toBeVisible();
			expect(globalBadge).toHaveClass('n8n-badge', 'outline');
			expect(globalBadge).toHaveTextContent('Global');
			expect(countBadge).toBeVisible();
			expect(countBadge).toHaveClass('n8n-badge', 'outline');
			expect(countBadge).toHaveTextContent('+3');
		});
	});
});
