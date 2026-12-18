import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';

import { isCustomFieldsFeatureEnabled } from './custom-fields-flag';

/**
 * Custom fields for workflows and agents. The tables are in `@n8n/db`,
 * because the workflow list filter in `@n8n/db` reads them.
 */
@BackendModule({ name: 'custom-fields', instanceTypes: ['main'] })
export class CustomFieldsModule implements ModuleInterface {
	// No `init()` yet. When routes and services come, `init()` must return first
	// when `isCustomFieldsFeatureEnabled()` is false, like the service accounts module.

	async settings() {
		return { enabled: isCustomFieldsFeatureEnabled() };
	}
}
