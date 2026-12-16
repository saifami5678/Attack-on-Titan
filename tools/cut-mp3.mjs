/**
 * Cuts a stretch out of an MP3 file without decoding it again, so nothing is lost:
 * it copies whole MP3 frames (about 1/40 s each) from the start time to the end time.
 * Used to shorten the long recordings listed in the SOURCES.md files in public/assets/audio.
 *
 *   node tools/cut-mp3.mjs <source.mp3> <target.mp3> <start seconds> <end seconds>
 */
import { readFileSync, writeFileSync } from 'node:fs';

const BITRATES = {
  // MPEG-1 Layer III, then MPEG-2 and 2.5 Layer III, in kilobits per second.
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

/** Reads the four-byte header of the frame at `at`, or returns null if there is none. */
function readFrame(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (bytes[at + 1] >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (bytes[at + 1] >> 1) & 3; // 1 = Layer III
  const bitrateIndex = bytes[at + 2] >> 4;
  const rateIndex = (bytes[at + 2] >> 2) & 3;
  const padding = (bytes[at + 2] >> 1) & 1;
  if (version === 1 || layer !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const bitrate = BITRATES[version === 3 ? 1 : 2][bitrateIndex] * 1000;
  const sampleRate = SAMPLE_RATES[version][rateIndex];
  const samples = version === 3 ? 1152 : 576;
  const length = Math.floor(((samples / 8) * bitrate) / sampleRate) + padding;
  return { length, seconds: samples / sampleRate };
}

/** Where the audio starts: after an ID3 tag, if the file has one. */
function audioStart(bytes) {
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f);
    return 10 + size + (bytes[5] & 0x10 ? 10 : 0);
  }
  return 0;
}

/** A frame that only describes the file (Xing, Info or VBRI) and holds no sound. */
function isDescription(bytes, at, length) {
  const text = Buffer.from(bytes.subarray(at, at + Math.min(length, 64))).toString('latin1');
  return text.includes('Xing') || text.includes('Info') || text.includes('VBRI');
}

function cutMp3(bytes, start, end) {
  const pieces = [];
  let at = audioStart(bytes);
  let time = 0;
  let first = true;
  while (at < bytes.length) {
    const frame = readFrame(bytes, at);
    if (!frame) {
      at += 1; // Skip stray bytes until the next frame begins.
      continue;
    }
    const skip = first && isDescription(bytes, at, frame.length);
    first = false;
    if (!skip) {
      if (time >= start && time < end) pieces.push(bytes.subarray(at, at + frame.length));
      time += frame.seconds;
    }
    at += frame.length;
    if (time >= end) break;
  }
  if (pieces.length === 0) throw new Error(`Nothing between ${start} s and ${end} s: the file is ${time.toFixed(1)} s long`);
  return { bytes: Buffer.concat(pieces), seconds: Math.min(end, time) - start };
}

const [, , source, target, startText, endText] = process.argv;
const start = Number(startText);
const end = Number(endText);
if (!source || !target || !(end > start) || !(start >= 0)) {
  throw new Error('Usage: node tools/cut-mp3.mjs <source.mp3> <target.mp3> <start seconds> <end seconds>');
}
const result = cutMp3(readFileSync(source), start, end);
writeFileSync(target, result.bytes);
console.log(`${target}: ${result.seconds.toFixed(2)} s, ${result.bytes.length.toLocaleString('en')} bytes`);
