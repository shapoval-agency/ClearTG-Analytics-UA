import { finishGiftFileV2Action, giftFileChunkV2Action, startGiftFileV2Action } from '@/app/v2/actions';
import { bytesToBase64 } from './gift-form';

const CHUNK_RETRIES = 3;

/**
 * Завантажує файл подарунка частинами: Vercel не пропускає великі запити.
 * Частина, що не дійшла, повторюється — API приймає повтор без помилки.
 * Повертає текст помилки або null.
 */
export async function uploadGiftFile(
  giftId: string,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<string | null> {
  const start = await startGiftFileV2Action(giftId, {
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  });
  if (start.error || !start.upload) return start.error ?? 'Не вдалося почати завантаження файла';
  const { uploadId, chunkSize, chunks } = start.upload;

  for (let index = 0; index < chunks; index++) {
    const bytes = new Uint8Array(await file.slice(index * chunkSize, (index + 1) * chunkSize).arrayBuffer());
    const data = bytesToBase64(bytes);
    let error: string | null = null;
    for (let attempt = 0; attempt < CHUNK_RETRIES; attempt++) {
      error = (await giftFileChunkV2Action(giftId, uploadId, index, data)).error;
      if (!error) break;
    }
    if (error) return error;
    onProgress((index + 1) / chunks);
  }

  const finish = await finishGiftFileV2Action(giftId, uploadId);
  return finish.error;
}
