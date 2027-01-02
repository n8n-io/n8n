import { test, expect } from '../../../fixtures/base';
import type { n8nPage } from '../../../pages/n8nPage';

test.describe(
	'Security Notifications',
	{
		annotation: [{ type: 'owner', description: 'Cloud Growth' }],
	},
	() => {
		async function setupVersionsApiMock(
			n8n: n8nPage,
			options: {
				hasSecurityIssue?: boolean;
				hasSecurityFix?: boolean;
				securityIssueFixVersion?: string;
			} = {},
		) {
			const {
				hasSecurityIssue = false,
				hasSecurityFix = false,
				securityIssueFixVersion = '',
			} = options;

			await n8n.page.route('**/api/versions/**', async (route) => {
				// Extract current version from URL path
				const url = route.request().url();
				const currentVersion = url.split('/').pop() ?? '1.106.1';

				// Parse version to create next version
				const versionParts = currentVersion.split('.');
				const nextPatchVersion = `${versionParts[0]}.${versionParts[1]}.${parseInt(versionParts[2]) + 1}`;

				const mockVersions = [
					{
						name: currentVersion,
						nodes: [],
						createdAt: '2025-06-24T00:00:00Z',
						description: hasSecurityIssue
							? 'Current version with security issue'
							: 'Current version',
						documentationUrl: 'https://docs.n8n.io',
						hasBreakingChange: false,
						hasSecurityFix: false,
						hasSecurityIssue,
						securityIssueFixVersion:
							securityIssueFixVersion === 'useNextPatch'
								? nextPatchVersion
								: securityIssueFixVersion,
					},
					{
						name: nextPatchVersion,
						nodes: [],
						createdAt: '2025-06-25T00:00:00Z',
						description: hasSecurityFix ? 'Fixed version' : 'Next version',
						documentationUrl: 'https://docs.n8n.io',
						hasBreakingChange: false,
						hasSecurityFix,
						hasSecurityIssue: false,
						securityIssueFixVersion: '',
					},
				];
				await route.fulfill({ json: mockVersions });
			});
		}

		test.describe('Notifications enabled', () => {
			test.beforeEach(async ({ setupRequirements }) => {
				await setupRequirements({
					config: {
						settings: {
							versionNotifications: {
								enabled: true,
								endpoint: 'https://test.api.n8n.io/api/versions/',
								whatsNewEnabled: true,
								whatsNewEndpoint: 'https://test.api.n8n.io/api/whats-new',
								infoUrl: 'https://test.docs.n8n.io/hosting/installation/updating/',
							},
						},
					},
				});
			});

			test('should open versions modal when clicking security notification', async ({ n8n }) => {
				await setupVersionsApiMock(n8n, {
					hasSecurityIssue: true,
					hasSecurityFix: true,
					securityIssueFixVersion: 'useNextPatch',
				});

				await n8n.goHome();

				// Wait for and click the security notification
				const notification = n8n.notifications.getNotificationByTitle('Critical update available');
				await expect(notification).toBeVisible();
				await notification.click();

				// Verify versions modal opens
				const versionsModal = n8n.versions.container;
				await expect(versionsModal).toBeVisible();

				// Verify security update badge exists for the new version
				await expect(n8n.versions.getSecurityBadge()).toBeVisible();
			});
		});
	},
);
