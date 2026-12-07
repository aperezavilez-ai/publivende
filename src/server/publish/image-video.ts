import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { hostPublicBuffer, publicBufferUrl } from "./host-media";

const require = createRequire(import.meta.url);
let ffmpegPathCache: string | null | undefined;
let provisionPromise: Promise<string> | null = null;

/** El MISMO binario oficial que instala el paquete (md5 verificado). */
const FFMPEG_GZ_URL =
  "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-linux-x64.gz";

/**
 * El binario se resuelve TARDE y solo al convertir: jamas en
 * el arranque del servidor (un require al importar dejo todo
 * el sitio en 500 el 2026-11-29). Escalera de resolucion:
 * 1) el binario del paquete, si el entorno lo incluyo y existe;
 * 2) aprovisionamiento: Vercel NO incluye el binario en el
 *    paquete de funciones (medido el 2026-11-29: la conversion
 *    fallo con «no disponible» en TikTok y YouTube), asi que se
 *    descarga el binario oficial a /tmp, una vez por instancia.
 * Si todo falla, la conversion muere con su causa declarada
 * solo en TikTok/YouTube; el resto del sistema ni se entera.
 * [2026-12-07] Exportada: la tarjeta de diseno (card-image.ts)
 * usa el MISMO binario y la misma escalera, sin duplicarla.
 */
export async function rutaFfmpeg(): Promise<string> {
  if (ffmpegPathCache === undefined) {
    try {
      ffmpegPathCache = require("ffmpeg-static") as string | null;
    } catch {
      ffmpegPathCache = null;
    }
    if (ffmpegPathCache) {
      try {
        await access(ffmpegPathCache, constants.X_OK);
      } catch {
        ffmpegPathCache = null;
      }
    }
  }
  if (ffmpegPathCache) return ffmpegPathCache;
  if (!provisionPromise) provisionPromise = provisionarFfmpeg();
  return provisionPromise;
}

async function provisionarFfmpeg(): Promise<string> {
  const destino = join(tmpdir(), "publivende-ffmpeg");
  try {
    await access(destino, constants.X_OK);
    return destino;
  } catch {
    /* aun no esta en esta instancia: se descarga */
  }
  const res = await fetch(FFMPEG_GZ_URL);
  if (!res.ok) {
    throw new Error(`No se pudo descargar el convertidor de video (${res.status}).`);
  }
  const bin = gunzipSync(Buffer.from(await res.arrayBuffer()));
  if (bin.length < 10_000_000) {
    throw new Error("El convertidor de video llego incompleto.");
  }
  const temporal = `${destino}.tmp`;
  await writeFile(temporal, bin);
  await chmod(temporal, 0o755);
  await rename(temporal, destino);
  return destino;
}

async function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  const bin = await rutaFfmpeg();
  return new Promise((resolve, reject) => {
    execFile(
      bin,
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

  // Resolucion temprana: si el convertidor no se puede
  // obtener en este entorno, se falla ANTES de descargar
  // la imagen, con la causa declarada.
  await rutaFfmpeg();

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
        // [VIDEO CON MOVIMIENTO — 2026-11-30] El veredicto de Luis:
        // en TikTok y YouTube "solo sale la imagen" — el video era
        // la portada CONGELADA 6 segundos. Ahora el cuadro compuesto
        // se escala a 1188x2112 y se recorta a 1080x1920 con una
        // deriva continua (x e y avanzan con t): la imagen RESPIRA
        // y se mueve de verdad, sin recortar el contenido (el
        // margen es 8%). Probado por Lu con ffmpeg real: los
        // cuadros de t=0.5 y t=5 difieren (md5 distinto), MP4
        // H.264 1080x1920 de 6 s valido. Esto es lo que recibe
        // TikTok/YouTube de CUALQUIER link cuyo archivo no entrega
        // Meta (el caso universal: paginas de terceros).
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=24:6[bg];" +
          "[0:v]scale=1080:1920:force_original_aspect_ratio=decrease[fg];" +
          "[bg][fg]overlay=(W-w)/2:(H-h)/2,scale=1188:2112,crop=1080:1920:x=(in_w-1080)*t/6:y=(in_h-1920)*t/6,format=yuv420p[v]",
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
