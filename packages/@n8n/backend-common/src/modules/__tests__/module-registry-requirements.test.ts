import type { ModuleMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import type { LicenseState } from '../../license-state';
import { ModuleRequirementError } from '../errors/module-requirement.error';
import { ModuleRegistry } from '../module-registry';
import type { ModulesConfig } from '../modules.config';

vi.mock('../module-manifest', () => ({
	MODULE_MANIFEST: {
		insights: { default: true },
		inbox: { default: true, requires: ['insights'] },
	},
	MODULE_NAMES: ['insights', 'inbox'],
}));

describe('requirements without the legacy flag', () => {
	it('should stop the start when the environment disables a required module', async () => {
		const config = mock<ModulesConfig>({ enabledModules: [], disabledModules: ['insights'] });
		const registry = new ModuleRegistry(mock(), mock(), mock(), config, mock());

		await expect(registry.loadModules()).rejects.toThrow(ModuleRequirementError);
		await expect(registry.loadModules()).rejects.toThrow('"inbox" requires "insights"');
	});

	it('should skip init when the required module is unlicensed', async () => {
		const inbox = { init: vi.fn() };
		const moduleMetadata = mock<ModuleMetadata>({
			getEntries: vi.fn().mockReturnValue([
				['insights', { licenseFlag: 'feat:testFeature', class: {} }],
				['inbox', { class: inbox }],
			]),
		});
		const licenseState = mock<LicenseState>({ isLicensed: vi.fn().mockReturnValue(false) });
		Container.get = vi.fn().mockReturnValue(inbox);
		const registry = new ModuleRegistry(moduleMetadata, licenseState, mock(), mock(), mock());

		await registry.initModules('main');

		expect(inbox.init).not.toHaveBeenCalled();
		expect(registry.isActive('inbox')).toBe(false);
	});
});
