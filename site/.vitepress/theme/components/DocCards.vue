<script setup lang="ts">
import { withBase } from "vitepress";

/** A grid of linked cards for section landing pages: <DocCards :items="[{ title, text, link }]" /> */
defineProps<{ items: Array<{ title: string; text: string; link: string }> }>();
</script>

<template>
  <div class="doc-cards">
    <a v-for="item in items" :key="item.link" class="doc-card" :href="/^https?:/.test(item.link) ? item.link : withBase(item.link)">
      <strong>{{ item.title }}</strong>
      <span>{{ item.text }}</span>
    </a>
  </div>
</template>

<style scoped>
.doc-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 12px;
  margin: 20px 0 28px;
}
.doc-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 18px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  text-decoration: none !important;
  transition: border-color 0.15s, transform 0.15s;
}
.doc-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-1px);
}
.doc-card strong {
  color: var(--vp-c-text-1);
  font-size: 15px;
}
.doc-card span {
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 1.6;
}
</style>
