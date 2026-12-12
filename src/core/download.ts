import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';

export interface DownloadTask { url: string; dest: string; sha1?: string; size?: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sha1File(path: string): Promise<string> {
  const h = createHash('sha1');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** 이미 받은 파일이면 true. 크기를 알면 크기만 비교(빠름), 모르면 sha1 비교. */
async function isValid(t: DownloadTask): Promise<boolean> {
  try {
    const s = await stat(t.dest);
    if (t.size !== undefined) return s.size === t.size;
    if (t.sha1) return (await sha1File(t.dest)) === t.sha1;
    return true;
  } catch {
    return false;
  }
}

export async function downloadFile(task: DownloadTask, retries = 3): Promise<void> {
  if (await isValid(task)) return;
  await mkdir(dirname(task.dest), { recursive: true });
  // 같은 파일을 동시에 받아도(인스턴스 두 개 동시 설치) 서로 덮어쓰지 않도록 고유한 임시 이름
  const tmp = `${task.dest}.${randomUUID()}.part`;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(task.url);
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}: ${task.url}`);
      await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream), createWriteStream(tmp));
      if (task.sha1 && (await sha1File(tmp)) !== task.sha1) {
        throw new Error(`SHA1 불일치: ${task.url}`);
      }
      await rename(tmp, task.dest);
      return;
    } catch (e) {
      lastErr = e;
      await rm(tmp, { force: true });
      if (attempt < retries) await sleep(500 * attempt);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function downloadAll(
  tasks: DownloadTask[],
  onProgress?: (done: number, total: number) => void,
  concurrency = 8,
): Promise<void> {
  const unique = [...new Map(tasks.map((t) => [t.dest, t])).values()];
  let next = 0;
  let done = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= unique.length) return;
      await downloadFile(unique[i]);
      onProgress?.(++done, unique.length);
    }
  };
  onProgress?.(0, unique.length);
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, worker));
}
