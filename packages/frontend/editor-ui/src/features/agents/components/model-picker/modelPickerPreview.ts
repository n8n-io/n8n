import type { BaseTextKey } from '@n8n/i18n';

import type { AgentModelProvider } from '@/features/agents/model-providers';

import { byReleaseDate, type ModelPickerModel } from './modelPicker.utils';

/**
 * Before a credential exists, the public catalog can still say what a provider offers.
 * The provider confirms the list after the user connects it. Nothing in the preview can
 * be selected.
 */
export interface ProviderPreview {
	/** Current text models of the provider, newest first. */
	models: ModelPickerModel[];
	/** Every model of the provider: the current text models first, then snapshots and other kinds. */
	all: ModelPickerModel[];
}

/** Names that a provider's line shows before "and more". */
const LINE_NAMES = 3;

function isCurrentTextModel(model: ModelPickerModel): boolean {
	return !model.snapshot && (model.outputModalities?.includes('text') ?? true);
}

export function getProviderPreview(
	catalog: ModelPickerModel[],
	provider: AgentModelProvider,
): ProviderPreview {
	const served = catalog.filter((model) => model.provider === provider).sort(byReleaseDate);
	const models = served.filter(isCurrentTextModel);
	return { models, all: [...models, ...served.filter((model) => !isCurrentTextModel(model))] };
}

/** The line under a provider's name: the names it shows, and the sentence around them. */
export interface ProviderPreviewLine {
	/** The sentence around the names. Null when the names stand alone. */
	keypath: BaseTextKey | null;
	names: string;
}

/**
 * The provider's newest models. A longer list ends in "and more", with no count:
 * a count from the public catalog reads as a promise of access.
 */
export function providerPreviewLine(preview: ProviderPreview): ProviderPreviewLine {
	// A provider with only snapshots or other kinds still names them, as its preview lists them.
	const shown = preview.models.length > 0 ? preview.models : preview.all;
	if (shown.length === 0) {
		return { keypath: 'agents.modelPicker.preview.line.none', names: '' };
	}
	const names = shown
		.slice(0, LINE_NAMES)
		.map((model) => model.name)
		.join(', ');
	const more = preview.all.length > LINE_NAMES;
	return { keypath: more ? 'agents.modelPicker.preview.line.modelsMore' : null, names };
}
