<script setup lang="ts">
import { N8nButton, N8nIcon } from "@n8n/design-system";
import { onUnmounted, ref } from "vue";

const DOCS_URL = "http://localhost:4321";
const PROMPT = `Set up n8n design system for yourself by reading the docs at ${DOCS_URL}/get-started.`;

const copied = ref(false);
const message = ref("");
let resetTimer: ReturnType<typeof setTimeout> | undefined;

async function copyPrompt() {
  clearTimeout(resetTimer);
  try {
    await navigator.clipboard.writeText(PROMPT);
    copied.value = true;
    message.value = "Prompt copied";
  } catch {
    copied.value = false;
    message.value = "Copy failed. Try again.";
  }
  resetTimer = setTimeout(() => {
    copied.value = false;
    message.value = "";
  }, 2000);
}

onUnmounted(() => clearTimeout(resetTimer));
</script>

<template>
  <div class="add-to-agent">
    <N8nButton
      class="add-to-agent__button"
      variant="solid"
      size="large"
      @click="copyPrompt"
    >
      <span class="add-to-agent__logos" aria-hidden="true">
        <span class="add-to-agent__logo">
          <svg fill="none" viewBox="0 0 12 12">
            <path
              fill="currentColor"
              d="m2.355 7.978 2.36-1.324.04-.115-.04-.064H4.6l-.395-.024-1.349-.036-1.17-.049-1.132-.061-.286-.06L0 5.892l.028-.176.24-.16.343.03.76.051 1.139.079.826.048 1.224.128h.195l.027-.079-.067-.048-.051-.049-1.18-.798-1.275-.844-.669-.486-.361-.246-.182-.23-.08-.505.329-.36.44.03.113.03.446.343.954.738 1.245.917.183.152.072-.052.01-.037-.082-.137L3.950 3.01l-.723-1.245-.322-.516-.085-.31a1.5 1.5 0 0 1-.052-.364l.374-.507L3.348 0l.498.067.21.182.31.707.501 1.115.777 1.515.228.449.122.415.046.128h.079v-.073l.064-.853.118-1.048.115-1.347.04-.38.188-.455.373-.246.292.14.24.342-.033.222-.143.926-.28 1.451-.181.972h.106l.121-.122.492-.653.826-1.032.365-.41.426-.451.273-.216h.516l.38.565-.17.583-.531.673-.441.571-.632.85-.395.68.037.055.094-.01 1.428-.303.771-.14.92-.157.417.194.046.197-.165.404-.984.243-1.154.23-1.720.407-.021.015.024.03.775.073.331.019h.811l1.510.112.395.261.237.319-.04.242-.607.31-.82-.194-1.915-.455-.655-.164h-.091v.054l.546.534 1.003.905 1.255 1.165.063.29-.161.227-.17-.025-1.102-.828-.426-.373-.963-.81h-.064v.085l.222.324 1.173 1.760.06.54-.085.177-.304.106-.334-.06-.687-.963-.707-1.084-.571-.971-.07.04-.337 3.627-.159.185-.364.14-.304-.23-.16-.374.16-.738.195-.962.157-.765.143-.95.085-.316-.006-.021-.07.009-.716.984-1.090 1.472-.863.922-.208.082-.358-.184.034-.332.2-.294 1.194-1.518.72-.941.465-.543-.003-.079h-.027L2.065 9.28l-.565.073-.243-.228.03-.373.115-.122.954-.656z"
            />
          </svg>
        </span>
        <span class="add-to-agent__logo">
          <svg fill="currentColor" viewBox="0 0 256 256">
            <path
              d="M224.32,114.24a56,56,0,0,0-60.07-76.57A56,56,0,0,0,67.930,51.44a56,56,0,0,0-36.25,90.32A56,56,0,0,0,69,217,56.39,56.39,0,0,0,83.59,219a55.75,55.75,0,0,0,8.17-.61,56,56,0,0,0,96.31-13.78,56,56,0,0,0,36.25-90.32ZM182.85,54.43a40,40,0,0,1,28.56,48c-.95-.63-1.91-1.24-2.91-1.810L164,74.88a8,8,0,0,0-8,0l-44,25.41V81.81l40.5-23.38A39.76,39.76,0,0,1,182.85,54.43ZM144,137.24l-16,9.24-16-9.24V118.76l16-9.24,16,9.24ZM80,72a40,40,0,0,1,67.53-29c-1,.51-2,1-3,1.62L100,70.27a8,8,0,0,0-4,6.92V128l-16-9.24ZM40.86,86.93A39.75,39.75,0,0,1,64.12,68.57C64.05,69.71,64,70.850,64,72v51.38a8,8,0,0,0,4,6.93l44,25.4L96,165,55.5,141.57A40,40,0,0,1,40.86,86.93ZM73.15,201.57a40,40,0,0,1-28.56-48c.95.63,1.91,1.24,2.91,1.81L92,181.12a8,8,0,0,0,8,0l44-25.41v18.48l-40.5,23.38A39.76,39.76,0,0,1,73.15,201.57ZM176,184a40,40,0,0,1-67.52,29.05c1-.51,2-1.05,3-1.63L156,185.73a8,8,0,0,0,4-6.92V128l16,9.24Zm39.14-14.93a39.75,39.75,0,0,1-23.26,18.36c.07-1.14.12-2.28.12-3.43V132.62a8,8,0,0,0-4-6.93l-44-25.4,16-9.24,40.5,23.38A40,40,0,0,1,215.14,169.07Z"
            />
          </svg>
        </span>
        <span class="add-to-agent__logo">
          <N8nIcon icon="box" :size="12" />
        </span>
      </span>
      Add to your agent
      <N8nIcon
        class="add-to-agent__copy"
        :icon="copied ? 'check' : 'copy'"
        aria-hidden="true"
      />
    </N8nButton>
    <span class="add-to-agent__status" role="status">{{ message }}</span>
  </div>
</template>

<style scoped>
.add-to-agent {
  position: relative;
  display: inline-flex;
}
.add-to-agent__button {
  gap: var(--spacing--xs);
  border-radius: var(--radius--full);
}
.add-to-agent__logos {
  display: inline-flex;
}
.add-to-agent__logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--spacing--lg);
  height: var(--spacing--lg);
  border: 1px solid currentColor;
  border-radius: var(--radius--full);
  opacity: 0.8;
}
.add-to-agent__logo + .add-to-agent__logo {
  margin-left: calc(var(--spacing--3xs) * -2);
}
.add-to-agent__logo svg {
  width: var(--spacing--xs);
  height: var(--spacing--xs);
}
.add-to-agent__copy {
  opacity: 0.7;
}
.add-to-agent__status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
