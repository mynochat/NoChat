// 本地合成提示音/来电铃声：不依赖外部音频文件，离线可用。
let ctx: AudioContext | null = null

function ensureCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  if (ctx) return ctx
  try {
    const Ctor = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    ctx = new Ctor()
    return ctx
  } catch { return null }
}

export function unlockAudio(): void {
  const c = ensureCtx()
  if (!c) return
  if (c.state === 'suspended') {
    void c.resume().then(() => { if (pendingMessageSound) playMessageSound() }).catch(() => {})
  } else if (pendingMessageSound) {
    playMessageSound()
  }
}

export function installAudioUnlock(): void {
  if (typeof window === 'undefined') return
  const unlock = () => unlockAudio()
  try {
    window.addEventListener('pointerdown', unlock, { passive: true })
    window.addEventListener('touchstart', unlock, { passive: true })
    window.addEventListener('keydown', unlock)
  } catch { /* noop */ }
}

function tone(c: AudioContext, freq: number, start: number, dur: number, gain = 0.08, type: OscillatorType = 'sine'): void {
  try {
    const o = c.createOscillator()
    const g = c.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, start)
    g.gain.setValueAtTime(0.0001, start)
    g.gain.exponentialRampToValueAtTime(gain, start + 0.015)
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur)
    o.connect(g).connect(c.destination)
    o.start(start)
    o.stop(start + dur + 0.03)
  } catch { /* 音频节点失败不影响主流程 */ }
}

/** 收到新消息：短促双音提示。 */
let pendingMessageSound = false

export function playMessageSound(): void {
  const c = ensureCtx()
  if (!c) return
  if (c.state !== 'running') {
    pendingMessageSound = true
    void c.resume().catch(() => {})
    return
  }
  pendingMessageSound = false
  const t = c.currentTime + 0.01
  tone(c, 880, t, 0.09, 0.07)
  tone(c, 660, t + 0.10, 0.12, 0.065)
}

let ringTimer: ReturnType<typeof setInterval> | null = null
let ringStop: (() => void) | null = null

export function stopRingtone(): void {
  if (ringTimer) { clearInterval(ringTimer); ringTimer = null }
  ringStop = null
}

/** 来电铃声：循环响铃，返回停止函数。 */
export function startRingtone(kind: 'voice' | 'video' = 'voice'): () => void {
  stopRingtone()
  const c = ensureCtx()
  if (!c) return () => {}
  const play = () => {
    if (c.state === 'suspended') void c.resume().catch(() => {})
    const t = c.currentTime + 0.02
    if (kind === 'video') {
      tone(c, 988, t, 0.16, 0.09)
      tone(c, 784, t + 0.20, 0.16, 0.09)
      tone(c, 988, t + 0.40, 0.16, 0.09)
      tone(c, 784, t + 0.60, 0.18, 0.09)
    } else {
      tone(c, 660, t, 0.26, 0.09)
      tone(c, 880, t + 0.30, 0.26, 0.09)
    }
  }
  play()
  ringTimer = setInterval(play, kind === 'video' ? 1700 : 1800)
  ringStop = () => stopRingtone()
  return ringStop
}
