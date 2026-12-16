import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { zhCN } from '../i18n/locales/zh-CN'

// #1028：只删划线片段，未划线内容保留。
describe('记录身份码页按划线精确精简（#1028）', () => {
  const v = readFileSync('src/views/IdentityCreateView.vue', 'utf8')
  it('保留说明行与「已记录」勾选框；删「你的」「于纸上」、警告前半句；标题/标签/文案正确', () => {
    expect(v).toContain('nc-subpage__lead')
    expect(v).toContain('leadParts')
    expect(v).toContain('confirm-row__box')
    expect(v).toContain('confirmed.value && words.value.length === 12')
    expect(zhCN['identity.code.title']).toBe('记录身份码')
    expect(zhCN['identity.code.lead']).toContain('唯一凭据')
    expect(zhCN['identity.code.lead']).not.toContain('于纸上')
    expect(zhCN['identity.code.lead']).toContain('请抄录或复制保存')
    expect(zhCN['identity.code.warn']).toBe('身份码丢失后，身份将无法找回。')
    expect(zhCN['identity.code.checked']).toBe('已记录')
  })
})