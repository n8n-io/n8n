import { ConflictError } from '@n8n/errors';

export class McpServerSkillTakenError extends ConflictError {
	constructor(readonly skillId: string) {
		super(`The server already has the skill "${skillId}".`);
	}
}
