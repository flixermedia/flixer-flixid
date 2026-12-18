const SESSION_KEY = 'flixer_db_oauth_session'

function syncSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) {
      chrome.storage.local.remove('flixidSession')
      return
    }
    const parsed = JSON.parse(raw)
    if (parsed?.accessToken && parsed?.user?.uid && Date.now() / 1000 < (parsed.expiresAt || 0) - 30) {
      chrome.storage.local.set({ flixidSession: parsed })
    } else {
      chrome.storage.local.remove('flixidSession')
    }
  } catch {
    // Ignore storage parse errors
  }
}

syncSession()
window.addEventListener('storage', (e) => {
  if (!e.key || e.key === SESSION_KEY) syncSession()
})
setInterval(syncSession, 2000)
