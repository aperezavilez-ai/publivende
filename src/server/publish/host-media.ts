import { randomBytes } from "node:crypto";
import { resolveAppBaseUrl } from "@/lib/app-url";
import { getDb, schema } from "@/server/db";
import { fetchEgreso } from "@/server/security/egress";
import { urlMediaFirmada } from "@/server/security/media-sign";

const BOT_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
];

const STORAGE_BUCKET = "publivende-media";

function getMimeExtension(mime: string): string {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("quicktime") || mime.includes("mov")) return "mov";
  if (mime.includes("webm")) return "webm";
  return "jpg";
}

function needsProxy(url: string): boolean {
  return /fbcdn\.net|facebook\.com|instagram\.com|cdninstagram\.com/i.test(url);
}

// [CENTINELA FASE 1 — 2026-12-10] La llave service_role vive
// SOLO en la variable de entorno: sin respaldo escrito en el
// codigo y sin caer a la llave anon. Si falta, el hospedaje
// falla cerrado (devuelve null y el llamador lo declara).
function getServiceRoleKey(): string | null {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || null;
}

async function fetchRemote(url: string): Promise<{ buffer: Buffer; mime: string } | null> {
  const isFacebook = /fbcdn\.net|facebook\.com|instagram\.com/i.test(url);
  for (const agent of BOT_AGENTS) {
    // [CENTINELA FASE 2 — SSRF, 2026-12-10] La descarga remota
    // pasa por la politica unica de egreso: nada de IPs internas
    // ni de metadata, DNS y redirecciones validados, topes de
    // tamano (60 MB, sobre el limite de producto de 50) y tiempo.
    const r = await fetchEgreso(url, {
      headers: {
        "User-Agent": agent,
        Accept: "image/*,video/*,*/*",
        ...(isFacebook ? { Referer: "https://www.facebook.com/" } : {}),
      },
      maxBytes: 60 * 1024 * 1024,
    });
    if (!r.ok) continue;
    const mime = r.contentType || "image/jpeg";
    if (!mime.startsWith("image/") && !mime.startsWith("video/")) continue;
    if (r.buffer.length < 10) continue;
    return { buffer: r.buffer, mime };
  }
  return null;
}

// [CENTINELA FASE 3 — vuln-0006, 2026-12-10] Lista blanca de
// tipos al ENTRAR: un data URL text/html (o un SVG con guion)
// hospedado se servia despues desde el origen de la app como
// pagina viva. Solo imagen y video reales de los flujos de la
// Cabina; todo lo demas se rechaza aqui, en la unica entrada.
const MIME_PERMITIDOS = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);

export function esMimePermitido(mime: string): boolean {
  return MIME_PERMITIDOS.has(mime.toLowerCase());
}

function parseDataUrl(dataUrl: string): { buffer: Buffer; mime: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  if (!esMimePermitido(mime)) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length < 10) return null;
  return { buffer, mime };
}

async function uploadToSupabaseStorage(
  userId: string,
  buffer: Buffer,
  mime: string,
  fileId: string,
): Promise<string | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const serviceKey = getServiceRoleKey();

  if (!supabaseUrl || !serviceKey) return null;

  try {
    const ext = getMimeExtension(mime);
    const filePath = `${userId}/${fileId}.${ext}`;
    const uploadUrl = `${supabaseUrl}/storage/v1/object/${STORAGE_BUCKET}/${filePath}`;

    const res = await fetch(uploadUrl, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": mime,
        "x-upsert": "true",
      },
      body: new Uint8Array(buffer),
    });

    if (res.ok) {
      return `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`;
    }
  } catch (err) {
    console.error("Error subiendo a Supabase Storage:", err);
  }
  return null;
}

