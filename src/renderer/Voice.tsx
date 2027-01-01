import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Mic, Square, X } from 'lucide-react'
import { api, useWorkspace } from './workspace'
import { Dialog, Icon, useT } from './ui'
import { insertTranscript, type Selection } from './draftVoice'
import './voice.css'

export function VoiceLanguage() {
  const { state, settings } = useWorkspace()
  const t = useT()
  return (
    <label>
      {t('Язык диктовки', 'Dictation language')}
      <select
        data-testid="voice-language"
        data-initial-focus
        value={state.settings.voiceLanguage ?? state.settings.lang}
        onChange={(e) => {
          const voiceLanguage = e.target.value
          if (voiceLanguage === 'ru' || voiceLanguage === 'uk' || voiceLanguage === 'en')
            void settings({ voiceLanguage })
        }}
      >
        <option value="ru">Русский</option>
        <option value="en">English</option>
        <option value="uk">Українська</option>
      </select>
    </label>
  )
}

type Recording = {
  id: string
  original: Selection
  context?: AudioContext
  stream?: MediaStream
  node?: AudioWorkletNode
  timer?: number
}
function release(session: Recording) {
  clearTimeout(session.timer)
  session.stream?.getTracks().forEach((track) => track.stop())
  if (session.node) {
    session.node.port.close()
    session.node.disconnect()
  }
  if (session.context && session.context.state !== 'closed') void session.context.close()
}

