import {
	type AppBinding,
	type AppBindingsResponse,
	type AppDescribedBinding,
	appBindingSchema,
	SetAppBindingsDto,
} from '@n8n/api-types';
import { Container } from '@n8n/di';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import { z } from 'zod';

import { app, appAction, projectId } from './action';
import { type Call, type Operation, OperationError } from '../../operation';

// The binding service checks live resource permissions. Also check the caller's
// delegated permissions before the app receives access to another resource.
export function requireBindingScopes({ scopes }: Call, bindings: AppBinding[]) {
	const allowed = bindings.every((binding) => {
		if (binding.kind === 'workflow') return scopes.includes('workflow:execute');
		if (binding.kind === 'agent') return scopes.includes('agent:execute');
		return (
			scopes.includes('dataTableRow:read') &&
			binding.permissions.every((permission) =>
				scopes.includes(
					permission === 'insert' ? 'dataTableRow:create' : `dataTableRow:${permission}`,
				),
			)
		);
	});
	if (!allowed) throw new OperationError('Binding not available.');
}

function presentBinding(binding: AppDescribedBinding) {
	return {
		...appBindingSchema.parse(binding),
		name: scrubSecretsInText(binding.name),
		missing: binding.missing,
		published: 'published' in binding ? binding.published : undefined,
	};
}

function presentBindings({ versionId, bindings, warnings }: AppBindingsResponse) {
	return {
		versionId,
		bindings: bindings.map(presentBinding),
		warnings: warnings.map(({ key, code }) => ({ key, code })),
	};
}

export function bindingActions(): Operation[] {
	return [
		appAction({
			name: 'get_app_bindings',
			description: 'List the draft bindings, warnings and base version ID.',
			editor: 'app:read',
			risk: 'read',
			input: app,
			run: async ({ AppBindingsService }, _call, { projectId, appId }) =>
				presentBindings(await Container.get(AppBindingsService).getBindings(projectId, appId)),
		}),
		appAction({
			name: 'get_app_binding_types',
			description: 'Get TypeScript declarations for the draft bindings in the app SDK.',
			editor: 'app:read',
			risk: 'read',
			input: app,
			run: async ({ AppBindingsService }, _call, { projectId, appId }) => ({
				types: scrubSecretsInText(
					await Container.get(AppBindingsService).getTypes(projectId, appId),
				),
			}),
		}),
		appAction({
			name: 'describe_app_binding',
			description:
				'Check a proposed workflow, agent or data table binding in this project without changing the draft.',
			editor: 'app:update',
			risk: 'read',
			input: z.strictObject({ projectId, binding: appBindingSchema }),
			run: async ({ AppBindingsService }, call, { projectId, binding }) => {
				requireBindingScopes(call, [binding]);
				const described = await Container.get(AppBindingsService).describeBinding(
					call.user,
					projectId,
					binding,
				);
				if (!described) throw new OperationError('Binding not available.');
				return presentBinding(described);
			},
		}),
		appAction({
			name: 'set_app_bindings',
			description:
				'Replace all bindings in a new draft. Include bindings to keep. Use the current draft ID or null for a new app.',
			editor: 'app:update',
			risk: 'write',
			input: app.extend(SetAppBindingsDto.schema.shape),
			run: async ({ AppBindingsService }, call, { projectId, appId, baseVersionId, bindings }) => {
				requireBindingScopes(call, bindings);
				const result = await Container.get(AppBindingsService).setBindings(
					call.user,
					projectId,
					appId,
					baseVersionId,
					bindings,
				);
				return presentBindings(result);
			},
		}),
	];
}
