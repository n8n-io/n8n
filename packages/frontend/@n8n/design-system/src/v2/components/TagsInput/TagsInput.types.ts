import type { AriaAttributes } from 'vue';

import type { AcceptableInputValue, TagsInputRootEmits, TagsInputRootProps } from './reka-ui';
import type { InputSize } from '../../../components/N8nInput/Input.types';

export type TagsInputValue = AcceptableInputValue;

export type TagsInputSizes = InputSize;

export interface TagsInputOwnProps {
	size?: TagsInputSizes;
	embedded?: boolean;
	placeholder?: string;
	autoFocus?: boolean;
}

export type TagsInputProps = TagsInputRootProps<TagsInputValue> & TagsInputOwnProps;

export type TagsInputEmits = TagsInputRootEmits<TagsInputValue>;

export type TagsInputTagUi = {
	text: string;
	delete: string;
};

export type TagsInputSlots = {
	input?: (
		props: Pick<
			AriaAttributes,
			'aria-invalid' | 'aria-labelledby' | 'aria-describedby' | 'aria-required'
		> & {
			id?: string;
			placeholder: string;
			autoFocus?: boolean;
			disabled?: boolean;
			class: string;
		},
	) => unknown;
	/**
	 * Content at the end of the field, outside the scrolling tags.
	 * The slot is unstyled. The caller positions it.
	 */
	trailing?: () => unknown;
	tag?: (props: {
		value: TagsInputValue;
		displayValue: string;
		index: number;
		disabled: boolean;
		ui: TagsInputTagUi;
	}) => unknown;
};