export function useVoice(
  input: RefObject<HTMLTextAreaElement | null>,
  change: (s: string) => void,
  editId: string | undefined,
  blocked: boolean,
) {
  const { state } = useWorkspace()
  const t = useT()
  const [stage, set] = useState<'idle' | 'prepare' | 'consent' | 'download' | 'listen' | 'finish'>('idle')
  const [preview, show] = useState('')
  const [error, fail] = useState('')
  const session = useRef<Recording | undefined>(undefined)
  const meter = useRef<HTMLSpanElement>(null)
  const live = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (live.current) live.current.scrollTop = live.current.scrollHeight
  }, [preview])
  const latest = useRef(change)
  useLayoutEffect(() => {
    latest.current = change
  })
  const active = stage !== 'idle'
  const title = t('Голосовой ввод', 'Voice input')
  const stop = t('Завершить диктовку', 'Finish dictation')
  const cancel = t('Отменить диктовку', 'Cancel dictation')
  const engineError = t('Ошибка распознавания. Повторите диктовку.', 'Recognition failed. Please try again.')
  function dispose() {
    const s = session.current
    if (s) {
      session.current = undefined
      release(s)
      void api.voice.cancel(s.id)
    }
  }
  function end(reason = '') {
    dispose()
    set('idle')
    show('')
    fail(reason)
    input.current?.focus()
  }
  useLayoutEffect(() => {
    set('idle')
    show('')
    fail('')
    return dispose
  }, [editId])
  useLayoutEffect(() => {
    if (!active || stage === 'consent') return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"],dialog[open]')) {
        e.preventDefault()
        e.stopPropagation()
        end()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [stage, active])

  function finish() {
    const s = session.current
    if (!s?.node || stage !== 'listen') return
    set('finish')
    s.node.port.postMessage('flush')
    s.stream?.getTracks().forEach((track) => track.stop())
    s.timer = window.setTimeout(() => {
      if (session.current === s) end(engineError)
    }, 5000)
  }
  async function start(download: boolean) {
    const field = input.current
    if (!field || session.current || blocked) return
    const { value, selectionStart, selectionEnd } = field
    const s: Recording = { id: crypto.randomUUID(), original: { value, selectionStart, selectionEnd } }
    session.current = s
    const current = () => session.current === s
    const language = state.settings.voiceLanguage ?? state.settings.lang
    fail('')
    set(download ? 'download' : 'prepare')
    try {
      const result = await api.voice.start({ id: s.id, language, download })
      if (!current()) return
      if (!result.ok || result.value === 'engine') return end(engineError)
      if (result.value === 'download') {
        session.current = undefined
        set('consent')
        return
      }
      if (result.value === 'network')
        return end(
          t(
            'Не удалось загрузить модель. Проверьте подключение к GitHub.',
            'Model download failed. Check connectivity to GitHub.',
          ),
        )
      const context = (s.context = new AudioContext({ sampleRate: 16000 }))
      await context.audioWorklet.addModule('./capture.js')
      if (!current()) return
      try {
        s.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
      } catch {
        if (current())
          end(
            t(
              'Микрофон недоступен. Проверьте устройство и разрешения системы.',
              'Microphone unavailable. Check your device and system permissions.',
            ),
          )
        return
      }
      if (!current()) return release(s)
      const lost = () => {
        if (current()) end(t('Микрофон отключён.', 'Microphone disconnected.'))
      }
      s.stream.getAudioTracks()[0].onended = lost
      const node = (s.node = new AudioWorkletNode(context, 'microphone', {
        channelCount: 1,
        channelCountMode: 'explicit',
      }))
      node.onprocessorerror = lost
      let pending = 0
      let queue = Promise.resolve()
      node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
        if (!current()) return
        if (data && meter.current) {
          // Reuse the existing PCM block, without a second audio graph or a React render.
          const bars = meter.current.children
          const step = Math.ceil(data.length / bars.length)
          for (let i = 0; i < bars.length; i++) {
            let peak = 0
            for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j++)
              peak = Math.max(peak, Math.abs(data[j]))
            const bar = bars.item(i)
            if (bar instanceof HTMLElement)
              bar.style.setProperty('--level', String(Math.min(1, 0.15 + Math.sqrt(peak) * 1.65)))
          }
        }
        if (!data) release(s)
        if (++pending > 32) return end(engineError)
        queue = queue
          .then(async () => {
            if (!current()) return
            const reply = await api.voice.push({ id: s.id, pcm: data ?? undefined })
            pending--
            if (!current()) return
            if (!reply.ok) return end(engineError)
            if (data) return show(reply.value)
            const field = input.current
            if (!reply.value || !field)
              return end(
                t('Речь не распознана. Попробуйте ещё раз.', 'No speech detected. Please try again.'),
              )
            const next = insertTranscript(s.original, field, reply.value)
            if (next.value.length > field.maxLength)
              return end(t('В сообщении недостаточно места.', 'Message length limit reached.'))
            latest.current(next.value)
            end()
            requestAnimationFrame(() => field.setSelectionRange(next.caret, next.caret))
          })
          .catch(() => {
            if (current()) end(engineError)
          })
      }
      context.createMediaStreamSource(s.stream).connect(node).connect(context.destination)
      await context.resume()
      if (current()) set('listen')
    } catch {
      if (current()) end(engineError)
    }
  }
  const listening = stage === 'listen'
  return {
    active,
    control: (
      <Icon
        data-testid="voice"
        className="voice-toggle"
        label={listening ? stop : title}
        aria-pressed={listening}
        disabled={active ? !listening : blocked}
        onClick={() => (listening ? finish() : void start(false))}
      >
        {listening ? <Square fill="currentColor" /> : <Mic />}
      </Icon>
    ),
    dialog:
      stage === 'consent' ? (
        <Dialog title={title} close={() => end()}>
          <div className="flow">
            <p>
              {t(
                'TinyASR работает на устройстве. Аудио не сохраняется. Текст появится в черновике.',
                'TinyASR runs on your device. Audio is never saved. Text goes into your draft.',
              )}
            </p>
            <VoiceLanguage />
            <button
              data-testid="voice-download"
              className="primary"
              disabled={blocked}
              onClick={() => void start(true)}
            >
              {t('Скачать с GitHub и начать · 35 МБ', 'Download from GitHub and start · 35 MB')}
            </button>
          </div>
        </Dialog>
      ) : null,
    panel:
      (active && stage !== 'consent') || error ? (
        <div className="dictation" data-testid="voice-panel">
          {listening && (
            <span ref={meter} className="sound" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          )}
          <span ref={live} role={error ? 'alert' : 'status'}>
            {error ||
              (listening
                ? preview || t('Слушаю…', 'Listening…')
                : stage === 'download'
                  ? t('Загрузка TinyASR…', 'Downloading TinyASR…')
                  : stage === 'finish'
                    ? t('Распознавание…', 'Transcribing…')
                    : t('Подготовка…', 'Preparing…'))}
          </span>
          <Icon
            label={active ? cancel : t('Закрыть', 'Dismiss')}
            data-testid="voice-cancel"
            onClick={() => end()}
          >
            <X />
          </Icon>
        </div>
      ) : null,
  }
}
