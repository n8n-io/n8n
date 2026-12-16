import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref, useTemplateRef } from 'vue';

import N8nChatInput from '../../N8nChatInput/ChatInput.vue';

import { previewImage } from '../Attachment/Attachment.stories.utils';
import type { AttachmentProps } from '../Attachment/Attachment.types';
import N8nAttachment from '../Attachment/Attachment.vue';
import N8nAttachmentGroup from './AttachmentGroup.vue';

const meta = {
	title: 'Experimental/AttachmentGroup',
	tags: ['visual'],
	component: N8nAttachmentGroup,
} satisfies Meta<typeof N8nAttachmentGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

function useAttachments(initialAttachments: AttachmentProps[]) {
	const attachments = ref([...initialAttachments]);

	function onRemove(fileName: string) {
		attachments.value = attachments.value.filter((attachment) => attachment.fileName !== fileName);
	}

	return { attachments, onRemove };
}

const attachments: AttachmentProps[] = Array.from({ length: 8 }, (_, index) => ({
	fileName: `image-${index + 1}.jpg`,
	mimeType: 'image/jpeg',
	src: previewImage(index),
	href: previewImage(index),
}));

attachments.splice(2, 0, {
	fileName: 'workflow-backup-with-all-project-files12.zip',
	mimeType: 'application/zip',
});
attachments.splice(5, 0, {
	fileName: 'video.mp4',
	mimeType: 'video/mp4',
	src: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
	href: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
});
attachments.splice(8, 0, {
	fileName: 'quarterly-financial-report-final-version12.pdf',
	mimeType: 'application/pdf',
});
attachments.splice(10, 0, {
	fileName: 'workflow-setup-and-configuration-instructions.md',
	mimeType: 'text/markdown',
});
attachments.push(
	{
		fileName: 'workflow-export-without-a-file-extension',
		mimeType: 'application/octet-stream',
	},
	{
		fileName: 'workflow-backup-final-version12.longextension',
		mimeType: 'application/octet-stream',
	},
);

export const Placeholders: Story = {
	// Not in the visual tests: the video preview loads a remote video, so its first frame depends on the network.
	tags: ['!visual'],
	render: function renderAttachments() {
		return {
			components: { N8nAttachment, N8nAttachmentGroup },
			setup() {
				return useAttachments(attachments);
			},
			template: `
				<N8nAttachmentGroup>
					<N8nAttachment
						v-for="attachment in attachments"
						:key="attachment.fileName"
						v-bind="attachment"
						:is-removable="true"
						@remove="onRemove(attachment.fileName)"
						style="width: var(--height--4xl)"
					/>
				</N8nAttachmentGroup>
			`,
		};
	},
};

export const WithChatInput: Story = {
	parameters: {
		docs: {
			description: {
				story:
					'Focus the text input. Press Option+Up (Alt+Up) to focus the first attachment. Press Escape to return to the text input.',
			},
		},
	},
	render: function renderChatInput() {
		return {
			components: { N8nAttachment, N8nAttachmentGroup, N8nChatInput },
			setup() {
				const message = ref('');
				const attachmentGroup =
					useTemplateRef<InstanceType<typeof N8nAttachmentGroup>>('attachmentGroup');

				function onKeydown(event: KeyboardEvent) {
					if (
						!(event.target instanceof HTMLTextAreaElement) ||
						event.key !== 'ArrowUp' ||
						!event.altKey ||
						event.ctrlKey ||
						event.metaKey ||
						event.shiftKey ||
						event.isComposing
					) {
						return;
					}

					event.preventDefault();
					event.stopPropagation();
					attachmentGroup.value?.focus();
				}

				return { message, onKeydown, ...useAttachments(attachments.slice(0, 3)) };
			},
			template: `
				<N8nChatInput v-model="message" @keydown="onKeydown">
					<template #leading>
						<N8nAttachmentGroup ref="attachmentGroup">
							<N8nAttachment
								v-for="attachment in attachments"
								:key="attachment.fileName"
								v-bind="attachment"
								@remove="onRemove(attachment.fileName)"
							/>
						</N8nAttachmentGroup>
					</template>
				</N8nChatInput>
			`,
		};
	},
};

export const Default: Story = {
	render: function renderGroup() {
		return {
			components: { N8nAttachment, N8nAttachmentGroup },
			setup() {
				return useAttachments(attachments.slice(0, 2));
			},
			template: `
				<N8nAttachmentGroup>
					<N8nAttachment
						v-for="attachment in attachments"
						:key="attachment.fileName"
						v-bind="attachment"
						:is-removable="true"
						@remove="onRemove(attachment.fileName)"
						style="width: var(--height--4xl)"
					/>
				</N8nAttachmentGroup>
			`,
		};
	},
};
