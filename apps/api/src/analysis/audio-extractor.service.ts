import { Injectable, Logger } from '@nestjs/common';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/** One piece of extracted audio and where it sits on the lesson's timeline. */
export interface AudioChunk {
  path: string;
  /** Seconds from the start of the whole lesson (all recording parts). */
  offset: number;
  durationSec: number;
  bytes: number;
}

/** ≤ ~20 minutes per chunk: at 24 kbps that is ~3.6 MB, far below the 24 MB limit. */
const SEGMENT_SEC = Number(process.env.ANALYSIS_SEGMENT_SEC ?? 20 * 60);
/** Hard cap per chunk (Whisper takes 25 MB). */
export const CHUNK_MAX_BYTES = 24 * 1024 * 1024;
/** One recording part may take this long to extract at most. */
const FFMPEG_TIMEOUT_MS = 30 * 60_000;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';

const ok = (cmd: string, args: string[]) => {
  try {
    return spawnSync(cmd, args, { stdio: 'ignore', timeout: 5_000 }).status === 0;
  } catch {
    return false;
  }
};

/**
 * Extracts speech-quality audio (mono, 16 kHz, Opus 24 kbps in Ogg) from the
 * server's call recordings with ffmpeg and splits it into ≤ 20-minute chunks
 * for transcription.
 *
 * The VPS also serves live lessons, so extraction is kept polite: one ffmpeg
 * at a time (a queue), lowest CPU priority (`nice -n 19`), idle IO class
 * (`ionice -c 3`) when available, a single thread.
 */
@Injectable()
export class AudioExtractorService {
  private readonly logger = new Logger(AudioExtractorService.name);
  private queue: Promise<unknown> = Promise.resolve();
  private readonly prefix: string[];
  private available: boolean | null = null;

  constructor() {
    const prefix: string[] = [];
    if (ok('nice', ['-n', '19', 'true'])) prefix.push('nice', '-n', '19');
    if (ok('ionice', ['-c', '3', 'true'])) prefix.push('ionice', '-c', '3');
    this.prefix = prefix;
  }

  /** ffmpeg is installed (checked once). */
  isAvailable(): boolean {
    if (this.available == null) this.available = ok(FFMPEG, ['-hide_banner', '-version']);
    return this.available;
  }

  /**
   * Extract every recording part (in order) into `outDir`, one ffmpeg run at
   * a time across the whole process. Chunk offsets continue across parts.
   */
  extract(
    parts: { path: string }[],
    outDir: string,
    signal?: AbortSignal,
  ): Promise<{ chunks: AudioChunk[]; durationSec: number }> {
    const run = this.queue.catch(() => undefined).then(() => this.extractNow(parts, outDir, signal));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async extractNow(
    parts: { path: string }[],
    outDir: string,
    signal?: AbortSignal,
  ): Promise<{ chunks: AudioChunk[]; durationSec: number }> {
    if (!this.isAvailable()) throw Object.assign(new Error('ffmpeg_missing'), { code: 'ffmpeg_missing' });
    await fs.rm(outDir, { recursive: true, force: true }).catch(() => undefined);
    await fs.mkdir(outDir, { recursive: true });
    const chunks: AudioChunk[] = [];
    let offset = 0;
    for (let i = 0; i < parts.length; i++) {
      if (signal?.aborted) throw new Error('aborted');
      const list = join(outDir, `p${i}.csv`);
      const args = [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-threads',
        '1',
        '-i',
        parts[i]!.path,
        '-vn',
        '-sn',
        '-dn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'libopus',
        '-b:a',
        '24k',
        '-application',
        'voip',
        '-f',
        'segment',
        '-segment_time',
        String(SEGMENT_SEC),
        '-segment_list',
        list,
        '-segment_list_type',
        'csv',
        '-reset_timestamps',
        '1',
        join(outDir, `p${i}-%03d.ogg`),
      ];
      const started = Date.now();
      await this.runFfmpeg(args, signal);
      const csv = await fs.readFile(list, 'utf8').catch(() => '');
      let partEnd = 0;
      for (const line of csv.split('\n')) {
        const [file, s, e] = line.trim().split(',');
        if (!file || s === undefined || e === undefined) continue;
        const start = Number(s);
        const end = Number(e);
        const path = join(outDir, file);
        const st = await fs.stat(path).catch(() => null);
        if (!st || st.size === 0) continue;
        if (st.size > CHUNK_MAX_BYTES) {
          this.logger.warn(`chunk ${file} is ${st.size} bytes — over the limit, skipped`);
          continue;
        }
        chunks.push({
          path,
          offset: offset + (Number.isFinite(start) ? start : 0),
          durationSec: Math.max(0, (Number.isFinite(end) ? end : 0) - (Number.isFinite(start) ? start : 0)),
          bytes: st.size,
        });
        if (Number.isFinite(end)) partEnd = Math.max(partEnd, end);
      }
      this.logger.log(
        `extracted part ${i + 1}/${parts.length}: ${partEnd.toFixed(0)} s of audio in ${Math.round((Date.now() - started) / 1000)} s`,
      );
      offset += partEnd;
    }
    return { chunks, durationSec: Math.round(offset) };
  }

  private runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
    const [cmd, ...pre] = this.prefix.length ? this.prefix : [FFMPEG];
    const argv = this.prefix.length ? [...pre, FFMPEG, ...args] : args;
    return new Promise<void>((resolve, reject) => {
      const child = spawn(cmd!, argv, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d: Buffer) => {
        if (stderr.length < 4_000) stderr += d.toString();
      });
      const kill = () => child.kill('SIGKILL');
      const timer = setTimeout(kill, FFMPEG_TIMEOUT_MS);
      signal?.addEventListener('abort', kill, { once: true });
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', kill);
        if (code === 0) resolve();
        else reject(Object.assign(new Error(`ffmpeg exited ${code}: ${stderr.trim().slice(0, 300)}`), { code: 'ffmpeg_failed' }));
      });
    });
  }
}
