import { type AppBindingKind, PublishAppDto } from '@n8n/api-types';
import { UrlService } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import { app, appAction, presentApp, version } from './action';
import { type Call, type Operation, OperationError } from '../../operation';

function canPublish({ scopes }: Call, kind: AppBindingKind) {
	if (kind === 'workflow') return scopes.includes('workflow:activate');
	if (kind === 'agent') return scopes.includes('agent:publish');
	return kind === 'dataTable';
}

export function publicationActions(): Operation[] {
	return [
		appAction({
			name: 'preview_app',
			description:
				'Check that a version is ready for preview. Open the editor link and select that version to start a preview.',
			editor: 'app:update',
			risk: 'read',
			input: version,
			run: async (
				{ AppsService, AppVersionService, AppHostService },
				_call,
				{ projectId, appId, versionId },
			) => {
				// Only the editor can request and exchange a preview grant in the user's browser.
				const { namespace } = await Container.get(AppsService).getApp(projectId, appId);
				const item = await Container.get(AppVersionService).getVersion(projectId, appId, versionId);
				if (
					item.buildStatus !== 'succeeded' ||
					item.bundleArtifactId === null ||
					!Container.get(AppHostService).previewOrigin(namespace)
				) {
					throw new OperationError('Preview not available. Check the namespace and build status.');
				}
				const url = new URL(Container.get(UrlService).getInstanceBaseUrl());
				if (!['https:', 'http:'].includes(url.protocol))
					throw new OperationError('Editor URL not available.');
				const base = url.origin + url.pathname.replace(/\/$/, '');
				return { versionId, editorUrl: `${base}/projects/${projectId}/apps/${appId}` };
			},
		}),
		appAction({
			name: 'get_app_publish_preview',
			description: 'Review the bound workflows and agents before you publish an app version.',
			editor: 'app:read',
			risk: 'read',
			input: version,
			run: async ({ AppBindingsService }, call, { projectId, appId, versionId }) => {
				const { resources } = await Container.get(AppBindingsService).getPublishPreview(
					call.user,
					projectId,
					appId,
					versionId,
				);
				return {
					resources: resources.map((resource) => ({
						key: resource.key,
						kind: resource.kind,
						resourceId: resource.resourceId,
						name: scrubSecretsInText(resource.name),
						published: resource.published,
						hasChanges: resource.hasChanges,
						canPublish: resource.canPublish && canPublish(call, resource.kind),
					})),
				};
			},
		}),
		appAction({
			name: 'publish_app',
			description:
				'Publish a built version. Set publishResources only with approval to publish the eligible unpublished workflows and agents first.',
			editor: 'app:update',
			risk: 'write',
			input: app.extend(PublishAppDto.schema.shape),
			run: async (
				{ AppPublicationService, AppBindingsService, AppVersionService, AppsService },
				call,
				{ projectId, appId, versionId, publishResources, ...details },
			) => {
				const publication = Container.get(AppPublicationService);
				if (publishResources) {
					// Check the immutable version, not a preview whose list can change before publication.
					const item = await Container.get(AppVersionService).getVersion(
						projectId,
						appId,
						versionId,
					);
					if (!item.bindings.every(({ kind }) => canPublish(call, kind))) {
						throw new OperationError(
							'Cannot publish bound resources. Check publication permissions.',
						);
					}
					await publication.assertCanPublish(projectId, appId, versionId);
					await Container.get(AppBindingsService).publishResources(
						call.user,
						projectId,
						appId,
						versionId,
					);
				}
				await publication.publish(projectId, appId, versionId, details, { userId: call.user.id });
				return presentApp(await Container.get(AppsService).getApp(projectId, appId));
			},
		}),
		appAction({
			name: 'unpublish_app',
			description: 'Take an app offline. Keep its drafts, versions and bound resources.',
			editor: 'app:update',
			risk: 'destructive',
			input: app,
			run: async ({ AppPublicationService, AppsService }, { user }, { projectId, appId }) => {
				await Container.get(AppPublicationService).publish(
					projectId,
					appId,
					null,
					{},
					{ userId: user.id },
				);
				return presentApp(await Container.get(AppsService).getApp(projectId, appId));
			},
		}),
	];
}
