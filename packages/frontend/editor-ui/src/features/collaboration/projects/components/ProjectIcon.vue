<script setup lang="ts">
import { getIconColor, N8nIcon, N8nText, type IconOrEmoji } from '@n8n/design-system';
type Props = {
	icon: IconOrEmoji;
	size?: 'mini' | 'small' | 'medium' | 'large';
	round?: boolean;
	borderLess?: boolean;
	color?: 'text-light' | 'text-base' | 'text-dark';
};

const props = withDefaults(defineProps<Props>(), {
	size: 'medium',
	round: false,
	borderLess: false,
	color: 'text-base',
});
</script>
<template>
	<div
		:class="[
			$style.container,
			$style[props.size],
			$style[props.color],
			{ [$style.round]: props.round, [$style.borderless]: props.borderLess },
		]"
	>
		<N8nIcon
			v-if="icon.type === 'icon'"
			:icon="icon.value"
			:class="$style.icon"
			:color="getIconColor(icon.color) ?? color"
		></N8nIcon>
		<N8nText v-else-if="icon.type === 'emoji'" color="text-light" :class="$style.emoji">
			{{ icon.value }}
		</N8nText>
	</div>
</template>

<style lang="scss" module>
// The icon inherits this color when its saved color names a variable that no theme defines.
.text-light {
	color: var(--color--text--tint-1);
}

.text-base {
	color: var(--color--text);
}

.text-dark {
	color: var(--color--text--shade-1);
}

.container {
	display: flex;
	align-items: center;
	justify-content: center;
	border: var(--border-width) var(--border-style) var(--color--foreground--tint-1);
	border-radius: var(--radius);

	&.round {
		border-radius: 50%;
	}

	&.borderless {
		border: none;
	}
}

.mini {
	width: var(--spacing--xs);
	height: var(--spacing--xs);

	.icon {
		font-size: var(--font-size--2xs);
	}

	.emoji {
		font-size: var(--font-size--3xs);
	}
}

.small {
	min-width: var(--spacing--lg);
	height: var(--spacing--lg);

	// A parent can set the emoji size, such as the navigation rail with larger icons.
	.emoji {
		font-size: var(--project-icon--emoji--font-size, var(--font-size--2xs));
	}
}

.medium {
	min-width: var(--spacing--xl);
	height: var(--spacing--xl);

	.emoji {
		font-size: var(--font-size--xs);
	}
}

.large {
	// Making this in line with user avatar size
	min-width: 40px;
	height: 40px;

	.emoji {
		font-size: var(--font-size--sm);
	}
}
</style>
