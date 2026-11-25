<script setup lang="ts">
import { ref } from 'vue';
import { N8nSlider, type SliderValue } from '@n8n/design-system';

const value = ref<SliderValue>([50]);
</script>

<template>
  <div class="slider-demo">
    <N8nSlider
      v-model="value"
      label="Volume"
      :min-value="0"
      :max-value="100"
      :step="10"
      show-step-markers
    />
  </div>
</template>

<style scoped>
.slider-demo {
  width: 100%;
}
</style>
