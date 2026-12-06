/**
 * Web Audio API engine for real waveform peak extraction, onset-based beat detection,
 * and microphone voiceover recording.
 */

import { analyzePcmOffMainThread } from './mediaWorkerClient';

export interface AudioAnalysisResult {
  waveform: number[];
  beatMarkers: number[];
  duration: number;
  ranInWorker?: boolean;
}

export async function analyzeAudioBlob(blob: Blob, peakCount = 160): Promise<AudioAnalysisResult> {
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    return { waveform: [], beatMarkers: [], duration: 0 };
  }

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = audioBuffer.getChannelData(0);
    const sampleRate = audioBuffer.sampleRate;
    const duration = audioBuffer.duration;

    const { waveform, beatMarkers, ranInWorker } = await analyzePcmOffMainThread(
      channelData,
      sampleRate,
      peakCount
    );

    return {
      waveform,
      beatMarkers,
      duration,
      ranInWorker,
    };
  } catch {
    return { waveform: [], beatMarkers: [], duration: 0 };
  } finally {
    void ctx.close();
  }
}

export class VoiceoverRecorder {
  private mediaRecorder: MediaRecorder | null = null;
  private stream: MediaStream | null = null;
  private chunks: Blob[] = [];

  async start(): Promise<void> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';

    this.chunks = [];
    this.mediaRecorder = mimeType
      ? new MediaRecorder(this.stream, { mimeType })
      : new MediaRecorder(this.stream);

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.chunks.push(e.data);
      }
    };
    this.mediaRecorder.start(150);
  }

  stop(): Promise<Blob> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder) {
        reject(new Error('No active voiceover recording.'));
        return;
      }
      const recorder = this.mediaRecorder;
      recorder.onstop = () => {
        const blob = new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' });
        this.cleanup();
        resolve(blob);
      };
      recorder.onerror = () => {
        this.cleanup();
        reject(new Error('Voiceover recording failed.'));
      };
      recorder.stop();
    });
  }

  private cleanup(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.mediaRecorder = null;
    this.chunks = [];
  }
}
