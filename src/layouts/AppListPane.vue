<script setup lang="ts">
// 列表列内容：一份页面逻辑三套壳——PC/平板只把现有列表视图装进窄列。
import MessagesView from '../views/MessagesView.vue'
import ContactsView from '../views/ContactsView.vue'
import DiscoverView from '../views/DiscoverView.vue'
import MeNavList from './MeNavList.vue'
import MeetNavList from './MeetNavList.vue'
import type { ListKind } from '../composables/useLayout'

defineProps<{ list: ListKind }>()
</script>

<template>
  <div class="nc-list-host">
    <MessagesView v-if="list === 'messages'" />
    <ContactsView v-else-if="list === 'contacts'" />
    <DiscoverView v-else-if="list === 'circles'" headless />
    <MeNavList v-else-if="list === 'me'" />
    <MeetNavList v-else-if="list === 'meet'" />
  </div>
</template>

<style scoped>
.nc-list-host { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.nc-list-host > :deep(.nc-page) { height: 100%; border: 0; }
</style>