async function storeBuffer(userId: string, buffer: Buffer, mime: string, appUrl: string): Promise<string> {
  const id = randomBytes(16).toString("hex");

  // Intentar almacenamiento público en Supabase Storage
  const publicStorageUrl = await uploadToSupabaseStorage(userId, buffer, mime, id);
  if (publicStorageUrl) {
    return publicStorageUrl;
  }

  // Fallback directo a data URL para que el cliente siempre pueda visualizar la imagen sin 404
  if (buffer.length < 5 * 1024 * 1024) {
    return `data:${mime};base64,${buffer.toString("base64")}`;
  }

  // Fallback: guardar en BD local. La URL nace FIRMADA y con
  // caducidad (ver server/security/media-sign): sin firma
  // valida la ruta no sirve el archivo.
  const db = getDb();
  await db.insert(schema.hostedMedia).values({
    id,
    userId,
    mimeType: mime,
    dataBase64: buffer.toString("base64"),
  });
  return urlMediaFirmada(appUrl, id);
}

/** Convierte media local/CDN en URL pública en publivende-media para Graph API / TikTok / YouTube. */
export async function ensurePublicMediaUrl(userId: string, mediaUrl: string): Promise<string> {
  const trimmed = mediaUrl?.trim() ?? "";
  if (!trimmed) return "";

  const appUrl = resolveAppBaseUrl();

  if (trimmed.startsWith("data:")) {
    const parsed = parseDataUrl(trimmed);
    if (!parsed) return "";
    return storeBuffer(userId, parsed.buffer, parsed.mime, appUrl);
  }

  if (trimmed.startsWith("http")) {
    if (!needsProxy(trimmed)) return trimmed;
    const remote = await fetchRemote(trimmed);
    if (!remote) return trimmed;
    return storeBuffer(userId, remote.buffer, remote.mime, appUrl);
  }

  return "";
}

export async function stageDataUrlMedia(userId: string, dataUrl: string): Promise<string | null> {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  return storeBuffer(userId, parsed.buffer, parsed.mime, resolveAppBaseUrl());
}

/**
 * [SUBIDA DIRECTA DE VIDEO — 2026-12-05] Un video real no cabe
 * por el chat (data URL con tope de ~4.5 MB entre el validador y
 * Vercel): el navegador lo sube DIRECTO a Storage con una URL
 * firmada de un solo uso y al chat solo llega la URL publica.
 * Devuelve la URL a la que el navegador hace PUT del archivo y
 * la URL publica resultante, o null si Storage no responde.
 */
export async function crearSubidaFirmada(
  userId: string,
  mime: string,
): Promise<{ signedUrl: string; publicUrl: string } | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const serviceKey = getServiceRoleKey();
  if (!supabaseUrl || !serviceKey) return null;

  try {
    const ext = getMimeExtension(mime);
    const filePath = `${userId}/${randomBytes(16).toString("hex")}.${ext}`;
    const res = await fetch(
      `${supabaseUrl}/storage/v1/object/upload/sign/${STORAGE_BUCKET}/${filePath}`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { url?: string };
    if (!json.url) return null;
    return {
      signedUrl: `${supabaseUrl}/storage/v1${json.url}`,
      publicUrl: `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${filePath}`,
    };
  } catch {
    return null;
  }
}

/**
 * [MOTOR COMPLETO — 2026-11-29] Hospeda un buffer con nombre
 * determinista (el llamador elige el fileId, p. ej. un hash): la
 * misma pieza no se sube dos veces. Devuelve la URL publica.
 */
export async function hostPublicBuffer(
  userId: string,
  fileId: string,
  buffer: Buffer,
  mime: string,
): Promise<string | null> {
  return uploadToSupabaseStorage(userId, buffer, mime, fileId);
}

/** URL publica de un buffer determinista YA hospedado, o null si no existe. */
export async function publicBufferUrl(
  userId: string,
  fileId: string,
  mime: string,
): Promise<string | null> {
  const supabaseUrl = process.env.SUPABASE_URL || "https://ckimjzfajaihaeqfgtoj.supabase.co";
  const ext = getMimeExtension(mime);
  const url = `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${userId}/${fileId}.${ext}`;
  try {
    const r = await fetch(url, { method: "HEAD" });
    return r.ok ? url : null;
  } catch {
    return null;
  }
}
