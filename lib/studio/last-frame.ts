"use client"

/**
 * The last frame of a video as a PNG file, extracted in the browser so no
 * server needs FFmpeg. The video must be same-origin or served with CORS
 * (R2 needs GET allowed for the app's origin), or the canvas is tainted.
 */
export async function extractLastFrame(
  videoUrl: string,
  name = "last-frame.png"
): Promise<File> {
  const video = document.createElement("video")
  video.crossOrigin = "anonymous"
  video.muted = true
  video.preload = "auto"
  video.playsInline = true
  video.src = videoUrl

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve()
    video.onerror = () => reject(new Error("Couldn't load the video."))
  })
  // Seeking exactly to the end can land on no frame; step back a little.
  const target = Math.max(0, (video.duration || 0) - 0.05)
  await new Promise<void>((resolve, reject) => {
    video.onseeked = () => resolve()
    video.onerror = () => reject(new Error("Couldn't read the last frame."))
    video.currentTime = target
  })

  const canvas = document.createElement("canvas")
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const context = canvas.getContext("2d")
  if (!context || !canvas.width)
    throw new Error("Couldn't read the last frame.")
  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png")
  )
  video.removeAttribute("src")
  video.load()
  if (!blob) throw new Error("Couldn't save the last frame.")
  return new File([blob], name, { type: "image/png" })
}
