export type SourcePlatform = "instagram" | "facebook" | "tiktok" | "youtube" | "web";

export function detectPlatform(url: string): SourcePlatform | null {
  const u = url.trim().toLowerCase();
  if (!u) return null;
  if (u.includes("instagram.com") || u.includes("instagr.am")) return "instagram";
  if (u.includes("facebook.com") || u.includes("fb.watch") || u.includes("fb.com") || u.includes("fb.me")) return "facebook";
  if (u.includes("tiktok.com") || u.includes("vm.tiktok.com")) return "tiktok";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "youtube";
  // [LINK UNIVERSAL — 2026-12-01] Cualquier otro link publico es una
  // pagina web: Pinterest, un blog, la pagina de un negocio, lo que
  // sea. Antes esto devolvia null y el importador amputaba el link
  // en silencio (el plan salia sin imagen ni texto, solo con la
  // direccion). La tarjeta visual se arma con sus etiquetas OG,
  // como hace WhatsApp al compartir un link.
  return "web";
}

export const SOURCE_LABELS: Record<SourcePlatform, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  youtube: "YouTube",
  web: "Web",
};

/** [DETECCION AUTOMATICA — 2026-12-05] Un solo detector para todo
 * el sistema (importador, motor de planes y distribuidor): asi un
 * link se clasifica igual en la captacion, en el plan y al
 * publicar, y ninguna capa inventa su propia regla. */

/** La URL ES un archivo de video directo (.mp4/.mov/.m4v/.webm):
 * ese archivo si viaja y se republica tal cual, con su audio. */
export function esUrlArchivoVideo(u: string | undefined): boolean {
  if (!u) return false;
  try {
    return /\.(mp4|mov|m4v|webm)$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

/** La URL ES un archivo de imagen directo (.jpg/.png/.webp/.gif/.avif). */
export function esUrlArchivoImagen(u: string | undefined): boolean {
  if (!u) return false;
  try {
    return /\.(jpe?g|png|webp|gif|avif)$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

/** La URL es la PAGINA de un video (YouTube, TikTok o un reel /
 * short / watch de Facebook o Instagram): el contenido es un
 * video, pero la plataforma no entrega su archivo a ninguna app —
 * solo la portada. El motor lo ajusta a cada red con el video que
 * genera de esa portada. */
export function esUrlDeVideo(u: string | undefined): boolean {
  if (!u) return false;
  try {
    const url = new URL(u);
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    if (
      host === "youtube.com" ||
      host === "youtu.be" ||
      host === "tiktok.com" ||
      host.endsWith(".tiktok.com") ||
      host === "vm.tiktok.com"
    ) {
      return true;
    }
    const p = url.pathname.toLowerCase();
    return (
      p.includes("/reel") ||
      p.includes("/shorts") ||
      p.includes("/share/v/") ||
      p.includes("/watch")
    );
  } catch {
    return false;
  }
}
