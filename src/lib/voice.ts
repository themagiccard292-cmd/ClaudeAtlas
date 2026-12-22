import { useStore } from '../store'
import { IS_LINUX } from './platform'
import { providerOf } from './providers'
import type { BackendClient, BackendEvent } from './backend'

const TARGET_RATE = 16000 // what Whisper wants; we record at the device's native rate and resample ourselves
const FRAME = 4096 // ScriptProcessor buffer (~85 ms at 48 kHz)
const MIC_WARM_MS = 60_000
const HOLD_MS = 350 // pressed longer than this = hold-to-talk; shorter = a tap that starts auto-stopping listening
const NO_SPEECH_GIVE_UP_MS = 9000
// “Work while I speak”: how often the sentence so far is sent, and the breath that counts as the end of a phrase
const PARTIAL_MS = 800
const BREATH_MS = 350

export function encodeWav(samples: Float32Array, sampleRate = TARGET_RATE): Uint8Array {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  w(0, 'RIFF')
  v.setUint32(4, 36 + samples.length * 2, true)
  w(8, 'WAVE')
  w(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true) // PCM
  v.setUint16(22, 1, true) // mono
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  w(36, 'data')
  v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]))
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true)
  }
  return new Uint8Array(buf)
}

/** Box-filter downsample (averaging acts as a crude low-pass, avoiding aliasing). */
export function resample(input: Float32Array, from: number, to = TARGET_RATE): Float32Array {
  if (from === to) return input
  const ratio = from / to
  const out = new Float32Array(Math.max(1, Math.floor(input.length / ratio)))
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let j = start; j < end; j++) sum += input[j]
    out[i] = sum / (end - start)
  }
  return out
}

export function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

const rms = (f: Float32Array): number => {
  let s = 0
  for (let i = 0; i < f.length; i++) s += f[i] * f[i]
  return Math.sqrt(s / f.length)
}

type Kind = 'hold' | 'tap' | 'vad'

function micHelp(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return IS_LINUX ? 'The microphone is blocked. Allow microphone access for DZA Vector in your system or sandbox settings.' : 'Windows is blocking the microphone. Open Settings → Privacy & security → Microphone and turn on “Let desktop apps access your microphone”.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Plug one in or pick a default input device in your system sound settings.'
  if (name === 'NotReadableError') return 'The microphone is in use by another app. Close it and try again.'
  return `Microphone unavailable: ${err instanceof Error ? err.message : String(err)}`
}

class VoiceEngine {
  private client: BackendClient | null = null
  private stream: MediaStream | null = null
  private ctx: AudioContext | null = null
  private proc: ScriptProcessorNode | null = null
  private rate = 48000
  private handsFree = false
  private pttHeld = false
  private downAt = 0
  private recording: Kind | null = null
  private frames: Float32Array[] = []
  private preRoll: Float32Array[] = []
  private noise = 0.008
  private loud = 0
  private quiet = 0
  private speechFrames = 0
  private startedAt = 0
  private warmTimer: number | undefined
  private lastLevelPush = 0
  private starting: Promise<boolean> | null = null
  private prepared = false
  // work while I speak: the sentence being spoken
  private sayId = ''
  private sentFrames = 0
  private breathSent = false
  private waitingSince = 0 // a part of the sentence is being transcribed (0 = no)
  // playback
  private playCtx: AudioContext | null = null
  private outAnalyser: AnalyserNode | null = null
  private queue: AudioBuffer[] = []
  private current: AudioBufferSourceNode | null = null
  private speaking = false
  private ttsStreaming = false
  private meterRaf = 0
  private ttsGen = 0 // bumped on stop: in-flight decodes from before the stop are dropped
  private decodeChain: Promise<void> = Promise.resolve() // keeps sentences in order

  init(client: BackendClient): void {
    this.client = client
    navigator.mediaDevices?.addEventListener?.('devicechange', () => {
      if (!this.recording && !this.pttHeld) this.releaseMic() // reopen on next use with the new default device
    })
  }

  private store = () => useStore.getState()
  private frameMs = () => (FRAME / this.rate) * 1000
  private frames_ = (ms: number) => Math.max(1, Math.ceil(ms / this.frameMs()))

