import type { ModuleRegistry } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { McpSkillCodec } from '@/modules/mcp/tools/skills/skill-codec';
import type { SkillAccessService, SkillService, SkillsGate } from '@/modules/skills';

import { SkillAdapter } from '../skill.adapter';

function setup({ active = true, enabled = true } = {}) {
	const skillAccess = mock<SkillAccessService>();
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockReturnValue(active);
	const skillsGate = mock<SkillsGate>({ isEnabled: enabled });
	const adapter = new SkillAdapter(
		mock<SkillService>(),
		mock<McpSkillCodec>(),
		moduleRegistry,
		skillsGate,
		skillAccess,
	);
	return { adapter, skillAccess };
}

describe('SkillAdapter.canRead', () => {
	const user = mock<User>();

	it('reads a skill that the user can read', async () => {
		const { adapter, skillAccess } = setup();
		skillAccess.requireAccess.mockResolvedValue(mock());

		await expect(adapter.canRead(user, 'skill-1')).resolves.toBe(true);
		expect(skillAccess.requireAccess).toHaveBeenCalledWith(user, 'skill-1', 'read');
	});

	it('cannot read a skill that the user cannot see', async () => {
		const { adapter, skillAccess } = setup();
		skillAccess.requireAccess.mockRejectedValue(new NotFoundError('Skill not found'));

		await expect(adapter.canRead(user, 'skill-1')).resolves.toBe(false);
	});

	it('passes other errors on', async () => {
		const { adapter, skillAccess } = setup();
		skillAccess.requireAccess.mockRejectedValue(new Error('Database is down'));

		await expect(adapter.canRead(user, 'skill-1')).rejects.toThrow('Database is down');
	});

	it.each([
		['the skills module is not active', { active: false }],
		['skills are off', { enabled: false }],
	])('cannot read any skill when %s', async (_case, options) => {
		const { adapter, skillAccess } = setup(options);

		await expect(adapter.canRead(user, 'skill-1')).resolves.toBe(false);
		expect(skillAccess.requireAccess).not.toHaveBeenCalled();
	});
});
