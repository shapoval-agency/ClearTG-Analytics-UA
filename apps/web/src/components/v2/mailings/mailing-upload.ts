import {
  finishMailingMediaV2Action, mailingMediaChunkV2Action, startMailingMediaV2Action, type MailingMediaInfo,
} from '@/app/v2/actions';
import { bytesToBase64 } from '../gifts/gift-form';

const CHUNK_RETRIES = 3;

/** Картинка чи файл до розсилки — частинами, як файл подарунка (Vercel не пропускає великі запити). */
export async function uploadMailingMedia(
  file: File,
  onProgress: (fraction: number) => void,
): Promise<{ error: string | null; media: MailingMediaInfo | null }> {
  const start = await startMailingMediaV2Action({
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    sizeBytes: file.size,
  });
  if (start.error || !start.upload) return { error: start.error ?? 'Не вдалося почати завантаження файла', media: null };
  const { uploadId, chunkSize, chunks } = start.upload;

  for (let index = 0; index < chunks; index++) {
    const bytes = new Uint8Array(await file.slice(index * chunkSize, (index + 1) * chunkSize).arrayBuffer());
    const data = bytesToBase64(bytes);
    let error: string | null = null;
    for (let attempt = 0; attempt < CHUNK_RETRIES; attempt++) {
      error = (await mailingMediaChunkV2Action(uploadId, index, data)).error;
      if (!error) break;
    }
    if (error) return { error, media: null };
    onProgress((index + 1) / chunks);
  }

  const finish = await finishMailingMediaV2Action(uploadId);
  return { error: finish.error, media: finish.media };
}
