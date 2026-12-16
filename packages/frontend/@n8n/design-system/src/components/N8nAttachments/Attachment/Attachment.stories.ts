import type { Meta, StoryObj } from '@storybook/vue3-vite';

import { previewImage } from './Attachment.stories.utils';
import N8nAttachment from './Attachment.vue';

const meta = {
	title: 'Experimental/Attachment',
	tags: ['visual'],
	component: N8nAttachment,
	args: {
		isRemovable: true,
		onRemove: function onRemove() {
			window.alert('Remove attachment');
		},
		fileName: 'image.jpg',
		mimeType: 'image/jpeg',
		src: previewImage(),
	},
	render: function renderAttachment(args) {
		return {
			components: { N8nAttachment },
			setup() {
				return { args };
			},
			template: '<N8nAttachment v-bind="args" style="width: var(--height--4xl)" />',
		};
	},
} satisfies Meta<typeof N8nAttachment>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const VideoWithoutPreview: Story = {
	args: {
		fileName: 'clip.mp4',
		mimeType: 'video/mp4',
		src: undefined,
	},
};

export const WithFileLink: Story = {
	args: {
		href: previewImage(),
	},
};

export const NotRemovable: Story = {
	args: { isRemovable: false },
};

export const LongPdfFileName: Story = {
	args: {
		fileName: 'quarterly-financial-report-final-version12.pdf',
		mimeType: 'application/pdf',
		src: undefined,
	},
};

export const LongMarkdownFileName: Story = {
	args: {
		fileName: 'workflow-setup-and-configuration-instructions.md',
		mimeType: 'text/markdown',
		src: undefined,
	},
};

export const LongFileNameWithoutExtension: Story = {
	args: {
		fileName: 'workflow-export-without-a-file-extension',
		mimeType: 'application/octet-stream',
		src: undefined,
	},
};

export const LongFileExtension: Story = {
	args: {
		fileName: 'workflow-backup-final-version12.longextension',
		mimeType: 'application/octet-stream',
		src: undefined,
	},
};
