<script setup lang="ts">
// 三套壳共用的详情区：一份页面逻辑，切换路由只换壳，不复制视图。
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { resolvePane, useLayout } from '../composables/useLayout'

const route = useRoute()
const { isPhone } = useLayout()
const pane = computed(() => resolvePane(route.path, !!route.query.c))
// 两栏以上遇到列表型路由：主区只放占位，绝不把列表视图再挂一遍。
const showDetail = computed(() => isPhone.value || !pane.value.listRoute)
const placeholderTitle = computed(() => pane.value.section === 'circles' ? '选择动态' : pane.value.section === 'contacts' ? '选择联系人' : '选择会话')
const placeholderDesc = computed(() => pane.value.section === 'circles' ? '仅显示你加入的圈子动态。' : pane.value.section === 'contacts' ? '仅显示你已添加的好友。' : '仅显示你添加的联系人的消息。')
const detailProps = computed<Record<string, unknown>>(() =>
  route.path === '/contacts' && route.query.c ? { pane: 'detail' } : {})
</script>

<template>
  <div class="nc-shell__detail"
    :class="{ 'nc-shell__detail--center': pane.centered, 'nc-shell__detail--list': pane.listRoute }">
    <router-view v-if="showDetail" v-slot="{ Component }">
      <component :is="Component" v-bind="detailProps" />
    </router-view>
    <div v-if="!showDetail" class="nc-detail-placeholder">
      <div class="nc-empty__icon">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.3 7.6L3 21l1.9-5.7A8.5 8.5 0 1 1 21 11.5Z"/></svg>
      </div>
      <div class="nc-empty__title">{{ placeholderTitle }}</div>
      <p class="nc-empty__desc">{{ placeholderDesc }}</p>
    </div>
  </div>
</template>

