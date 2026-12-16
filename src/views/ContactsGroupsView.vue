<script setup lang="ts">
import NcEmptyState from '../components/NcEmptyState.vue'
import NcIcon from '../components/NcIcon.vue'
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useAppStore } from '../stores/app'
import { useI18n } from '../i18n/composables/useI18n'

const store = useAppStore()
const router = useRouter()
const { t } = useI18n()

const groups = computed(() => store.groupList)
function nameOf(g: { id: string; name?: string }): string {
  return g.name || t('group.defaultName')
}
function goInfo(id: string) { router.push('/group/' + id + '/info') }

onMounted(() => store.refresh())
</script>

<template>
  <section class="nc-page nc-page--list">
    <header class="nc-header nc-header--center">
      <button class="nc-icon-btn" aria-label="返回" @click="router.push('/contacts')">
        <NcIcon name="arrow-left" :size="24"  />
      </button>
      <span class="nc-header__title">{{ t('contacts.groups') }}</span>
      <span class="nc-header__spacer"></span>
    </header>

    <div class="nc-page__body">
      <div v-if="groups.length" class="nc-cellgrp nc-cellgrp--flush">
        <div v-for="g in groups" :key="g.id" class="nc-cell" role="button" tabindex="0" @click="goInfo(g.id)">
          <span class="nc-avatar nc-avatar--cell nc-avatar--tint">
            <NcIcon name="users" :size="22"  />
          </span>
          <span class="nc-cell__label">{{ nameOf(g) }}({{ g.members.length }})</span>
          <NcIcon name="chevron-right" :size="16" class="nc-cell__chev" />
        </div>
      </div>
      <NcEmptyState v-else icon="inbox" :title="t('contacts.noGroups')" size="compact" />

      <button class="nc-btn nc-btn--primary nc-btn--block nc-u-mt-4" @click="router.push('/group/new')">
        {{ t('group.create.title') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 批次2视觉接线 */

.nc-cellgrp--flush > .nc-cell { min-height: 56px; }

</style>
