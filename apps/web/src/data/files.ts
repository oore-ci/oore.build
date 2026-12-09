// Handing text to the person: as a file, or on the clipboard.

/** Saves `text` as a file named `name`. */
export function saveText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

/** Resolves true when `text` reached the clipboard. */
export function copyText(text: string): Promise<boolean> {
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  )
}

/** "812 B", "1.4 MB": a file size in the largest unit that fits. */
export function fileSize(bytes: number): string {
  const KB = 1024
  if (bytes < KB) return `${bytes} B`
  if (bytes < KB ** 2) return `${(bytes / KB).toFixed(1)} KB`
  if (bytes < KB ** 3) return `${(bytes / KB ** 2).toFixed(1)} MB`
  return `${(bytes / KB ** 3).toFixed(2)} GB`
}

/** A picked file as the daemon takes uploads: its bytes in base64. */
export async function base64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  const CHUNK = 0x8000
  for (let at = 0; at < bytes.length; at += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + CHUNK))
  }
  return btoa(binary)
}
