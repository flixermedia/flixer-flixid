const API_BASE = 'https://cloud.flixer.dev/api'
const DB_SITE = 'https://db.flixer.dev'
const CAPTURE_SECONDS = 8
const TARGET_SAMPLE_RATE = 11025
const RING_CIRCUMFERENCE = 339.292
const MAX_HISTORY = 10

const loginView = document.getElementById('loginView')
const mainView = document.getElementById('mainView')
const signInBtn = document.getElementById('signInBtn')
const refreshAuthBtn = document.getElementById('refreshAuthBtn')
const signOutBtn = document.getElementById('signOutBtn')
const userChip = document.getElementById('userChip')
const tabBar = document.getElementById('tabBar')
const tabTitleEl = document.getElementById('tabTitle')
const listenBtn = document.getElementById('listenBtn')
const orbMicIcon = document.getElementById('orbMicIcon')
const orbTimer = document.getElementById('orbTimer')
const ringProgress = document.getElementById('ringProgress')
const visualizer = document.getElementById('visualizer')
const listenLabel = document.getElementById('listenLabel')
const statusText = document.getElementById('statusText')
const cancelBtn = document.getElementById('cancelBtn')
const resultCard = document.getElementById('resultCard')
const trackArt = document.getElementById('trackArt')
const trackTitle = document.getElementById('trackTitle')
const trackSub = document.getElementById('trackSub')
const confidenceBadge = document.getElementById('confidenceBadge')
const offsetBadge = document.getElementById('offsetBadge')
const flixerDbLink = document.getElementById('flixerDbLink')
const ytLink = document.getElementById('ytLink')
const copyBtn = document.getElementById('copyBtn')
const historySection = document.getElementById('historySection')
const historyList = document.getElementById('historyList')
const clearHistoryBtn = document.getElementById('clearHistoryBtn')

let activeSession = null
let activeAbortController = null
let currentMatchUrl = ''

function isValidSession(s) {
  return Boolean(s?.accessToken && s?.user?.uid && Date.now() / 1000 < (s.expiresAt || 0) - 30)
}

function renderAuthState(session) {
  if (isValidSession(session)) {
    activeSession = session
    loginView.classList.add('hidden')
    mainView.classList.remove('hidden')
    signOutBtn.classList.remove('hidden')
    userChip.textContent = session.user.displayName || session.user.email
    userChip.classList.remove('hidden')
  } else {
    activeSession = null
    mainView.classList.add('hidden')
    signOutBtn.classList.add('hidden')
    userChip.classList.add('hidden')
    loginView.classList.remove('hidden')
  }
}

async function renderHistory() {
  const { flixidHistory = [] } = await chrome.storage.local.get('flixidHistory')
  historyList.innerHTML = ''
  if (!flixidHistory.length) {
    historySection.classList.add('hidden')
    return
  }
  historySection.classList.remove('hidden')
  for (const item of flixidHistory) {
    const li = document.createElement('li')
    const a = document.createElement('a')
    a.className = 'history-item'
    a.href = item.url
    a.target = '_blank'
    a.rel = 'noopener'

    if (item.art) {
      const img = document.createElement('img')
      img.className = 'history-art'
      img.src = item.art
      img.alt = ''
      a.appendChild(img)
    } else {
      const placeholder = document.createElement('div')
      placeholder.className = 'history-art'
      a.appendChild(placeholder)
    }

    const meta = document.createElement('div')
    meta.className = 'history-meta'
    const t = document.createElement('div')
    t.className = 'history-title'
    t.textContent = item.title
    const sub = document.createElement('div')
    sub.className = 'history-sub'
    sub.textContent = item.sub || 'FlixerDB Track'
    meta.appendChild(t)
    meta.appendChild(sub)
    a.appendChild(meta)
    li.appendChild(a)
    historyList.appendChild(li)
  }
}

async function pushHistory(entry) {
  const { flixidHistory = [] } = await chrome.storage.local.get('flixidHistory')
  const filtered = flixidHistory.filter((h) => h.url !== entry.url)
  const next = [entry, ...filtered].slice(0, MAX_HISTORY)
  await chrome.storage.local.set({ flixidHistory: next })
  await renderHistory()
}

