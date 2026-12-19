import { type AppBuildResponse, appVersionSchema, RestoreAppVersionDto } from '@n8n/api-types';
import type { AppVersion } from '@n8n/backend-module-apps';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import { app, appAction, version } from './action';
import { requireBindingScopes } from './bindings';
import type { Operation } from '../../operation';

const file = z.strictObject({
	path: z
		.string()
		.max(256)
		.regex(/^(?:index\.html|src\/(?:[\w-][\w.-]*\/)*[\w-][\w.-]*)$/),
	content: z.string().max(256_000).nullable().describe('UTF-8 text. Use null to remove a file.'),
});

function presentBuild({
	versionId,
	status,
	attempts,
	statusUpdatedAt,
	diagnostics,
}: AppBuildResponse) {
	// Build messages and logs can contain source text or environment values.
	return { versionId, status, attempts, statusUpdatedAt, stage: diagnostics?.stage };
}

function presentVersion(item: AppVersion) {
	return {
		id: item.id,
		appId: item.appId,
		label: item.label && scrubSecretsInText(item.label),
		description: item.description && scrubSecretsInText(item.description),
		buildStatus: item.buildStatus,
		hasBundle: item.bundleArtifactId !== null,
		createdAt: item.createdAt.toISOString(),
		updatedAt: item.updatedAt.toISOString(),
	};
}

export function versionActions(): Operation[] {
	return [
		appAction({
			name: 'list_app_versions',
			description: 'List stored versions, build states and bundle availability.',
			editor: 'app:read',
			risk: 'read',
			input: app,
			run: async ({ AppVersionService }, _call, { projectId, appId }) => {
				const versions = await Container.get(AppVersionService).listVersions(projectId, appId);
				return { versions: versions.map(presentVersion) };
			},
		}),
		appAction({
			name: 'get_app_version',
			description: 'Get metadata for one app version. This does not return source or bundle files.',
			editor: 'app:read',
			risk: 'read',
			input: version,
			run: async ({ AppVersionService }, _call, { projectId, appId, versionId }) =>
				presentVersion(
					await Container.get(AppVersionService).getVersion(projectId, appId, versionId),
				),
		}),
		appAction({
			name: 'create_app_version',
			description:
				'Save changes to src/ or index.html and build a new draft. Use the current draft ID as baseVersionId. For a new app use null and supply src/App.vue for the Vue scaffold. Do not include secrets.',
			editor: 'app:update',
			risk: 'write',
			input: app.extend({
				...RestoreAppVersionDto.schema.shape,
				label: appVersionSchema.shape.label.default(null),
				files: z
					.array(file)
					.min(1)
					.max(64)
					.refine((files) => new Set(files.map(({ path }) => path)).size === files.length),
			}),
			run: async (
				{ AppVersionService, AppChangeService, createAppScaffold },
				{ user, signal },
				{ projectId, appId, baseVersionId, files, label },
			) => {
				const base =
					baseVersionId === null
						? createAppScaffold()
						: await Container.get(AppVersionService).readSource(projectId, appId, baseVersionId);
				const source = new Map(base);
				for (const { path, content } of files) {
					if (content === null) source.delete(path);
					else source.set(path, Buffer.from(content));
				}
				signal.throwIfAborted();
				const result = await Container.get(AppChangeService).commit(
					projectId,
					appId,
					baseVersionId,
					source,
					label,
					undefined,
					{ userId: user.id },
				);
				return presentBuild(result);
			},
		}),
		appAction({
			name: 'restore_app_version',
			description:
				'Restore source and bindings as a new draft. Pass the current draft ID as baseVersionId.',
			editor: 'app:update',
			risk: 'write',
			input: version.extend(RestoreAppVersionDto.schema.shape),
			run: async (
				{ AppBindingsService, AppVersionService },
				call,
				{ projectId, appId, versionId, baseVersionId },
			) => {
				const source = await Container.get(AppVersionService).getVersion(
					projectId,
					appId,
					versionId,
				);
				requireBindingScopes(call, source.bindings);
				const restored = await Container.get(AppBindingsService).restoreVersion(
					call.user,
					projectId,
					appId,
					versionId,
					baseVersionId,
				);
				return presentVersion(restored);
			},
		}),
		appAction({
			name: 'get_app_build',
			description: 'Get the build status and attempt count for one app version.',
			editor: 'app:read',
			risk: 'read',
			input: version,
			run: async ({ AppBuildService }, _call, { projectId, appId, versionId }) =>
				presentBuild(await Container.get(AppBuildService).status(projectId, appId, versionId)),
		}),
		appAction({
			name: 'retry_app_build',
			description: 'Retry a failed app build. Poll get_app_build for the result.',
			editor: 'app:update',
			risk: 'write',
			input: version,
			run: async ({ AppBuildService }, { user }, { projectId, appId, versionId }) => {
				const build = await Container.get(AppBuildService).startBuild(
					projectId,
					appId,
					versionId,
					true,
					{ userId: user.id },
				);
				return presentBuild(build);
			},
		}),
	];
}
