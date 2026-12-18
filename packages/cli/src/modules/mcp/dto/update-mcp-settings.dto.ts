import { Z, type DtoParseParams } from '@n8n/api-types';
import { z } from 'zod';

const updateMcpSettingsShape = {
	mcpAccessEnabled: z.boolean().optional(),
	autoExposeNewWorkflows: z.boolean().optional(),
	preferencesEnabled: z.boolean().optional(),
	skillsEnabled: z.boolean().optional(),
};

const updateMcpSettingsSchema = z
	.object(updateMcpSettingsShape)
	.refine((value) => Object.values(value).some((setting) => setting !== undefined), {
		message:
			'Provide at least one of mcpAccessEnabled, autoExposeNewWorkflows, preferencesEnabled or skillsEnabled',
	});

export class UpdateMcpSettingsDto extends Z.class(updateMcpSettingsShape) {
	constructor(data: z.infer<typeof updateMcpSettingsSchema>) {
		super(updateMcpSettingsSchema.parse(data));
	}

	static override safeParse(data: unknown, params?: DtoParseParams) {
		return updateMcpSettingsSchema.safeParse(data, params);
	}

	static override parse(data: unknown) {
		return updateMcpSettingsSchema.parse(data);
	}
}
