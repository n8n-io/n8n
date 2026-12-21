import { describe, expect, it } from 'vitest';

import {
	builtInProviderDisplay,
	type ModelPickerModel,
} from '@/features/agents/components/model-picker/modelPicker.utils';
import {
	getProviderPreview,
	providerPreviewLine,
} from '@/features/agents/components/model-picker/modelPickerPreview';

function model(id: string, snapshot = false): ModelPickerModel {
	const { name: providerName, icon } = builtInProviderDisplay('openai');
	return { key: `openai/${id}`, id, provider: 'openai', providerName, icon, name: id, snapshot };
}

describe('providerPreviewLine', () => {
	it('names the snapshots of a provider that has no current model', () => {
		const preview = getProviderPreview([model('gpt-4o-2024-08-06', true)], 'openai');
		expect(providerPreviewLine(preview)).toEqual({ keypath: null, names: 'gpt-4o-2024-08-06' });
	});

	it('says that the models show after connecting when the catalog has none', () => {
		expect(providerPreviewLine(getProviderPreview([], 'openai')).keypath).toBe(
			'agents.modelPicker.preview.line.none',
		);
	});
});
