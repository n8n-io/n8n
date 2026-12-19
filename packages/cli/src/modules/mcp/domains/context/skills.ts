import {
	agentSkillReferencePathSchema,
	CreateSkillPublicDto,
	projectSkillDetailsForModel,
	SaveSkillDto,
} from '@n8n/api-types';
import { Container } from '@n8n/di';
import { ConflictError } from '@n8n/errors';
import { z } from 'zod';

import { operation, OperationError, type Call, type Operation } from '../../operation';
import { SkillAccessService, SkillService, toSkillToolRefusal } from '@/modules/skills';

const skillId = z.string().min(1).max(36);

export async function listSkills({ user }: Call, { offset = 0, limit = 20 } = {}) {
	const { count, skills } = await Container.get(SkillService).listForMcp(user, offset, limit);
	const data = skills.flatMap(({ id, content }) => {
		if (!content) return [];
		const {
			projectId,
			skill: { name, description },
		} = content;
		return [{ id, projectId, name, description }];
	});
	return { count, data };
}

async function requireVisible(call: Call, id: string, action: 'update' | 'delete') {
	const skill = await Container.get(SkillAccessService).requireAccess(call.user, id, action);
	if (!skill.availableToMCP) throw new OperationError('Skill not found.');
}

async function writeSkill<T>(write: () => Promise<T>) {
	try {
		return await write();
	} catch (error) {
		const refusal = await toSkillToolRefusal(error);
		if (refusal?.code === 'skill_name_taken') {
			throw new OperationError('Choose another skill name.');
		}
		if (refusal?.code === 'skill_synced') throw new OperationError('A synced skill is read-only.');
		if (error instanceof ConflictError) {
			throw new OperationError(
				'The change conflicts with the current skill. Check the latest version and its use in n8n.',
			);
		}
		throw error;
	}
}

export function skillActions(): Operation[] {
	return [
		operation({
			name: 'list_skills',
			description: 'List skills available through MCP. Use get_skill for instructions and files.',
			risk: 'read',
			scope: 'skill:list',
			input: z.strictObject({
				offset: z.int().nonnegative().optional(),
				limit: z.int().min(1).max(50).optional(),
			}),
			run: listSkills,
		}),
		operation({
			name: 'get_skill',
			description:
				'Read saved instructions, skillHash and references. Use get_skill_file for omitted or truncated text. Binary files show only metadata.',
			risk: 'read',
			scope: 'skill:read',
			input: z.strictObject({ skillId }),
			run: async ({ user }, input) => {
				// Use the saved instructions and hash together. Runtime instructions can include a generated hint.
				const detail = await Container.get(SkillService).get(user, input.skillId);
				if (!detail.availableToMCP) throw new OperationError('Skill not found.');
				const { id, projectId, skillHash, skill } = detail;
				return { id, projectId, skillHash, ...projectSkillDetailsForModel(skill) };
			},
		}),
		operation({
			name: 'get_skill_file',
			description:
				'Read one skill reference by path. Pass nextOffset as offset to continue reading text. Binary files show only metadata.',
			risk: 'read',
			scope: 'skill:read',
			input: z.strictObject({
				skillId,
				path: agentSkillReferencePathSchema,
				offset: z.int().nonnegative().optional(),
			}),
			run: async ({ user }, input) => {
				const result = await Container.get(SkillService).readFileForMcp(
					user,
					input.skillId,
					input.path,
				);
				if (!result) throw new OperationError('Skill file not found.');
				const { skill } = projectSkillDetailsForModel(
					{ references: [result.file] },
					{ referencePath: input.path, referenceOffset: input.offset },
				);
				return skill.references?.[0];
			},
		}),
		operation({
			name: 'create_skill',
			description:
				'Create an MCP-visible skill for a project (requires projectId) or the instance. Include supporting files as references.',
			risk: 'write',
			scope: 'skill:create',
			input: CreateSkillPublicDto.schema
				.omit({ availableToAssistant: true, availableToMCP: true })
				.strict(),
			run: async ({ user }, { scope, projectId, ...skill }) => {
				const saved = await writeSkill(
					async () =>
						await Container.get(SkillService).create(
							user,
							{ scope, projectId: projectId ?? undefined, skill, availableToMCP: true },
							'mcp',
						),
				);
				return { id: saved.id, skillHash: saved.skillHash };
			},
		}),
		operation({
			name: 'update_skill',
			description:
				'Edit a skill in place. Pass skillHash from get_skill as baseSkillHash. Omit references to keep files, or send the complete replacement set of text files. Unnamed binary files stay.',
			risk: 'write',
			scope: 'skill:update',
			input: SaveSkillDto.schema
				.pick({
					name: true,
					description: true,
					instructions: true,
					references: true,
					baseSkillHash: true,
				})
				.extend({ skillId })
				.strict(),
			run: async (call, { skillId: id, ...patch }) => {
				await requireVisible(call, id, 'update');
				const { skillHash, version, created } = await writeSkill(
					async () =>
						await Container.get(SkillService).update(call.user, id, patch, 'mcp', {
							keepUnnamedBinaryFiles: true,
						}),
				);
				return { id, version, created, skillHash };
			},
		}),
		operation({
			name: 'delete_skill',
			description: 'Delete an MCP-visible skill by ID. Skills in use cannot be deleted.',
			risk: 'destructive',
			scope: 'skill:delete',
			input: z.strictObject({ skillId }),
			run: async (call, input) => {
				await requireVisible(call, input.skillId, 'delete');
				await writeSkill(
					async () => await Container.get(SkillService).delete(call.user, input.skillId, 'mcp'),
				);
				return { deleted: true };
			},
		}),
	];
}
