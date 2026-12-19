import {
	aiPreferenceContentSchema,
	aiPreferenceIdParamSchema,
	aiPreferenceScopeSchema,
	aiPreferenceTargetOf,
	type AiPreferenceDto,
} from '@n8n/api-types';
import { AiPreferenceService } from '@n8n/backend-services';
import { Container } from '@n8n/di';
import { z } from 'zod';

import { operation, type Operation } from '../../operation';

const id = aiPreferenceIdParamSchema;
const projectId = z.string().min(1).max(36).optional();

function summary(row: AiPreferenceDto) {
	return { id: row.id, ...aiPreferenceTargetOf(row), updatedAt: row.updatedAt };
}

export function preferenceActions(): Operation[] {
	return [
		operation({
			name: 'list_ai_preferences',
			description:
				'List preference IDs and targets. Use get_ai_preference for the text. Filter a project by projectId.',
			risk: 'read',
			scope: 'aiPreference:list',
			input: z.strictObject({
				scope: aiPreferenceScopeSchema.optional(),
				projectId,
				offset: z.int().nonnegative().default(0),
				limit: z.int().min(1).max(100).default(25),
			}),
			run: async ({ user }, query) => {
				const { count, data } = await Container.get(AiPreferenceService).list(user, query);
				return { count, data: data.map(summary) };
			},
		}),
		operation({
			name: 'get_ai_preference',
			description: 'Read a preference by ID, including its current text and updatedAt.',
			risk: 'read',
			scope: 'aiPreference:read',
			input: z.strictObject({ id }),
			run: async ({ user }, input) => {
				const row = await Container.get(AiPreferenceService).getById(user, input.id);
				return { ...summary(row), content: row.content, source: row.source };
			},
		}),
		operation({
			name: 'create_ai_preference',
			description:
				'Save a preference for yourself (default), a project (requires projectId), or the instance. Only save a shared preference on explicit request.',
			risk: 'write',
			scope: 'aiPreference:create',
			input: z.strictObject({
				content: aiPreferenceContentSchema,
				scope: aiPreferenceScopeSchema.default('user'),
				projectId,
			}),
			run: async ({ user }, input) => {
				const saved = await Container.get(AiPreferenceService).create(user, input, 'mcp');
				return { id: saved.id };
			},
		}),
		operation({
			name: 'update_ai_preference',
			description:
				'Replace preference text without changing the target. Pass updatedAt as expectedUpdatedAt to detect concurrent changes.',
			risk: 'write',
			scope: 'aiPreference:update',
			input: z.strictObject({
				id,
				content: aiPreferenceContentSchema,
				expectedUpdatedAt: z.iso.datetime().optional(),
			}),
			run: async ({ user }, { id: preferenceId, ...patch }) => {
				const saved = await Container.get(AiPreferenceService).update(user, preferenceId, patch, {
					allowMove: false,
				});
				return { id: saved.id, updatedAt: saved.updatedAt };
			},
		}),
		operation({
			name: 'delete_ai_preference',
			description: 'Delete a preference by ID. Removing a shared preference affects other users.',
			risk: 'destructive',
			scope: 'aiPreference:delete',
			input: z.strictObject({ id }),
			run: async ({ user }, input) => {
				await Container.get(AiPreferenceService).delete(user, input.id);
				return { deleted: true };
			},
		}),
	];
}
