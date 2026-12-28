/** Read a local backup without uploading it or touching the saved browser slot.
 * The core remains responsible for versions, validation and legacy migration. */
const MAX_BYTES = 128 * 1024 * 1024;
export async function readWorldFile(file: Pick<Blob, 'size' | 'arrayBuffer'>): Promise<Uint8Array> {
  if (file.size < 8) throw new Error('Файл сохранения пуст или повреждён');
  if (file.size > MAX_BYTES) throw new Error('Файл сохранения превышает 128 МБ');
  const data = new Uint8Array(await file.arrayBuffer());
  // MDRE is the stable magic; version checks are performed by the core.
  if (data.length !== file.size || data[0] !== 0x4d || data[1] !== 0x44 || data[2] !== 0x52 || data[3] !== 0x45)
    throw new Error('Это не файл сохранения Moderton Region');
  return data;
}
