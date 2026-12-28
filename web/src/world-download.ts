/** Export the current simulation or the existing local slot without changing
 * either of them. The downloaded bytes are exactly those returned by the core. */
export async function exportWorld(
  active: boolean, snapshot: () => Promise<unknown>, stored: () => Promise<unknown>,
  download: (bytes: Uint8Array) => void = downloadWorld,
): Promise<boolean> {
  const data = await (active ? snapshot() : stored());
  if (data == null && !active) return false;
  if (!(data instanceof Uint8Array) || data.length < 8) throw new Error('Сохранение повреждено или пустое');
  download(data);
  return true;
}

function downloadWorld(data: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([data.slice().buffer as ArrayBuffer], {type: 'application/octet-stream'}));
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
