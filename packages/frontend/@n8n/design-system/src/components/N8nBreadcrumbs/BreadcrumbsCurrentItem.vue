<script lang="ts" setup>
/** Props for a last crumb that the caller renders after `N8nBreadcrumbs`. */
export type BreadcrumbsCurrentItemProps = {
	/** Text between the previous crumb and this one. Use the same value as `N8nBreadcrumbs`. */
	separator?: string;
	/** Shows the separator. Set it to false when no crumb comes before this one. */
	showSeparator?: boolean;
	/** Extra class for the separator, for example to hide it in a caller's container query. */
	separatorClass?: string;
};

/** Slots of `N8nBreadcrumbsCurrentItem`. */
export type BreadcrumbsCurrentItemSlots = {
	/** The crumb content, for example an editable name. */
	default(): unknown;
};

defineOptions({ name: 'N8nBreadcrumbsCurrentItem' });

withDefaults(defineProps<BreadcrumbsCurrentItemProps>(), {
	separator: '/',
	showSeparator: true,
});
defineSlots<BreadcrumbsCurrentItemSlots>();
</script>

<template>
	<!-- Matches the medium theme of N8nBreadcrumbs, whose #append slot sits outside its list -->
	<span :class="$style.container">
		<span
			v-if="showSeparator"
			:class="[$style.separator, separatorClass]"
			aria-hidden="true"
			data-test-id="breadcrumbs-current-item-separator"
		>
			{{ separator }}
		</span>
		<span :class="$style.item">
			<slot />
		</span>
	</span>
</template>

<style lang="scss" module>
.container {
	display: flex;
	align-items: center;
	min-width: 0;
}

.separator,
.item {
	padding: var(--spacing--3xs) var(--spacing--4xs) var(--spacing--4xs);
}

.separator {
	font-size: var(--font-size--xl);
	color: var(--color--foreground);
	user-select: none;
}

.item {
	display: block;
	min-width: 0;
	font-size: var(--font-size--sm);
	color: var(--color--text--shade-1);
}
</style>
