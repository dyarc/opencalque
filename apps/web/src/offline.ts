/**
 * Makes the editor work with no network once it has been opened once: the service worker of the
 * build keeps every file of it (scripts/service-worker.mjs writes the list), and the browser is
 * asked to keep them when the phone or tablet needs the room.
 *
 * Nothing happens where a service worker cannot run: the desktop app loads the same build from
 * `file://`, and the development server has no worker of its own.
 */
export function startOffline(): void {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  if (location.protocol !== 'https:' && location.protocol !== 'http:') return
  // A browser driven by a test starts a profile of its own and throws it away: keeping the build for
  // offline use there would copy twenty megabytes for every test and show nothing new.
  if (navigator.webdriver) return
  // Asked at once, and not kept waiting for the worker: a page that has just been installed, and
  // used again and again, is the one the browser grants it to.
  void navigator.storage?.persist?.().catch(() => {})
  const register = () => {
    // `sw.js` lies beside the page, wherever it is served from (a domain's root, or a folder).
    const worker = new URL('sw.js', document.baseURI)
    void navigator.serviceWorker.register(worker.href, { scope: './', updateViaCache: 'none' }).catch(() => {
      // No worker: the app still runs, only not with no network.
    })
  }
  // After the first paint, so that the editor is usable while the files are copied.
  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}
