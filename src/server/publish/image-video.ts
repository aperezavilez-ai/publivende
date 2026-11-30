import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostPublicBuffer, publicBufferUrl } from "./host-media";

const require = createRequire(import.meta.url);
let ffmpegPathCache: string | null | undefined;

/**
 * El binario se resuelve TARDE y dentro de un try: si el
 * entorno no lo trae, la conversion falla con su causa solo
 * en TikTok/YouTube y el resto del sistema ni se entera.
 * Jamas debe tumbar el arranque del servidor: el require en
 * el arranque dejo todo el sitio en 500 el 2026-11-29.
 */
function rutaFfmpeg(): string {
  if (ffmpegPathCache === undefined) {
    try {
      ffmpegPathCache = require("ffmpeg-static") as string | null;
    } catch {
      ffmpegPathCache = null;
    }
  }
  if (!ffmpegPathCache) {
    throw new Error("El convertidor de video no esta disponible en este servidor.");
  }
  return ffmpegPathCache;
}

function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      rutaFfmpeg(),
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          const tail = (stderr || "").toString().slice(-400).trim();
          reject(new Error(`El convertidor de video fallo: ${tail || err.message}`));
        } else {
          resolve();
        }
      },
    );
  });
}

/**
 * [MOTOR COMPLETO — 2026-11-29] TikTok y YouTube solo aceptan
 * archivo de video: de una imagen, el motor genera un video
 * vertical (1080x1920, la imagen completa sobre su propio fondo
 * difuminado, 6 segundos, pista de audio silenciosa) para que la
 * compartida llegue tambien a esas redes, ajustada a su formato.
 * El MP4 se hospeda en publivende-media con nombre determinista
 * (hash de la imagen): la misma imagen no se convierte dos veces.
 */
export async function videoDesdeImagen(userId: string, imageUrl: string): Promise<string> {
  if (!imageUrl || imageUrl.startsWith("data:")) {
    throw new Error("La imagen no tiene una URL publica para convertirla en video.");
  }
  const hash = createHash("sha256").update(imageUrl).digest("hex").slice(0, 24);
  const fileId = `video-${hash}`;

  const cached = await publicBufferUrl(userId, fileId, "video/mp4");
  if (cached) return cached;

  // Resolucion temprana: si el binario no existe en este
  // entorno, se falla ANTES de descargar nada, con la causa.
  rutaFfmpeg();

  const res = await fetch(imageUrl);
  if (!res.ok) throw new Error(`No se pudo descargar la imagen para el video (${res.status}).`);
  const imgBuf = Buffer.from(await res.arrayBuffer());
  if (imgBuf.length < 100) throw new Error("La imagen llego vacia; no se pudo generar el video.");

  const dir = await mkdtemp(join(tmpdir(), "pv-img2vid-"));
  try {
    const inPath = join(dir, "in.img");
    const outPath = join(dir, "out.mp4");
    await writeFile(inPath, imgBuf);
    await runFfmpeg(
      [
        "-y",
        "-loop", "1",
        "-i", inPath,
        "-f", "lavfi",
        "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
        "-filter_complex",
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:6[bg];" +
          "[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];" +
          "[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]",
        "-map", "[v]",
        "-map", "1:a",
        "-t", "6",
        "-r", "30",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "23",
        "-c:a", "aac",
        "-shortest",
        "-movflags", "+faststart",
        outPath,
      ],
      55_000,
    );
    const mp4 = await readFile(outPath);
    if (mp4.length < 10_000) throw new Error("El video generado salio vacio.");
    const url = await hostPublicBuffer(userId, fileId, mp4, "video/mp4");
    if (!url) throw new Error("No se pudo hospedar el video generado.");
    return url;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
