import { type AppResponse, appSchema, appVersionSchema } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import {
	type Call,
	type EditorScope,
	operation,
	type Operation,
	OperationError,
} from '../../operation';

import { userHasScopes } from '@/permissions.ee/check-access';

export const projectId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export const app = z.strictObject({ projectId, appId: appSchema.shape.id });
export const version = app.extend({ versionId: appVersionSchema.shape.id });

export function presentApp(response: AppResponse) {
	const item = appSchema.parse(response);
	return {
		...item,
		name: scrubSecretsInText(item.name),
		publishedUrl: item.publishedUrl ? new URL(item.publishedUrl).origin : null,
	};
}

const enabled = () => Container.get(ModuleRegistry).isActive('apps');

type Apps = typeof import('@n8n/backend-module-apps');

export function appAction<T extends z.ZodType<{ projectId?: string }>>({
	editor,
	run,
	...metadata
}: Pick<Operation, 'name' | 'description' | 'risk'> & {
	editor: Extract<EditorScope, `app:${string}`>;
	input: T;
	run: (services: Apps, call: Call, input: z.output<T>) => Promise<unknown>;
}): Operation {
	return operation({
		...metadata,
		enabled,
		scope: { editor },
		run: async (call, input) => {
			if (!enabled()) throw new OperationError('Apps are unavailable.');
			// Only listAppsForUser can select projects for the caller.
			if (
				input.projectId === undefined
					? editor !== 'app:list'
					: !(await userHasScopes(call.user, [editor], false, { projectId: input.projectId }))
			) {
				throw new OperationError('App not available.');
			}
			if (metadata.risk !== 'read' && Container.get(InstanceWriteAccessService).isReadOnly()) {
				throw new OperationError('This instance is read-only.');
			}
			call.signal.throwIfAborted();
			return await run(await import('@n8n/backend-module-apps'), call, input);
		},
	});
}
