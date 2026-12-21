import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { isCustomFieldsFeatureEnabled } from './custom-fields-flag';

/**
 * Custom fields for workflows and agents. The tables are in `@n8n/db`,
 * because the workflow list filter in `@n8n/db` reads them.
 */
@BackendModule({ name: 'custom-fields', instanceTypes: ['main'] })
export class CustomFieldsModule implements ModuleInterface {
	async init() {
		if (!isCustomFieldsFeatureEnabled()) return;

		await import('./custom-fields.controller.js');

		const { CustomFieldsTelemetryEventRelay } = await import(
			'./custom-fields-telemetry.event-relay.js'
		);
		Container.get(CustomFieldsTelemetryEventRelay).init();
	}

	async settings() {
		return { enabled: isCustomFieldsFeatureEnabled() };
	}
}
