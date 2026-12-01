import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { promisify } from "node:util";

const execute = promisify(execFile);
const failure = (status, code) => Object.assign(new Error(status === 503 ? "画像処理機能を利用できません。"
  : status === 413 ? "画像が大きすぎます。縮小してから貼り付けてください。"
    : "画像を読み込めません。静止画のPNG・JPEG・WebPをお試しください。"), { status, code });

// Both passes use the decoder's pixel guard, including ffprobe's frame inspection.
// max_alloc limits one allocation, not total RSS; threads and elapsed time are bounded separately.
export async function processChatImage(inputPath, thumbnailPath, limits) {
  const input = await open(inputPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let mimeType;
  try {
    const stat = await input.stat();
    if (!stat.isFile() || !stat.size || stat.size > limits.maxBytes) throw failure(413, "media_too_large");
    const header = Buffer.alloc(12);
    await input.read(header, 0, header.length, 0);
    mimeType = header.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ? "image/png"
      : header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff ? "image/jpeg"
        : header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : null;
    if (!mimeType) throw failure(415, "unsupported_media_type");
    // FFmpeg tolerates a missing JPEG EOI/PNG IEND; incomplete receipts must never become ready.
    const tail = Buffer.alloc(Math.min(12, stat.size));
    await input.read(tail, 0, tail.length, stat.size - tail.length);
    if ((mimeType === "image/png" && !tail.equals(Buffer.from("0000000049454e44ae426082", "hex")))
      || (mimeType === "image/jpeg" && !tail.subarray(-2).equals(Buffer.from([0xff, 0xd9])))
      || (mimeType === "image/webp" && header.readUInt32LE(4) + 8 !== stat.size)) throw failure(415, "invalid_media_image");
  } finally { await input.close(); }

  const options = ["-v", "error", "-max_alloc", "536870912", "-threads", "1", "-max_pixels", String(limits.maxPixels),
    "-err_detect", "crccheck+bitstream+buffer+explode", "-protocol_whitelist", "file", "-format_whitelist", "png_pipe,jpeg_pipe,webp_pipe",
    "-codec_whitelist", "png,mjpeg,webp"];
  const execution = { timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, windowsHide: true };
  let metadata;
  try {
    const result = await execute("ffprobe", [...options, "-read_intervals", "%+#2", "-count_frames", "-show_entries",
      "stream=codec_name,width,height,nb_read_frames:frame=width,height:frame_tags=Orientation", "-of", "json", inputPath], execution);
    if (result.stderr.trim()) throw failure(415, "invalid_media_image");
    metadata = JSON.parse(result.stdout);
  } catch (error) {
    if (error.code === "ENOENT" || /Unrecognized option|Option .*not found/.test(error.stderr || "")) throw failure(503, "media_processor_unavailable");
    throw failure(415, "invalid_media_image");
  }
  const stream = metadata.streams?.[0];
  const expectedCodec = { "image/png": "png", "image/jpeg": "mjpeg", "image/webp": "webp" }[mimeType];
  if (metadata.streams?.length !== 1 || metadata.frames?.length !== 1 || stream?.nb_read_frames !== "1"
    || stream.codec_name !== expectedCodec) throw failure(415, "unsupported_media_frames");
  const { width, height } = stream;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width > limits.maxDimension || height > limits.maxDimension || width * height > limits.maxPixels) {
    throw failure(413, "media_dimensions_exceeded");
  }
  const rotated = [5, 6, 7, 8].includes(Number(metadata.frames[0].tags?.Orientation));
  const displayWidth = rotated ? height : width; const displayHeight = rotated ? width : height;
  const ratio = Math.min(1, 512 / Math.max(displayWidth, displayHeight));
  const previewWidth = Math.max(1, Math.round(displayWidth * ratio));
  const previewHeight = Math.max(1, Math.round(displayHeight * ratio));
  try {
    const result = await execute("ffmpeg", ["-nostdin", ...options, "-xerror", "-filter_threads", "1", "-i", inputPath,
      "-map", "0:v:0", "-frames:v", "1", "-vf", `scale=${previewWidth}:${previewHeight},setsar=1`,
      "-c:v", "libwebp", "-q:v", "78", "-threads", "1", "-f", "webp", "-y", thumbnailPath], execution);
    if (result.stderr.trim()) throw failure(415, "invalid_media_image");
  } catch (error) {
    if (error.code === "ENOENT" || /Unknown encoder|Encoder .*not found|Unrecognized option|Option .*not found/.test(error.stderr || "")) {
      throw failure(503, "media_processor_unavailable");
    }
    throw failure(415, "invalid_media_image");
  }
  return { mimeType, width: displayWidth, height: displayHeight };
}
