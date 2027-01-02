import { nanoid } from 'nanoid';

import { MANUAL_TRIGGER_NODE_NAME } from '../../../config/constants';
import { expect, test } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';
import { type GitRepoHelper, setupGitRepo } from '../../../utils/source-control-helper';

test.use({ capability: 'source-control' });

async function openPullModal(n8n: n8nPage) {
	const [statusResponse] = await Promise.all([
		n8n.page.waitForResponse(
			(response) =>
				response.url().includes('/rest/source-control/get-status?') &&
				new URL(response.url()).searchParams.get('direction') === 'pull',
		),
		n8n.sideBar.getSourceControlPullButton().click(),
	]);
	expect(statusResponse.ok()).toBe(true);
	await expect(n8n.sourceControlPullModal.container).toBeVisible();
}

async function confirmPull(n8n: n8nPage) {
	const [pullResponse] = await Promise.all([
		n8n.page.waitForResponse(
			(response) =>
				response.url().includes('/rest/source-control/pull-workfolder') &&
				response.request().method() === 'POST',
		),
		n8n.sourceControlPullModal.getPullAndOverrideButton().click(),
	]);
	expect(pullResponse.ok()).toBe(true);
	await n8n.notifications.waitForNotificationAndClose('Pulled successfully', { timeout: 30000 });
}

// Exercises global source-control preferences, so keep the cases serialized.
// https://linear.app/n8n/issue/PAY-4365/bug-source-control-operations-fail-in-multi-main-deployment
test.describe(
	'Pull resources from Git @licensed',
	{
		annotation: [{ type: 'owner', description: 'Lifecycle & Governance' }],
	},
	() => {
		test.describe.configure({ mode: 'serial' });

		let gitRepo: GitRepoHelper;

		test.beforeEach(async ({ n8n, api, services, createApiForMain, mainUrls }) => {
			// E2E license overrides are process-local, so enable the features on every main.
			const mainApis = mainUrls.length
				? await Promise.all(mainUrls.map(async (_, index) => await createApiForMain(index)))
				: [api];
			await Promise.all(
				mainApis.map(async (mainApi) => {
					await mainApi.enableFeature('sourceControl');
					await mainApi.enableFeature('variables');
				}),
			);
			gitRepo = await setupGitRepo(n8n, services.gitea, api);
		});

		test('should pull new resources from remote', async ({ n8n, api }) => {
			const suffix = nanoid(6);
			const project = await api.projects.createProject('Test Project');
			const folder = await api.projects.createFolder(project.id, 'Test Folder');
			const workflow = await api.workflows.createInProject(project.id, {
				name: `Pull Test Workflow ${suffix}`,
				folder: folder.id,
			});
			const credential = await api.credentials.createCredential({
				name: `Test Credential ${suffix}`,
				type: 'notionApi',
				data: { apiKey: '1234567890' },
				projectId: project.id,
			});
			const variable = await api.variables.createTestVariable(
				'PULL_TEST_VARIABLE',
				'test-value',
				project.id,
			);
			const tag = await api.tags.create(`pull-test-tag-${suffix}`);

			try {
				await api.sourceControl.pushWorkFolder({
					commitMessage: 'Initial push',
				});
				await api.sourceControl.disconnect();

				// Deleting the project also deletes its folder, workflow, credential, and variable.
				await api.projects.deleteProject(project.id);
				await api.tags.delete(tag.id);

				await api.sourceControl.connect({ repositoryUrl: gitRepo.repoUrl });

				await n8n.start.fromHome();
				await openPullModal(n8n);
				await expect(n8n.sourceControlPullModal.getFileInModal(workflow.name)).toBeVisible();
				await expect(n8n.sourceControlPullModal.getStatusBadge(workflow.name, 'New')).toBeVisible();
				await confirmPull(n8n);

				await n8n.navigate.toProjectSettings(project.id);
				await n8n.projectSettings.expectProjectNameValue(project.name);

				await n8n.navigate.toCredentials(project.id);
				await expect(n8n.credentials.cards.getCredential(credential.name)).toBeVisible();

				await n8n.page.goto(`/projects/${project.id}/variables`);
				await expect(n8n.variables.getVariableRow(variable.key)).toBeVisible();

				await n8n.navigate.toWorkflows(project.id);
				await expect(n8n.workflows.cards.getFolder(folder.name)).toBeVisible();

				await n8n.workflows.cards.openFolder(folder.name);
				await expect(n8n.workflows.cards.getWorkflow(workflow.name)).toBeVisible();

				await n8n.workflows.cards.clickWorkflowCard(workflow.name);
				await n8n.canvas.waitForCanvasReady();
				await n8n.canvas.openTagManagerModal();
				await expect(n8n.canvas.tagsManagerModal.getModal()).toBeVisible();
				await expect(n8n.canvas.tagsManagerModal.getTable()).toBeVisible();
				await expect(n8n.canvas.tagsManagerModal.getTagByName(tag.name)).toBeVisible();
			} finally {
				await api.projects.deleteProject(project.id).catch(() => {});
				await api.tags.delete(tag.id).catch(() => {});
			}
		});

		test('should pull modified and deleted resources from remote', async ({ n8n, api }) => {
			const suffix = nanoid(6);
			const pullWorkflowName = `Pull Test Workflow ${suffix}`;
			const newWorkflowName = `New Workflow ${suffix}`;
			const project = await api.projects.createProject('Pull Test Project');
			const workflow = await api.workflows.createInProject(project.id, {
				name: pullWorkflowName,
			});

			try {
				await api.sourceControl.pushWorkFolder({
					commitMessage: 'Initial push',
				});
				await api.sourceControl.disconnect();

				await n8n.navigate.toWorkflow(workflow.id);
				await n8n.canvas.waitForCanvasReady();
				const saved = n8n.canvas.waitForSaveWorkflowCompleted({ timeout: 15000 });
				await n8n.canvas.addNode(MANUAL_TRIGGER_NODE_NAME);
				await saved;

				await api.workflows.createInProject(project.id, {
					name: newWorkflowName,
				});

				await api.sourceControl.connect({ repositoryUrl: gitRepo.repoUrl });

				await n8n.start.fromHome();
				await openPullModal(n8n);

				await n8n.sourceControlPullModal.selectWorkflowsTab();
				await expect(n8n.sourceControlPullModal.getFileInModal(newWorkflowName)).toBeVisible();
				await expect(
					n8n.sourceControlPullModal.getStatusBadge(newWorkflowName, 'Deleted'),
				).toBeVisible();

				await expect(n8n.sourceControlPullModal.getFileInModal(pullWorkflowName)).toBeVisible();
				await expect(
					n8n.sourceControlPullModal.getStatusBadge(pullWorkflowName, 'Modified'),
				).toBeVisible();

				await confirmPull(n8n);

				await n8n.navigate.toWorkflow(workflow.id);
				await n8n.canvas.waitForCanvasReady();
				await expect(n8n.canvas.getWorkflowName()).toHaveAttribute('title', pullWorkflowName);
				await expect(n8n.canvas.getCanvasNodes()).toHaveCount(0);

				await n8n.start.fromHome();
				await expect(n8n.workflows.cards.getWorkflow(pullWorkflowName)).toBeVisible();
				await expect(n8n.workflows.cards.getWorkflow(newWorkflowName)).toBeHidden();
			} finally {
				await api.projects.deleteProject(project.id).catch(() => {});
			}
		});
	},
);
