import { CreateAppDto, ListAppsQueryDto, UpdateAppDto } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { app, appAction, presentApp, projectId } from './action';
import { bindingActions } from './bindings';
import { publicationActions } from './publication';
import { versionActions } from './versions';
import type { Operation } from '../../operation';

export function appActions(): Operation[] {
	return [
		appAction({
			name: 'list_apps',
			description:
				'List apps in one project or all projects you can access. Pass nextOffset as offset.',
			editor: 'app:list',
			risk: 'read',
			input: z.strictObject({
				projectId: projectId.optional(),
				name: ListAppsQueryDto.schema.shape.name,
				sortBy: ListAppsQueryDto.schema.shape.sortBy,
				offset: z.int().nonnegative().default(0),
				limit: z.int().min(1).max(100).default(20),
			}),
			run: async ({ AppsService }, { user }, { projectId, offset, limit, ...filter }) => {
				const service = Container.get(AppsService);
				const query = { ...filter, skip: offset, take: limit };
				const { data, count } = projectId
					? await service.listApps(projectId, query)
					: await service.listAppsForUser(user, query);
				const end = offset + data.length;
				return { data: data.map(presentApp), count, nextOffset: end < count ? end : undefined };
			},
		}),
		appAction({
			name: 'get_app',
			description:
				'Get app details, the current draft and published version IDs, and the live URL.',
			editor: 'app:read',
			risk: 'read',
			input: app,
			run: async ({ AppsService }, _call, { projectId, appId }) =>
				presentApp(await Container.get(AppsService).getApp(projectId, appId)),
		}),
		appAction({
			name: 'create_app',
			description: 'Create an empty project app. Choose a unique namespace for the app host.',
			editor: 'app:create',
			risk: 'write',
			input: z.strictObject({ projectId, ...CreateAppDto.schema.shape }),
			run: async ({ AppsService }, { user }, { projectId, ...details }) =>
				presentApp(
					await Container.get(AppsService).createApp(projectId, details, {
						actor: { userId: user.id },
					}),
				),
		}),
		appAction({
			name: 'update_app',
			description:
				'Change the name or namespace. A new namespace changes the URL and revokes existing grants.',
			editor: 'app:update',
			risk: 'write',
			input: app
				.extend(UpdateAppDto.schema.shape)
				.refine(({ name, namespace }) => name || namespace),
			run: async ({ AppsService }, _call, { projectId, appId, ...details }) =>
				presentApp(await Container.get(AppsService).updateApp(projectId, appId, details)),
		}),
		appAction({
			name: 'delete_app',
			description: 'Delete an app and its versions. This also removes the published app.',
			editor: 'app:delete',
			risk: 'destructive',
			input: app,
			run: async ({ AppsService }, { user }, { projectId, appId }) => {
				await Container.get(AppsService).deleteApp(projectId, appId, { userId: user.id });
				return { deleted: true };
			},
		}),
		...versionActions(),
		...bindingActions(),
		...publicationActions(),
	];
}
