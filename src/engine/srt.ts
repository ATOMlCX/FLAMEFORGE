import type { CaptionSegment } from '../types/project';

export function formatSRTTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const millis = Math.round((safe % 1) * 1000);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis === 1000 ? 999 : millis)}`;
}

export function parseSRTTimestamp(ts: string): number {
  const cleaned = ts.trim().replace('.', ',');
  const match = /^(\d{1,2}):(\d{2}):(\d{2}),(\d{1,3})$/.exec(cleaned);
  if (!match) return 0;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  const secs = Number(match[3]);
  const millis = Number(match[4].padEnd(3, '0'));
  return hours * 3600 + mins * 60 + secs + millis / 1000;
}

export function generateSRT(segments: CaptionSegment[]): string {
  const sorted = [...segments].sort((a, b) => a.startTime - b.startTime);
  return sorted
    .map((seg, idx) => {
      const start = formatSRTTimestamp(seg.startTime);
      const end = formatSRTTimestamp(Math.max(seg.endTime, seg.startTime + 0.1));
      return `${idx + 1}\n${start} --> ${end}\n${seg.text.trim()}`;
    })
    .join('\n\n')
    .concat(sorted.length > 0 ? '\n' : '');
}

export function parseSRT(srtContent: string): CaptionSegment[] {
  const normalized = srtContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n{2,}/);
  const segments: CaptionSegment[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;

    const timingLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingLineIdx === -1) continue;

    const [startRaw, endRaw] = lines[timingLineIdx].split('-->').map((s) => s.trim());
    const startTime = parseSRTTimestamp(startRaw);
    const endTime = Math.max(startTime + 0.1, parseSRTTimestamp(endRaw));
    const text = lines.slice(timingLineIdx + 1).join('\n').trim();
    if (!text) continue;

    const rawWords = text.split(/\s+/).filter(Boolean);
    const wordDur = rawWords.length > 0 ? (endTime - startTime) / rawWords.length : 0;
    const words = rawWords.map((word, wIdx) => ({
      word,
      start: Number((startTime + wIdx * wordDur).toFixed(3)),
      end: Number((startTime + (wIdx + 1) * wordDur).toFixed(3)),
    }));

    segments.push({
      id: `cap_srt_${i}_${Date.now().toString(36)}`,
      startTime,
      endTime,
      text,
      words,
    });
  }

  return segments;
}
