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
