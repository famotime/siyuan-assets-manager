<template>
  <Teleport to="body">
    <div
      v-if="confirmState.visible"
      class="am-dialog-overlay am-confirm-dialog-overlay"
      style="z-index: 3000;"
      @click.self="cancel"
    >
      <div class="am-dialog am-confirm-dialog">
        <div class="am-dialog__header">
          <h3
            :style="{
              color: confirmState.options.danger ? 'var(--b3-theme-error)' : 'inherit',
              display: 'flex',
              alignItems: 'center',
            }"
          >
            <AlertTriangle
              v-if="confirmState.options.danger"
              :size="18"
              style="fill: none !important; margin-right: 6px; flex-shrink: 0;"
            />
            <span>{{ confirmState.options.title || t('common.confirmTitle') }}</span>
          </h3>
          <button
            class="am-dialog__close"
            :aria-label="t('common.close')"
            @click="cancel"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              stroke="currentColor"
              stroke-width="2"
              fill="none"
              style="fill: none !important;"
            >
              <line
                x1="18"
                y1="6"
                x2="6"
                y2="18"
              />
              <line
                x1="6"
                y1="6"
                x2="18"
                y2="18"
              />
            </svg>
          </button>
        </div>
        <div class="am-dialog__body">
          {{ confirmState.options.message }}
        </div>
        <div class="am-dialog__footer">
          <button
            class="am-btn am-btn--ghost"
            @click="cancel"
          >
            {{ confirmState.options.cancelText || t('common.cancel') }}
          </button>
          <button
            class="am-btn"
            :class="confirmState.options.danger ? 'am-btn--danger' : 'am-btn--primary'"
            @click="confirm"
          >
            {{ confirmState.options.confirmText || t('common.confirm') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { AlertTriangle } from 'lucide-vue-next'
import {
  onMounted,
  onUnmounted,
} from 'vue'
import { t } from '../i18n'
import {
  closeConfirm,
  confirmState,
} from '../utils/confirm'

function confirm() {
  closeConfirm(true)
}

function cancel() {
  closeConfirm(false)
}

// 监听键盘按键，在弹窗处于显示状态时支持按 Esc 快速取消
function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && confirmState.value.visible) {
    e.preventDefault()
    // stopImmediatePropagation：编辑器/历史弹窗等在 window 上也注册了捕获级
    // Esc 监听，stopPropagation 拦不住同一节点的其他监听器——
    // 否则取消确认框的同时整个编辑器/弹窗也被关闭，编辑内容丢失
    e.stopImmediatePropagation()
    cancel()
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', handleKeydown, true)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleKeydown, true)
  }
})
</script>
