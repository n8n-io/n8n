import { UserError } from '@n8n/errors';

export class ModuleRequirementError extends UserError {
	constructor(missing: Array<{ module: string; requiredBy: string }>) {
		const pairs = missing
			.map(({ module, requiredBy }) => `"${requiredBy}" requires "${module}"`)
			.join(', ');

		super(
			`Found enabled modules that require a module that is off: ${pairs}. Enable each required module, or disable the module that requires it. Please review \`N8N_ENABLED_MODULES\` and \`N8N_DISABLED_MODULES\`.`,
		);
	}
}
