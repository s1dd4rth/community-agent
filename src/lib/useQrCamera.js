import { useEffect, useRef, useState } from 'react'

// The rear camera, read for QR codes, as a hook.
//
// The same loop the badge scanner runs (src/pages/Scan.jsx): BarcodeDetector
// where the browser has one, jsQR decoding frames where it does not — Safari —
// and a transient decode failure is just the next frame. Lifted out so the
// door screen does not carry a second copy of it. The scanner itself still has
// its own, untouched: it is the screen that took 1,877 scans, and it moves when
// there is a reason to, not as a side effect of this.
//
// `onCode` is called with the raw text of every QR seen; debouncing a code held
// in front of the lens is the caller's job, because only the caller knows what
// counts as "the same one".
export function useQrCamera(on, onCode) {
  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const [error, setError] = useState(null)
  const cb = useRef(onCode)
  cb.current = onCode

  useEffect(() => {
    if (!on) return undefined
    setError(null)
    let raf
    let stream = null
    let detector = null
    let jsQR = null
    let cancelled = false

    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return }
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        if ('BarcodeDetector' in window) {
          detector = new window.BarcodeDetector({ formats: ['qr_code'] })
        } else {
          jsQR = (await import('jsqr')).default
        }
        tick()
      } catch {
        setError('Could not open the camera. Search by name instead.')
      }
    })()

    async function tick() {
      if (cancelled) return
      const v = videoRef.current
      if (v && v.readyState === 4) {
        let raw = null
        try {
          if (detector) {
            raw = (await detector.detect(v))[0]?.rawValue || null
          } else if (jsQR) {
            const c = canvasRef.current
            const ctx = c.getContext('2d', { willReadFrequently: true })
            c.width = v.videoWidth / 2
            c.height = v.videoHeight / 2
            ctx.drawImage(v, 0, 0, c.width, c.height)
            raw = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data || null
          }
        } catch {
          /* transient decode failure — try the next frame */
        }
        if (raw) cb.current(raw)
      }
      raf = requestAnimationFrame(tick)
    }

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [on])

  return { videoRef, canvasRef, error }
}
