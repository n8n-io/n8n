<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { N8nButton } from '@n8n/design-system';

const i18n = useI18n();
</script>

<template>
	<N8nButton
		variant="ghost"
		:class="$style.googleAuthBtn"
		:aria-label="i18n.baseText('credentialEdit.oAuthButton.signInWithGoogle')"
	>
		<span :class="$style.googleAuthContent">
			<svg
				xmlns="http://www.w3.org/2000/svg"
				width="20"
				height="20"
				fill="none"
				viewBox="12 10 20 20"
				aria-hidden="true"
			>
				<path
					fill="#4285f4"
					d="M31.6 20.227c0-.709-.064-1.39-.182-2.045H22v3.868h5.382a4.6 4.6 0 0 1-1.996 3.018v2.51h3.232c1.891-1.742 2.982-4.305 2.982-7.35"
				/>
				<path
					fill="#34a853"
					d="M22 30c2.7 0 4.964-.895 6.618-2.423l-3.232-2.509c-.895.6-2.04.955-3.386.955-2.605 0-4.81-1.76-5.596-4.123h-3.34v2.59A10 10 0 0 0 22 30"
				/>
				<path
					fill="#fbbc04"
					d="M16.405 21.9c-.2-.6-.314-1.24-.314-1.9s.113-1.3.313-1.9v-2.59h-3.34A10 10 0 0 0 12 20c0 1.614.386 3.14 1.064 4.49z"
				/>
				<path
					fill="#e94235"
					d="M22 13.977c1.468 0 2.786.505 3.823 1.496l2.868-2.869C26.959 10.992 24.695 10 22 10c-3.91 0-7.29 2.24-8.936 5.51l3.34 2.59c.787-2.364 2.991-4.123 5.596-4.123"
				/>
			</svg>
			<span :class="$style.googleAuthLabel">{{
				i18n.baseText('credentialEdit.oAuthButton.signInWithGoogle')
			}}</span>
		</span>
	</N8nButton>
</template>

<style module lang="scss">
.googleAuthBtn {
	display: inline-flex;
	cursor: pointer;
	padding: 0;
	width: 175px;
	height: 40px;
	border: 1px solid #747775;
	border-radius: 4px;
	background: #fff;
	box-shadow: none;

	&:hover,
	&:active {
		background: #fff;
		box-shadow: none;
	}

	&:not([aria-disabled='true']):hover,
	&:not([aria-disabled='true']):active {
		.googleAuthContent {
			filter: brightness(0.9);
		}
	}

	&:not([aria-disabled='true']):active .googleAuthContent {
		filter: brightness(0.9);
	}

	&:focus {
		outline: none;
	}

	&:focus-visible {
		outline: var(--focus--border-width, 1px) solid
			var(--focus--border-color, var(--color--secondary));
		outline-offset: 2px;
	}

	&[aria-disabled='true'] {
		opacity: 1;
		.googleAuthContent {
			opacity: 0.56;
		}
		cursor: not-allowed;
	}
}

.googleAuthContent {
	display: inline-flex;
	align-items: center;
	width: 100%;
	height: 100%;
	padding: 0 12px;
	gap: 16px;
	box-sizing: border-box;
}

.googleAuthLabel {
	font-family: Roboto, Arial, sans-serif;
	font-size: 14px;
	font-weight: 500;
	line-height: 20px;
	color: #1f1f1f;
	white-space: nowrap;
}
</style>