async function init() {
  const [{ flixidSession }, tabs] = await Promise.all([
    chrome.storage.local.get('flixidSession'),
    chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []),
  ])
  renderAuthState(flixidSession)
  await renderHistory()

  const activeTab = tabs?.[0]
  if (activeTab?.title) {
    tabTitleEl.textContent = activeTab.title
    tabBar.classList.remove('hidden')
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.flixidSession) {
    renderAuthState(changes.flixidSession.newValue)
  }
})

signInBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: `${DB_SITE}/contribute` })
})

refreshAuthBtn.addEventListener('click', async () => {
  const { flixidSession } = await chrome.storage.local.get('flixidSession')
  renderAuthState(flixidSession)
  if (!isValidSession(flixidSession)) {
    chrome.tabs.create({ url: DB_SITE })
  }
})

signOutBtn.addEventListener('click', async () => {
  await chrome.storage.local.remove('flixidSession')
  renderAuthState(null)
})

clearHistoryBtn.addEventListener('click', async () => {
  await chrome.storage.local.remove('flixidHistory')
  await renderHistory()
})

copyBtn.addEventListener('click', async () => {
  if (!currentMatchUrl) return
  try {
    await navigator.clipboard.writeText(currentMatchUrl)
    copyBtn.textContent = 'Copied!'
    setTimeout(() => {
      copyBtn.textContent = 'Copy Link'
    }, 1500)
  } catch {
    // Ignore clipboard failure
  }
})

function downsampleToMono11k(floatSamples, inputRate) {
  if (inputRate === TARGET_SAMPLE_RATE) return floatSamples
  const ratio = inputRate / TARGET_SAMPLE_RATE
  const outLen = Math.floor(floatSamples.length / ratio)
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i++) {
    out[i] = floatSamples[Math.floor(i * ratio)] || 0
  }
  return out
}

function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  return new Blob([view], { type: 'audio/wav' })
}

function drawVisualizer(analyser, ctx2d, width, height) {
  const bins = new Uint8Array(analyser.frequencyBinCount)
  analyser.getByteFrequencyData(bins)
  ctx2d.clearRect(0, 0, width, height)
  const barCount = 32
  const gap = 3
  const barW = (width - gap * (barCount - 1)) / barCount
  for (let i = 0; i < barCount; i++) {
    const val = bins[Math.floor((i * bins.length) / (barCount * 2))] || 0
    const h = Math.max(4, (val / 255) * (height - 6))
    const x = i * (barW + gap)
    const y = (height - h) / 2
    ctx2d.fillStyle = i % 2 === 0 ? '#a78bfa' : '#22d3ee'
    ctx2d.beginPath()
    ctx2d.roundRect(x, y, barW, h, 2)
    ctx2d.fill()
  }
}

async function captureTabWav(seconds, signal) {
  const stream = await new Promise((resolve, reject) => {
    chrome.tabCapture.capture({ audio: true, video: false }, (s) => {
      if (chrome.runtime.lastError || !s) {
        reject(new Error(chrome.runtime.lastError?.message || 'Could not capture audio from this tab'))
      } else {
        resolve(s)
      }
    })
  })

  const audioCtx = new AudioContext()
  const source = audioCtx.createMediaStreamSource(stream)
  source.connect(audioCtx.destination)

  const analyser = audioCtx.createAnalyser()
  analyser.fftSize = 128
  source.connect(analyser)

  await audioCtx.audioWorklet.addModule(chrome.runtime.getURL('capture-processor.js'))
  const workletNode = new AudioWorkletNode(audioCtx, 'flixid-capture')
  const chunks = []
  workletNode.port.onmessage = (e) => {
    if (e.data) chunks.push(e.data)
  }
  source.connect(workletNode)

  const ctx2d = visualizer.getContext('2d')
  const startMs = Date.now()
  let rafId = 0

  const cleanup = async () => {
    cancelAnimationFrame(rafId)
    workletNode.port.onmessage = null
    workletNode.disconnect()
    source.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    const sr = audioCtx.sampleRate
    await audioCtx.close().catch(() => undefined)
    return sr
  }

  try {
    await new Promise((resolve, reject) => {
      const tick = () => {
        if (signal.aborted) {
          reject(new DOMException('Cancelled', 'AbortError'))
          return
        }
        const elapsed = (Date.now() - startMs) / 1000
        const frac = Math.min(1, elapsed / seconds)
        ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - frac))
        orbTimer.textContent = `${Math.max(0, Math.ceil(seconds - elapsed))}s`
        if (ctx2d) drawVisualizer(analyser, ctx2d, visualizer.width, visualizer.height)
        if (elapsed >= seconds) {
          resolve()
          return
        }
        rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)
    })
  } catch (err) {
    await cleanup()
    throw err
  }

  const sampleRate = await cleanup()
  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0)
  const merged = new Float32Array(totalLen)
  let pos = 0
  for (const c of chunks) {
    merged.set(c, pos)
    pos += c.length
  }
  return encodeWav(downsampleToMono11k(merged, sampleRate), TARGET_SAMPLE_RATE)
}

