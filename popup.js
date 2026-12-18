const API_BASE = 'https://cloud.flixer.dev/api'
const DB_SITE = 'https://db.flixer.dev'
const CAPTURE_SECONDS = 8
const TARGET_SAMPLE_RATE = 11025

const loginView = document.getElementById('loginView')
const mainView = document.getElementById('mainView')
const signInBtn = document.getElementById('signInBtn')
const signOutBtn = document.getElementById('signOutBtn')
const userNameEl = document.getElementById('userName')
const listenBtn = document.getElementById('listenBtn')
const listenLabel = document.getElementById('listenLabel')
const statusText = document.getElementById('statusText')
const resultCard = document.getElementById('resultCard')
const trackArt = document.getElementById('trackArt')
const trackTitle = document.getElementById('trackTitle')
const trackSub = document.getElementById('trackSub')
const confidenceBadge = document.getElementById('confidenceBadge')
const offsetBadge = document.getElementById('offsetBadge')
const flixerDbLink = document.getElementById('flixerDbLink')
const ytLink = document.getElementById('ytLink')

let activeSession = null

function isValidSession(s) {
  return Boolean(s?.accessToken && s?.user?.uid && Date.now() / 1000 < (s.expiresAt || 0) - 30)
}

function renderAuthState(session) {
  if (isValidSession(session)) {
    activeSession = session
    loginView.classList.add('hidden')
    mainView.classList.remove('hidden')
    signOutBtn.classList.remove('hidden')
    userNameEl.textContent = session.user.displayName || session.user.email
  } else {
    activeSession = null
    mainView.classList.add('hidden')
    signOutBtn.classList.add('hidden')
    loginView.classList.remove('hidden')
  }
}

async function init() {
  const { flixidSession } = await chrome.storage.local.get('flixidSession')
  renderAuthState(flixidSession)
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.flixidSession) {
    renderAuthState(changes.flixidSession.newValue)
  }
})

signInBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: `${DB_SITE}/contribute` })
})

signOutBtn.addEventListener('click', async () => {
  await chrome.storage.local.remove('flixidSession')
  renderAuthState(null)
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

async function captureTabWav(seconds) {
  const stream = await new Promise((resolve, reject) => {
    chrome.tabCapture.capture({ audio: true, video: false }, (s) => {
      if (chrome.runtime.lastError || !s) {
        reject(new Error(chrome.runtime.lastError?.message || 'Could not capture tab audio'))
      } else {
        resolve(s)
      }
    })
  })

  const audioCtx = new AudioContext()
  const source = audioCtx.createMediaStreamSource(stream)
  // Keep tab audio audible while capturing.
  source.connect(audioCtx.destination)

  const processor = audioCtx.createScriptProcessor(4096, 1, 1)
  const chunks = []
  processor.onaudioprocess = (e) => {
    chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
  }
  source.connect(processor)
  processor.connect(audioCtx.destination)

  await new Promise((r) => setTimeout(r, seconds * 1000))

  processor.disconnect()
  source.disconnect()
  stream.getTracks().forEach((t) => t.stop())
  const sampleRate = audioCtx.sampleRate
  await audioCtx.close()

  const totalLen = chunks.reduce((acc, c) => acc + c.length, 0)
  const merged = new Float32Array(totalLen)
  let pos = 0
  for (const c of chunks) {
    merged.set(c, pos)
    pos += c.length
  }
  const downsampled = downsampleToMono11k(merged, sampleRate)
  return encodeWav(downsampled, TARGET_SAMPLE_RATE)
}

listenBtn.addEventListener('click', async () => {
  if (!isValidSession(activeSession)) {
    renderAuthState(null)
    return
  }
  listenBtn.disabled = true
  resultCard.classList.add('hidden')
  statusText.textContent = `Listening to tab audio (${CAPTURE_SECONDS}s)…`
  listenLabel.textContent = 'Listening…'

  try {
    const wavBlob = await captureTabWav(CAPTURE_SECONDS)
    statusText.textContent = 'Matching fingerprint in FlixerDB…'
    listenLabel.textContent = 'Matching…'

    const form = new FormData()
    form.append('audio', wavBlob, 'clip.wav')

    const res = await fetch(`${API_BASE}/v1/flixid/match`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${activeSession.accessToken}` },
      body: form,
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
      statusText.textContent = 'No matching song found in FlixerDB yet.'
      return
    }

    const tr = data.track
    statusText.textContent = 'Match found!'
    trackTitle.textContent = tr.title
    const artist = tr.extra?.artist || tr.parent?.extra?.artist || ''
    const album = tr.extra?.album || tr.parent?.title || ''
    trackSub.textContent = [artist, album].filter(Boolean).join(' · ')
    confidenceBadge.textContent = `${Math.round((data.confidence || 0) * 100)}% match`
    offsetBadge.textContent = `@ ${data.offsetSeconds ?? 0}s`

    const imgUrl = tr.images?.[0]?.url
    if (imgUrl) {
      trackArt.src = imgUrl
      trackArt.classList.remove('hidden')
    } else {
      trackArt.classList.add('hidden')
    }

    flixerDbLink.href = `${DB_SITE}/title/${encodeURIComponent(tr.slug || tr.shortId || tr.id)}`
    const ytId = tr.externalIds?.youtube || tr.videos?.[0]?.youtubeId
    if (ytId) {
      ytLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}`
      ytLink.classList.remove('hidden')
    } else {
      ytLink.classList.add('hidden')
    }
    resultCard.classList.remove('hidden')
  } catch (err) {
    statusText.textContent = err instanceof Error ? err.message : 'Failed to identify audio'
  } finally {
    listenBtn.disabled = false
    listenLabel.textContent = 'Identify Tab Audio'
  }
})

void init()
