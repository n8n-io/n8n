<script lang="ts">
import { defineComponent } from 'vue';
import VueMarkdownRender from 'vue-markdown-render';

export default defineComponent({
	name: 'RunDataMarkdown',
	components: {
		VueMarkdownRender,
	},
	props: {
		inputMarkdown: {
			type: String,
			required: true,
		},
	},
});
</script>

<template>
	<div :class="$style.markdown">
		<VueMarkdownRender :source="inputMarkdown" />
	</div>
</template>

<style lang="scss" module>
.markdown {
	width: 100%;
	height: 100%;
	overflow: auto;
	overflow-wrap: anywhere;
	padding: var(--spacing--sm) var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	color: var(--text-color--subtle);
	font-family: var(--font-family);
	line-height: var(--line-height--xl);

	h1,
	h2,
	h3,
	h4,
	h5,
	h6 {
		margin-top: var(--spacing--lg);
		margin-bottom: var(--spacing--sm);
		font-weight: var(--font-weight--medium);
		line-height: var(--line-height--lg);
		border-bottom: var(--border-width) solid var(--border-color--subtle);

		&:first-child {
			margin-top: 0;
		}
	}

	h1 {
		font-size: var(--font-size--2xl);
	}
	h2 {
		font-size: var(--font-size--xl);
	}
	h3 {
		font-size: var(--font-size--lg);
	}
	h4 {
		font-size: var(--font-size--md);
	}
	h5 {
		font-size: var(--font-size--sm);
	}
	h6 {
		font-size: var(--font-size--xs);
		color: var(--text-color--subtler);
	}

	p {
		margin: var(--spacing--sm) 0;
	}

	a {
		color: var(--color--primary);
		text-decoration: none;

		&:hover {
			text-decoration: underline;
			color: var(--color--primary);
		}
	}

	strong {
		font-weight: var(--font-weight--medium);
	}

	em {
		font-style: italic;
	}

	blockquote {
		padding: var(--spacing--xs) var(--spacing--sm);
		margin: var(--spacing--sm) 0;
		color: var(--text-color--subtler);
		border-left: 0.25em solid var(--border-color);
		background-color: var(--background--subtle);
		border-radius: var(--radius--sm);
	}

	code,
	pre {
		font-family: var(--font-family--monospace);
		font-size: var(--font-size--sm);
	}

	code {
		background-color: var(--background--subtle);
		padding: 0.2em 0.4em;
		border-radius: var(--radius--sm);
		color: var(--code--color--foreground);
	}

	pre {
		background-color: light-dark(var(--color--neutral-50), var(--color--neutral-950));
		padding: var(--spacing--sm);
		border-radius: var(--radius--lg);
		overflow-x: auto;
		border: var(--border-width) solid var(--border-color--subtle);

		code {
			background: none;
			padding: 0;
			color: inherit;
		}
	}

	ul,
	ol {
		margin: var(--spacing--sm) 0;
		padding-left: var(--spacing--lg);
	}

	table {
		border-collapse: collapse;
		width: 100%;
		margin: var(--spacing--sm) 0;
		font-size: var(--font-size--sm);

		th,
		td {
			border: var(--border-width) solid var(--border-color--subtle);
			padding: var(--spacing--2xs) var(--spacing--xs);
			text-align: left;
		}

		th {
			background-color: var(--table--header--color--background);
			font-weight: var(--font-weight--medium);
			color: var(--text-color);
		}

		tr:nth-child(even) {
			background-color: var(--table--row--color--background--even);
		}

		tr:hover {
			background-color: var(--table--row--color--background--hover);
		}
	}

	hr {
		border: 0;
		border-top: var(--border-width) solid var(--border-color--subtle);
		margin: var(--spacing--lg) 0;
	}

	img {
		max-width: 100%;
		border-radius: var(--radius--sm);
		box-shadow: var(--shadow--sm);
	}

	blockquote > :last-child {
		margin-bottom: 0;
	}
}
</style>
