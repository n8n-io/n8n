<template>
	<ul :class="$style.list">
		<slot />
	</ul>
</template>

<style module lang="scss">
.list {
	display: flex;
	flex-direction: column;
	margin: 0;
	padding: 0;
	list-style: none;
}
</style>
