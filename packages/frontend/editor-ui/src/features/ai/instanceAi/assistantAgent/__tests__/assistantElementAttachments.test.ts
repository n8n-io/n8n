import type { InstanceAiElementAttachment } from '@n8n/api-types';

import { stagedElement, toElementComposerAttachment } from '../assistantElementAttachments';

const element: InstanceAiElementAttachment = {
	type: 'element',
	appId: 'app-1',
	tagName: 'button',
	text: 'Save',
};

describe('assistantElementAttachments', () => {
	it('stages the picked element with one chip that sends it as an attachment', () => {
		expect(toElementComposerAttachment(element)).toEqual({
			chip: { id: 'element', label: 'button: "Save"', icon: 'mouse-pointer' },
			clientContextPatch: { attachments: [element] },
		});
	});

	it('gives every pick the same chip id, so a new pick replaces the old one, even in another app', () => {
		const first = toElementComposerAttachment(element);
		const second = toElementComposerAttachment({ ...element, appId: 'app-2', tagName: 'h1' });

		expect(second.chip.id).toBe(first.chip.id);
	});

	it('finds the staged element among other chips', () => {
		const staged = [{ chip: { id: 'nodes:wf-1' } }, toElementComposerAttachment(element)];

		expect(stagedElement(staged)).toEqual(element);
	});

	it('returns null without a valid element chip', () => {
		expect(stagedElement([{ chip: { id: 'nodes:wf-1' } }])).toBeNull();
		expect(stagedElement([])).toBeNull();
		expect(
			stagedElement([{ chip: { id: 'element' }, clientContextPatch: { attachments: [{}] } }]),
		).toBeNull();
	});
});