function setListeningUI(active) {
  listenBtn.disabled = active
  listenBtn.classList.toggle('is-listening', active)
  orbMicIcon.classList.toggle('hidden', active)
  orbTimer.classList.toggle('hidden', !active)
  visualizer.classList.toggle('hidden', !active)
  cancelBtn.classList.toggle('hidden', !active)
  if (!active) {
    ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE)
  }
}

cancelBtn.addEventListener('click', () => {
  activeAbortController?.abort()
})

listenBtn.addEventListener('click', async () => {
  if (!isValidSession(activeSession)) {
    renderAuthState(null)
    return
  }

  activeAbortController = new AbortController()
  setListeningUI(true)
  resultCard.classList.add('hidden')
  listenLabel.textContent = 'Listening to Tab Audio…'
  statusText.textContent = 'Keep the audio playing'

  try {
    const wavBlob = await captureTabWav(CAPTURE_SECONDS, activeAbortController.signal)
    cancelBtn.classList.add('hidden')
    visualizer.classList.add('hidden')
    orbTimer.classList.add('hidden')
    orbMicIcon.classList.remove('hidden')
    listenLabel.textContent = 'Matching Fingerprint…'
    statusText.textContent = 'Querying FlixID index…'

    const form = new FormData()
    form.append('audio', wavBlob, 'clip.wav')

    const res = await fetch(`${API_BASE}/v1/flixid/match`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${activeSession.accessToken}` },
      body: form,
      signal: activeAbortController.signal,
    })
    if (res.status === 401) {
      await chrome.storage.local.remove('flixidSession')
      renderAuthState(null)
      throw new Error('Session expired. Please sign in again.')
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(err.error || `HTTP ${res.status}`)
    }
    const data = await res.json()
    if (!data.matched || !data.track) {
      listenLabel.textContent = 'Tap to Try Again'
      statusText.textContent = 'No matching song found in FlixerDB yet.'
      return
    }

    const tr = data.track
    const artist = tr.extra?.artist || tr.parent?.extra?.artist || ''
    const album = tr.extra?.album || tr.parent?.title || ''
    const subText = [artist, album].filter(Boolean).join(' · ')
    const rawImgUrl = tr.images?.[0]?.url || tr.parent?.images?.[0]?.url || ''
    const imgUrl = rawImgUrl.startsWith('/') ? `${API_BASE}${rawImgUrl}` : rawImgUrl
    const pageUrl = `${DB_SITE}/title/${encodeURIComponent(tr.slug || tr.shortId || tr.id)}`

    currentMatchUrl = pageUrl
    listenLabel.textContent = 'Match Found!'
    statusText.textContent = ''
    trackTitle.textContent = tr.title
    trackSub.textContent = subText
    confidenceBadge.textContent = `${Math.round((data.confidence || 0) * 100)}% match`
    offsetBadge.textContent = `@ ${data.offsetSeconds ?? 0}s`

    if (imgUrl) {
      trackArt.src = imgUrl
      trackArt.classList.remove('hidden')
    } else {
      trackArt.classList.add('hidden')
    }

    flixerDbLink.href = pageUrl
    const ytId = tr.externalIds?.youtube || tr.videos?.[0]?.youtubeId
    if (ytId) {
      ytLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}`
      ytLink.classList.remove('hidden')
    } else {
      ytLink.classList.add('hidden')
    }

    resultCard.classList.remove('hidden')
    await pushHistory({ title: tr.title, sub: subText, art: imgUrl, url: pageUrl })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      listenLabel.textContent = 'Tap to Identify Tab Audio'
      statusText.textContent = 'Cancelled.'
    } else {
      listenLabel.textContent = 'Tap to Retry'
      statusText.textContent = err instanceof Error ? err.message : 'Failed to identify audio'
    }
  } finally {
    activeAbortController = null
    setListeningUI(false)
  }
})

void init()
