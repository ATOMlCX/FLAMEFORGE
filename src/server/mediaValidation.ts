import fs from 'node:fs';

export type MediaContainerFormat =
  | 'mp4_mov'
  | 'webm_mkv'
  | 'mp3'
  | 'wav'
  | 'aac'
  | 'ogg'
  | 'png'
  | 'jpeg'
  | 'webp';

export type MediaCategory = 'video' | 'audio' | 'image';

export interface SignatureCheckResult {
  ok: true;
  detectedFormat: MediaContainerFormat;
  category: MediaCategory;
  canonicalMime: string;
}

export interface SignatureCheckFailure {
  ok: false;
  error: string;
}

const EXTENSION_ALLOWED_FORMATS: Record<string, { formats: MediaContainerFormat[]; category: MediaCategory }> = {
  '.mp4': { formats: ['mp4_mov'], category: 'video' },
  '.mov': { formats: ['mp4_mov'], category: 'video' },
  '.webm': { formats: ['webm_mkv'], category: 'video' },
  '.mkv': { formats: ['webm_mkv'], category: 'video' },
  '.m4a': { formats: ['mp4_mov', 'aac'], category: 'audio' },
  '.mp3': { formats: ['mp3'], category: 'audio' },
  '.wav': { formats: ['wav'], category: 'audio' },
  '.aac': { formats: ['aac', 'mp4_mov'], category: 'audio' },
  '.ogg': { formats: ['ogg'], category: 'audio' },
  '.png': { formats: ['png'], category: 'image' },
  '.jpg': { formats: ['jpeg'], category: 'image' },
  '.jpeg': { formats: ['jpeg'], category: 'image' },
  '.webp': { formats: ['webp'], category: 'image' },
};

const FORMAT_CANONICAL_MIME: Record<MediaContainerFormat, string> = {
  mp4_mov: 'video/mp4',
  webm_mkv: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

function isDisguisedDangerousHeader(buf: Buffer): string | null {
  if (buf.length >= 4) {
    // ELF binary
    if (buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return 'Executable ELF binary rejected.';
    }
    // Windows PE / MZ
    if (buf[0] === 0x4d && buf[1] === 0x5a) {
      return 'Executable MZ/PE binary rejected.';
    }
    // ZIP / JAR / APK / DOCX archive
    if (buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05)) {
      return 'Archive payload (ZIP) is not a supported media file.';
    }
    // PDF document
    if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
      return 'PDF documents are not supported media files.';
    }
  }

  const headAscii = buf.subarray(0, Math.min(buf.length, 64)).toString('utf8').trimStart().toLowerCase();
  if (
    headAscii.startsWith('<!doctype') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<svg') ||
    headAscii.startsWith('<?xml') ||
    headAscii.startsWith('<script') ||
    headAscii.startsWith('#!/')
  ) {
    return 'Markup or script file disguised with a media extension was rejected.';
  }

  return null;
}

/**
 * Inspects file header magic bytes to identify genuine audio/video/image containers.
 */
export function inspectMediaMagicBytes(buf: Buffer): MediaContainerFormat | null {
  if (buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }

  // RIFF containers (WAV / WEBP)
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF') {
    const fourcc = buf.subarray(8, 12).toString('ascii');
    if (fourcc === 'WAVE') return 'wav';
    if (fourcc === 'WEBP') return 'webp';
  }

  // EBML (WebM / MKV): 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return 'webm_mkv';
  }

  // ISO BMFF (MP4 / MOV / M4A): box type 'ftyp' / 'moov' / 'wide' / 'mdat' at byte offset 4
  if (buf.length >= 12) {
    const boxType = buf.subarray(4, 8).toString('ascii');
    if (boxType === 'ftyp' || boxType === 'moov' || boxType === 'wide' || boxType === 'free') {
      return 'mp4_mov';
    }
  }

  // OGG: 'OggS'
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return 'ogg';
  }

  // MP3 with ID3 tag
  if (buf.subarray(0, 3).toString('ascii') === 'ID3') {
    return 'mp3';
  }

  // ADTS AAC syncword: 12 bits of 1s (0xFFFx) with layer bits == 00
  if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) {
    return 'aac';
  }

  // Raw MPEG Audio Frame syncword (MP3): 11 bits of 1s (0xFFE0) with non-zero layer
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0) {
    return 'mp3';
  }

  return null;
}

/**
 * Validates file header bytes against the claimed extension so spoofed/disguised files
 * are rejected before probing or storage registration.
 */
export function validateMediaHeaderBuffer(
  headerBuf: Buffer,
  claimedExt: string
): SignatureCheckResult | SignatureCheckFailure {
  const normalizedExt = claimedExt.toLowerCase();
  const extSpec = EXTENSION_ALLOWED_FORMATS[normalizedExt];
  if (!extSpec) {
    return {
      ok: false,
      error: `Unsupported file extension "${normalizedExt || '(none)'}".`,
    };
  }

  if (headerBuf.length < 4) {
    return { ok: false, error: 'Uploaded file is empty or truncated.' };
  }

  const dangerousReason = isDisguisedDangerousHeader(headerBuf);
  if (dangerousReason) {
    return { ok: false, error: dangerousReason };
  }

  const detected = inspectMediaMagicBytes(headerBuf);
  if (!detected) {
    return {
      ok: false,
      error: `Unrecognized media file signature for "${normalizedExt}". File may be corrupted or unsupported.`,
    };
  }

  if (!extSpec.formats.includes(detected)) {
    return {
      ok: false,
      error: `File signature (${detected}) does not match extension "${normalizedExt}".`,
    };
  }

  const canonicalMime =
    normalizedExt === '.m4a'
      ? 'audio/mp4'
      : normalizedExt === '.mov'
        ? 'video/quicktime'
        : normalizedExt === '.mkv'
          ? 'video/x-matroska'
          : FORMAT_CANONICAL_MIME[detected];

  return {
    ok: true,
    detectedFormat: detected,
    category: extSpec.category,
    canonicalMime,
  };
}

export function validateUploadedFileSignature(
  filePath: string,
  claimedExt: string
): SignatureCheckResult | SignatureCheckFailure {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, header, 0, 64, 0);
    return validateMediaHeaderBuffer(header.subarray(0, bytesRead), claimedExt);
  } finally {
    fs.closeSync(fd);
  }
}

export function validateProbedMediaMetadata(
  meta: {
    duration: number;
    width: number;
    height: number;
    hasVideo: boolean;
    hasAudio: boolean;
  },
  expectedCategory: MediaCategory
): { ok: true } | { ok: false; error: string } {
  if (!meta.hasVideo && !meta.hasAudio) {
    return { ok: false, error: 'No valid audio or video streams found inside uploaded media.' };
  }
  if (expectedCategory === 'image' && !meta.hasVideo) {
    return { ok: false, error: 'Uploaded image could not be decoded as a valid picture frame.' };
  }
  if (expectedCategory === 'audio' && !meta.hasAudio) {
    return { ok: false, error: 'Uploaded audio file does not contain a valid audio stream.' };
  }
  if (meta.width > 8192 || meta.height > 8192) {
    return { ok: false, error: 'Media resolution exceeds 8192×8192 safety ceiling.' };
  }
  if (meta.duration > 3600) {
    return { ok: false, error: 'Media duration exceeds maximum 60-minute workspace ceiling.' };
  }
  return { ok: true };
}
