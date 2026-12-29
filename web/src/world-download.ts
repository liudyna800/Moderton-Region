/** Cheap format guard before exporting or replacing a local backup.
 * The core still validates versions and the full save on load. */
export function isWorldBackup(data: unknown): data is Uint8Array {
  return data instanceof Uint8Array && data.length >= 8 &&
    data[0] === 0x4d && data[1] === 0x44 && data[2] === 0x52 && data[3] === 0x45;
}

/** Export the current simulation or the existing local slot without changing
 * either of them. The downloaded bytes are exactly those returned by the core. */
export async function exportWorld(
  active: boolean, snapshot: () => Promise<unknown>, stored: () => Promise<unknown>,
  download: (bytes: Uint8Array) => void = downloadWorld,
): Promise<boolean> {
  const data = await (active ? snapshot() : stored());
  if (data == null && !active) return false;
  // Match the portable import format; do not label unrelated bytes a world backup.
  if (!isWorldBackup(data))
    throw new Error('Сохранение повреждено или пустое');
  download(data);
  return true;
}

function downloadWorld(data: Uint8Array): void {
  // Blob snapshots the supplied view itself, including only its byte range.
  // Avoid allocating a second full-sized backup on ordinary mobile exports.
  const part = data.buffer instanceof ArrayBuffer ? data as Uint8Array<ArrayBuffer> : data.slice();
  const url = URL.createObjectURL(new Blob([part], {type: 'application/octet-stream'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'moderton-' + new Date().toISOString().slice(0,19).replace(/[:T]/g,'-') + '.moderton';
  document.body.append(a);
  try { a.click(); }
  finally {
    a.remove();
    // Mobile browsers can consume the blob after the click has returned.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
