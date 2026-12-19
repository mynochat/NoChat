<script setup lang="ts">
// 三套壳共用的详情区：一份页面逻辑，切换路由只换壳，不复制视图。
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { resolvePane, useLayout } from '../composables/useLayout'
import NcIcon from '../components/NcIcon.vue'

const route = useRoute()
const { isPhone } = useLayout()
const pane = computed(() => resolvePane(route.path, !!route.query.c))
// 两栏以上遇到列表型路由：主区只放占位，绝不把列表视图再挂一遍。
const showDetail = computed(() => isPhone.value || !pane.value.listRoute)
const placeholderTitle = computed(() => pane.value.section === 'circles' ? '选择动态' : pane.value.section === 'contacts' ? '选择联系人' : '选择会话')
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
        <NcIcon name="message-square" :size="32" />
      </div>
      <div class="nc-empty__title">{{ placeholderTitle }}</div>
    </div>
  </div>
</template>