  // ---------------------------------------------------------------- microphone
  private async ensureMic(): Promise<boolean> {
    window.clearTimeout(this.warmTimer)
    if (this.stream && this.ctx) {
      if (this.ctx.state === 'suspended') await this.ctx.resume()
      return true
    }
    if (this.starting) return this.starting
    this.starting = (async () => {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
        // Default sample rate (never force 16 kHz: engines disagree about resampling); we resample ourselves.
        this.ctx = new AudioContext()
        await this.ctx.resume() // hotkey-started capture has no user gesture: a suspended context would deliver no audio
        this.rate = this.ctx.sampleRate
        this.stream.getTracks().forEach((t) => (t.onended = () => this.releaseMic())) // device unplugged / revoked
        const src = this.ctx.createMediaStreamSource(this.stream)
        this.proc = this.ctx.createScriptProcessor(FRAME, 1, 1)
        this.proc.onaudioprocess = (e) => this.onFrame(new Float32Array(e.inputBuffer.getChannelData(0)))
        src.connect(this.proc)
        this.proc.connect(this.ctx.destination) // required for processing; we output silence
        this.store().setVoice({ micError: '' })
        if (!this.handsFree && !this.pttHeld && !this.recording) this.scheduleRelease() // hands-free was switched off while the mic was starting
        if (!this.prepared) {
          this.prepared = true
          this.client?.send({ type: 'voice.prepare' }) // start loading/downloading the speech model now, not on first sentence
        }
        return true
      } catch (err) {
        const msg = micHelp(err)
        this.store().setVoice({ micError: msg })
        this.store().toast(msg, 'error')
        this.releaseMic()
        return false
      } finally {
        this.starting = null
      }
    })()
    return this.starting
  }

  private releaseMic(): void {
    if (this.recording === 'vad') this.recording = null
    this.proc?.disconnect()
    this.proc = null
    void this.ctx?.close()
    this.ctx = null
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
  }

  private scheduleRelease(): void {
    window.clearTimeout(this.warmTimer)
    if (this.handsFree || this.pttHeld || this.recording) return
    this.warmTimer = window.setTimeout(() => !this.handsFree && !this.pttHeld && !this.recording && this.releaseMic(), MIC_WARM_MS)
  }

  // ---------------------------------------------------------------- hands-free
  async setHandsFree(on: boolean): Promise<void> {
    this.handsFree = on
    if (on) {
      if (!(await this.ensureMic())) {
        this.handsFree = false
        this.client?.send({ type: 'settings.set', patch: { hands_free: false } })
      }
    } else {
      if (this.recording === 'vad') this.cancelUtterance(true)
      this.scheduleRelease()
    }
    this.syncMode()
  }

  // ---------------------------------------------------------------- push-to-talk / tap-to-talk
  get isRecording(): boolean {
    return this.recording === 'hold' || this.recording === 'tap'
  }

  /** Pointer/hotkey pressed. Held = hold-to-talk. Tapped = keeps listening and stops by itself when you stop talking
   *  (or press again to send immediately). */
  async pttDown(): Promise<void> {
    if (this.recording === 'tap' || this.recording === 'hold') {
      this.finishUtterance('ptt') // second press while listening = "send now"
      return
    }
    if (this.pttHeld) return
    this.pttHeld = true
    this.downAt = performance.now()
    this.stopSpeaking()
    this.client?.send({ type: 'voice.speech_start' }) // pause whatever Claude is doing right now
    if (!(await this.ensureMic())) {
      this.pttHeld = false
      this.client?.send({ type: 'voice.speech_cancel' })
      return
    }
    // may have been released while the mic was still starting: that was a tap
    this.begin(this.pttHeld ? 'hold' : 'tap')
  }

  pttUp(): void {
    if (!this.pttHeld) return
    this.pttHeld = false
    if (this.recording === 'hold') {
      if (performance.now() - this.downAt < HOLD_MS) {
        this.recording = 'tap' // short press: keep listening, auto-stop on silence
        this.syncMode()
      } else this.finishUtterance('ptt')
    }
  }

  /** Alt+Space fallback when the backend's low-level key hook is unavailable (press toggles). */
  pttToggle(): void {
    if (this.isRecording) this.finishUtterance('ptt')
    else void this.pttDown().then(() => this.pttUp())
  }

  private live = () => this.store().settings.live_voice

  private newSentence(): void {
    this.sayId = crypto.randomUUID()
    this.sentFrames = 0
    this.breathSent = false
    this.waitingSince = 0
    this.store().setVoice({ heard: '' })
  }

  /** Work while I speak: send the sentence so far, so the task can start before it is finished. */
  private sendPartial(): void {
    if (!this.live() || this.speechFrames < this.frames_(300)) return
    if (this.quiet === 0) this.breathSent = false
    if (this.waitingSince && performance.now() - this.waitingSince < 8000) return // one at a time: a slow computer simply gets fewer
    const pause = this.quiet >= this.frames_(BREATH_MS)
    if (pause ? this.breathSent : this.frames.length - this.sentFrames < this.frames_(PARTIAL_MS)) return
    this.breathSent = pause
    this.sentFrames = this.frames.length
    this.waitingSince = performance.now()
    this.client?.send({ type: 'voice.partial', id: this.sayId, pause, mode: this.recording === 'vad' ? 'vad' : 'ptt', audio_b64: this.toWav(this.frames), chat_id: this.store().activeChatId, provider: providerOf(this.store()) })
  }

  private toWav(frames: Float32Array[]): string {
    const pcm = new Float32Array(frames.reduce((n, f) => n + f.length, 0))
    let o = 0
    for (const f of frames) {
      pcm.set(f, o)
      o += f.length
    }
    return toBase64(encodeWav(resample(pcm, this.rate)))
  }

  private begin(kind: Kind): void {
    this.newSentence()
    this.frames = []
    this.speechFrames = 0
    this.quiet = 0
    this.recording = kind
    this.startedAt = performance.now()
    this.syncMode()
    window.setTimeout(() => {
      // a context that produces no audio frames at all would otherwise fail silently
      if (this.recording === kind && this.frames.length === 0) {
        this.store().toast('The microphone is not delivering audio. Check your input device in your system sound settings.', 'error')
        this.cancelUtterance(true)
      }
    }, 2500)
  }

  // ---------------------------------------------------------------- frame processing
  private onFrame(frame: Float32Array): void {
    const level = rms(frame)
    this.pushLevel(this.speaking ? this.outLevel() : level)
    const gate = Math.max(0.012, this.noise * 3.0) * (this.speaking ? 2.6 : 1)

    if (this.recording === 'hold' || this.recording === 'tap') {
      this.frames.push(frame)
      if (level > gate) {
        this.speechFrames++
        this.quiet = 0
      } else this.quiet++
      if (this.frames.length > this.frames_(30_000)) return this.finishUtterance('ptt')
      this.sendPartial()
      if (this.recording === 'tap') {
        const heard = this.speechFrames >= this.frames_(300)
        if (heard && this.quiet >= this.frames_(1100)) return this.finishUtterance('ptt')
        if (!heard && performance.now() - this.startedAt > NO_SPEECH_GIVE_UP_MS) {
          this.store().toast('I didn’t hear anything. Click the mic and speak, or hold it while you talk.', 'info')
          this.cancelUtterance(true)
        }
      }
      return
    }
    if (!this.handsFree) return

    if (this.recording === 'vad') {
      this.frames.push(frame)
      if (level > gate) this.speechFrames++
      this.quiet = level < gate * 0.6 ? this.quiet + 1 : 0
      this.sendPartial()
      if (this.quiet >= this.frames_(1000) || this.frames.length > this.frames_(30_000)) {
        if (this.speechFrames < this.frames_(300)) this.cancelUtterance(true)
        else this.finishUtterance('vad')
      }
      return
    }
    this.preRoll.push(frame)
    if (this.preRoll.length > this.frames_(400)) this.preRoll.shift()
    if (level > gate) {
      this.loud++
      if (this.loud >= 2) {
        this.recording = 'vad'
        this.newSentence()
        this.frames = [...this.preRoll]
        this.speechFrames = this.loud
        this.quiet = 0
        this.loud = 0
        this.stopSpeaking() // barge-in: stop talking...
        this.client?.send({ type: 'voice.speech_start' }) // ...and pause execution immediately
        this.syncMode()
      }
    } else {
      this.loud = 0
      this.noise = this.noise * 0.97 + level * 0.03
    }
  }

  private cancelUtterance(notify: boolean): void {
    this.recording = null
    this.frames = []
    this.speechFrames = 0
    if (notify) this.client?.send({ type: 'voice.speech_cancel' })
    this.syncMode()
    this.scheduleRelease()
  }

  private finishUtterance(mode: 'ptt' | 'vad'): void {
    const frames = this.frames
    this.frames = []
    this.recording = null
    this.pttHeld = false
    this.speechFrames = 0
    this.syncMode()
    this.scheduleRelease()
    const total = frames.reduce((n, f) => n + f.length, 0)
    if (total < this.rate * 0.3) {
      this.client?.send({ type: 'voice.speech_cancel' })
      this.store().toast('That was too short — click the mic and try again.', 'info')
      return
    }
    this.store().setVoice({ mode: 'transcribing' })
    this.client?.send({ type: 'voice.utterance', mode, id: this.sayId, audio_b64: this.toWav(frames), chat_id: this.store().activeChatId, provider: providerOf(this.store()) })
  }

  // ---------------------------------------------------------------- UI plumbing
  private syncMode(): void {
    const st = this.store()
    const mode = this.speaking ? 'speaking' : this.recording || this.handsFree ? 'listening' : st.voice.mode === 'transcribing' ? 'transcribing' : 'idle'
    if (st.voice.mode !== mode) st.setVoice({ mode })
  }

  private pushLevel(level: number): void {
    const now = performance.now()
    if (now - this.lastLevelPush < 45) return
    this.lastLevelPush = now
    const v = Math.min(1, level * 9)
    this.store().setVoice({ level: v })
    window.api?.sendVoiceLevel(v, this.store().voice.mode)
  }

  // ---------------------------------------------------------------- backend events (TTS + hotkeys)
  handleBackendEvent(e: BackendEvent): void {
    if (e.type === 'tts.chunk') {
      this.ttsStreaming = !e.last
      const gen = this.ttsGen
      this.decodeChain = this.decodeChain.then(() => this.enqueue(e.audio_b64 as string, gen))
    } else if (e.type === 'tts.stop') this.stopLocal() // server told us to stop: do NOT echo tts.cancel back (would loop)
    else if (e.type === 'voice.status' && e.state === 'idle' && this.store().voice.mode === 'transcribing') this.syncMode()
    else if (e.type === 'voice.partial_done') {
      if (e.id === this.sayId) this.waitingSince = 0
    } else if (e.type === 'hotkey') {
      if (e.name === 'ptt_down') void this.pttDown()
      else if (e.name === 'ptt_up') this.pttUp()
    }
  }

  speak(text: string): void {
    this.client?.send({ type: 'tts.speak', text })
  }

  private outLevel(): number {
    const a = this.outAnalyser
    if (!a) return 0
    const buf = new Float32Array(a.fftSize)
    a.getFloatTimeDomainData(buf)
    return rms(buf)
  }

  private async enqueue(b64: string, gen: number): Promise<void> {
    try {
      this.playCtx ??= new AudioContext()
      if (this.playCtx.state === 'suspended') await this.playCtx.resume()
      if (!this.outAnalyser) {
        this.outAnalyser = this.playCtx.createAnalyser()
        this.outAnalyser.fftSize = 512
        this.outAnalyser.connect(this.playCtx.destination)
      }
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const decoded = await this.playCtx.decodeAudioData(bytes.buffer)
      if (gen !== this.ttsGen) return // stopped/barged-in while this was decoding
      this.queue.push(decoded)
      if (!this.current) this.playNext()
    } catch {
      /* undecodable chunk: skip */
    }
  }

  private playNext(): void {
    const buf = this.queue.shift()
    if (!buf || !this.playCtx || !this.outAnalyser) {
      this.current = null
      this.speaking = false
      cancelAnimationFrame(this.meterRaf)
      this.syncMode()
      return
    }
    const src = this.playCtx.createBufferSource()
    src.buffer = buf
    src.connect(this.outAnalyser)
    src.onended = () => {
      if (this.current === src) this.playNext()
    }
    this.current = src
    this.speaking = true
    this.syncMode()
    const meter = () => {
      if (!this.speaking) return
      if (!this.recording && !this.pttHeld) this.pushLevel(this.outLevel())
      this.meterRaf = requestAnimationFrame(meter)
    }
    cancelAnimationFrame(this.meterRaf)
    meter()
    src.start()
  }

  /** Stop playback on this client only. */
  private stopLocal(): void {
    this.ttsGen++
    this.queue = []
    const cur = this.current
    this.current = null
    if (cur) {
      cur.onended = null
      try {
        cur.stop()
      } catch {
        /* already stopped */
      }
    }
    this.speaking = false
    this.ttsStreaming = false
    cancelAnimationFrame(this.meterRaf)
    this.syncMode()
  }

  /** Stop playback and tell the backend to stop synthesising the rest. */
  stopSpeaking(): void {
    const wasActive = this.speaking || this.queue.length > 0 || this.ttsStreaming
    this.stopLocal()
    if (wasActive) this.client?.send({ type: 'tts.cancel' })
  }
}

export const voice = new VoiceEngine()
