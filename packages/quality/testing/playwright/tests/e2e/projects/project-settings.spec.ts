import { nanoid } from 'nanoid';

import { INSTANCE_ADMIN_CREDENTIALS, INSTANCE_OWNER_CREDENTIALS } from '../../../config/test-users';
import { test, expect } from '../../../fixtures/base';

test.describe(
	'Project Settings - Member Management',
	{
		annotation: [{ type: 'owner', description: 'Identity & Access' }],
	},
	() => {
		test('should allow project admin to search and add a member to the project @auth:owner', async ({
			n8n,
			api,
		}) => {
			const projectAdmin = await api.publicApi.createUser({
				email: `proj-admin-${nanoid()}@test.com`.toLowerCase(),
				firstName: 'Project',
				lastName: 'Admin',
			});
			const invitee = await api.publicApi.createUser({
				email: `invitee-${nanoid()}@test.com`.toLowerCase(),
				firstName: 'New',
				lastName: 'Invitee',
			});

			const project = await api.projects.createProject(`PA Invite ${nanoid(8)}`);
			await api.projects.addUserToProject(project.id, projectAdmin.id, 'project:admin');

			const adminN8n = await n8n.start.withUser(projectAdmin);
			await adminN8n.navigate.toProjectSettings(project.id, 'members');

			await adminN8n.projectSettings.searchForMember('Invitee');
			await adminN8n.projectSettings.getVisiblePopoverOption(invitee.email).click();

			await expect(adminN8n.projectSettings.getMembersTable()).toContainText(invitee.email);
			await expect(adminN8n.notifications.getSuccessNotifications().first()).toBeVisible();
		});

		test('should show instance owners and admins as permanent members @auth:owner', async ({
			n8n,
			api,
		}) => {
			const projectAdmin = await api.publicApi.createUser({
				email: `perm-admin-${nanoid()}@test.com`.toLowerCase(),
				firstName: 'Permanent',
				lastName: 'Admin',
			});

			const project = await api.projects.createProject(`Permanent Access ${nanoid(8)}`);
			await api.projects.addUserToProject(project.id, projectAdmin.id, 'project:admin');

			const adminN8n = await n8n.start.withUser(projectAdmin);
			await adminN8n.navigate.toProjectSettings(project.id, 'members');

			// A project admin sees who really has access, and cannot change it.
			await adminN8n.projectSettings.expectRowAlwaysHasAccess(
				adminN8n.projectSettings.getMemberRowByEmail(INSTANCE_OWNER_CREDENTIALS.email),
			);
			await adminN8n.projectSettings.expectRowAlwaysHasAccess(
				adminN8n.projectSettings.getMemberRowByEmail(INSTANCE_ADMIN_CREDENTIALS.email),
			);

			// Their own row is a real relation, so it keeps the project role.
			const ownRow = adminN8n.projectSettings.getMemberRowByEmail(projectAdmin.email);
			await expect(adminN8n.projectSettings.getAccessLabelForRow(ownRow)).toHaveCount(0);

			// They cannot be offered as members, because the list gives no way to
			// undo the add.
			await adminN8n.projectSettings.searchForMember(INSTANCE_ADMIN_CREDENTIALS.email);
			await expect(
				adminN8n.projectSettings.getVisiblePopoverOption(INSTANCE_ADMIN_CREDENTIALS.email),
			).toHaveCount(0);
		});

		test('should show a non-member instance admin their own permanent row @auth:owner', async ({
			n8n,
			api,
		}) => {
			const project = await api.projects.createProject(`Admin Own Row ${nanoid(8)}`);

			// The instance admin holds no relation to this project.
			const adminN8n = await n8n.start.withUser(INSTANCE_ADMIN_CREDENTIALS);
			await adminN8n.navigate.toProjectSettings(project.id, 'members');

			await adminN8n.projectSettings.expectRowAlwaysHasAccess(
				adminN8n.projectSettings.getMemberRowByEmail(INSTANCE_ADMIN_CREDENTIALS.email),
			);
		});

		test('should list the project creator first and the current user second @auth:owner', async ({
			n8n,
			api,
		}) => {
			const projectAdmin = await api.publicApi.createUser({
				email: `order-admin-${nanoid()}@test.com`.toLowerCase(),
				firstName: 'Zed',
				lastName: 'Admin',
			});

			const project = await api.projects.createProject(`Member Order ${nanoid(8)}`);
			await api.projects.addUserToProject(project.id, projectAdmin.id, 'project:admin');

			const adminN8n = await n8n.start.withUser(projectAdmin);
			await adminN8n.navigate.toProjectSettings(project.id, 'members');

			const rows = adminN8n.projectSettings.getMemberRows();
			await expect(rows.nth(0)).toContainText(INSTANCE_OWNER_CREDENTIALS.email);
			await expect(rows.nth(1)).toContainText(projectAdmin.email);
		});

		test('should let a global admin create and edit a project @auth:admin', async ({ n8n }) => {
			const newProjectName = `Admin ${nanoid(8)}`;
			await n8n.goHome();
			await n8n.projectComposer.createProject();
			await n8n.notifications.waitForNotificationAndClose(/saved successfully/);

			await n8n.projectSettings.fillProjectName(newProjectName);
			await n8n.projectSettings.clickSaveButton();
			await expect(n8n.notifications.getNotificationByTitle(/saved successfully/)).toBeVisible();

			await n8n.page.reload();
			await n8n.projectSettings.expectProjectNameValue(newProjectName);
		});

		test('should persist project details, icon and members after page reload @auth:owner', async ({
			n8n,
			api,
		}) => {
			const member = await api.publicApi.createUser({
				email: `member-${nanoid()}@test.com`.toLowerCase(),
				firstName: 'Invited',
				lastName: nanoid(),
			});
			const newProjectName = `Persisted ${nanoid(8)}`;
			const projectDescription = 'This description should persist after reload';
			const memberRow = n8n.projectSettings.getMemberRowByEmail(member.email);
			const projectMenuItem = n8n.sideBar.getProjectMenuItems().filter({ hasText: newProjectName });
			let projectId = '';

			await test.step('create a project from the sidebar', async () => {
				await n8n.goHome();
				const projectName = `Persistence ${nanoid(8)}`;
				({ projectId } = await n8n.projectComposer.createProject(projectName));
				await n8n.projectSettings.expectProjectNameValue(projectName);
				await n8n.notifications.waitForNotificationAndClose(/saved successfully/);
			});

			await test.step('should allow editing project name and description', async () => {
				await n8n.projectSettings.fillProjectName(newProjectName);
				await n8n.projectSettings.fillProjectDescription(projectDescription);
				await n8n.projectSettings.clickSaveButton();

				await expect(n8n.notifications.getNotificationByTitle(/saved successfully/)).toBeVisible();
				await n8n.projectSettings.expectProjectNameValue(newProjectName);
			});

			await test.step('should set and update project icon', async () => {
				await expect(n8n.projectSettings.getIconPickerIcon()).toHaveAttribute(
					'data-icon',
					'layers',
				);

				await n8n.projectSettings.clickIconPickerButton();
				await n8n.projectSettings.selectIconTab('Emojis');
				await n8n.projectSettings.selectFirstEmoji();

				await expect(
					n8n.notifications.getNotificationByTitle('Project icon updated successfully'),
				).toBeVisible();
				await expect(n8n.projectSettings.getIconPickerButton()).toContainText('😀');

				await n8n.sideBar.openProjectsPanel();
				await expect(projectMenuItem).toContainText('😀');
			});

			await test.step('should allow owner to search and add a member to the project', async () => {
				// The Members page lists who has access
				await n8n.navigate.toProjectSettings(projectId, 'members');
				await expect(memberRow).toHaveCount(0);

				await n8n.projectSettings.searchForMember(member.lastName);
				await n8n.projectSettings.getVisiblePopoverOption(member.email).click();

				await expect(memberRow).toHaveCount(1);
				await expect(
					n8n.notifications.getNotificationByTitle('Member added successfully'),
				).toBeVisible();
			});

			await test.step('should persist settings after page reload', async () => {
				await n8n.page.reload();
				await expect(memberRow).toHaveCount(1);
				await n8n.projectSettings.expectRowAlwaysHasAccess(
					n8n.projectSettings.getMemberRowByEmail(INSTANCE_OWNER_CREDENTIALS.email),
				);

				// The General page holds the project details
				await n8n.navigate.toProjectSettings(projectId);
				await n8n.projectSettings.expectProjectNameValue(newProjectName);
				await n8n.projectSettings.expectProjectDescriptionValue(projectDescription);
				await expect(n8n.projectSettings.getIconPickerButton()).toContainText('😀');
				await n8n.sideBar.openProjectsPanel();
				await expect(projectMenuItem).toContainText('😀');
			});
		});
	},
);
