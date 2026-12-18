import { z } from 'zod';

import {
	InstanceAiAdminSettingsUpdateRequest,
	instanceAiModelApiFormatSchema,
	instanceAiPermissionsSchema,
	instanceAiSandboxProviderSchema,
	instanceAiSavedLoginsModeSchema,
} from '../../schemas/instance-ai.schema';
import { Z } from '../../zod-class';

const switches = {
	enabled: z.boolean(),
	mcpAccessEnabled: z.boolean(),
	sandboxEnabled: z.boolean(),
	sandboxEgressEnabled: z.boolean(),
	browserUseEnabled: z.boolean(),
	cloudBrowserEnabled: z.boolean(),
};

export class AssistantSettingsPublicDto extends Z.class({
	...switches,
	permissions: instanceAiPermissionsSchema,
	sandboxProvider: instanceAiSandboxProviderSchema,
	daytonaCredentialId: z.string().nullable(),
	n8nSandboxCredentialId: z.string().nullable(),
	searchCredentialId: z.string().nullable(),
	modelCredentialId: z.string().nullable(),
	modelName: z.string().nullable(),
	modelApiFormat: instanceAiModelApiFormatSchema.optional(),
	modelEnvConfigured: z.boolean(),
	sandboxEnvConfigured: z.boolean(),
	searchEnvConfigured: z.boolean(),
	searchDisabled: z.boolean(),
	n8nSandboxServiceUrl: z.string().nullable(),
	cloudBrowserSavedLoginsMode: instanceAiSavedLoginsModeSchema,
	cloudBrowserSavedLoginSites: z.array(z.string()),
	envManaged: z.object({
		...switches,
		permissions: z.array(instanceAiPermissionsSchema.keyof()),
		model: z.object({
			provider: z.boolean(),
			apiKey: z.boolean(),
			baseUrl: z.boolean(),
			model: z.boolean(),
			apiFormat: z.boolean().optional(),
		}),
		sandbox: z.object({ provider: z.boolean(), serviceUrl: z.boolean(), apiKey: z.boolean() }),
		search: z.object({ provider: z.boolean(), apiKey: z.boolean(), url: z.boolean() }),
	}),
}) {}

const fields = InstanceAiAdminSettingsUpdateRequest.schema.shape;

export class UpdateAssistantSettingsPublicDto extends Z.class(
	{
		enabled: fields.enabled,
		permissions: fields.permissions.unwrap().strict().optional(),
		mcpAccessEnabled: fields.mcpAccessEnabled,
		sandboxEnabled: fields.sandboxEnabled,
		sandboxEgressEnabled: fields.sandboxEgressEnabled,
		sandboxProvider: fields.sandboxProvider,
		daytonaCredentialId: fields.daytonaCredentialId,
		n8nSandboxCredentialId: fields.n8nSandboxCredentialId,
		searchCredentialId: fields.searchCredentialId,
		modelCredentialId: fields.modelCredentialId,
		modelName: fields.modelName,
		modelApiFormat: fields.modelApiFormat,
		searchDisabled: fields.searchDisabled,
		n8nSandboxServiceUrl: fields.n8nSandboxServiceUrl,
		browserUseEnabled: fields.browserUseEnabled,
		cloudBrowserEnabled: fields.cloudBrowserEnabled,
		cloudBrowserSavedLoginsMode: fields.cloudBrowserSavedLoginsMode,
		cloudBrowserSavedLoginSites: fields.cloudBrowserSavedLoginSites,
	},
	{ strict: true },
) {}
