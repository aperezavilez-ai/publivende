import {
  detectPlatform,
  SOURCE_LABELS,
  esUrlArchivoImagen,
  esUrlArchivoVideo,
  esUrlDeVideo,
  type SourcePlatform,
} from "./detectPlatform";
import type { TipoPost } from "@/lib/mock/types";
import { scrapeLinkOgTags } from "@/lib/api/link-metadata.functions";
import { fetchFacebookPostContent } from "@/lib/api/facebook-post.functions";
import { isFacebookAdCode } from "./detectInput";
import {
  extractFacebookPageName,
  isLoginWallText,
  isUsefulOg,
  pickCaption,
} from "./parseOgTags";
import { sanitizeMediaUrl } from "./mediaUrl";
import { getSessionToken } from "@/lib/production/session";

/** Catálogo demo — en producción viene de Graph API */
const KNOWN_POST_MEDIA: { match: RegExp; imageUrl: string; pageName?: string }[] = [
  {
    match: /gafcore|última oportunidad|despegue solidario|tu idea \+ ia/i,
    imageUrl: "/demo/gafcore-post.png",
    pageName: "GafCore",
  },
];

function enrichFacebookMedia(caption: string, image: string, pageName?: string) {
  let media = sanitizeMediaUrl(image);
  let page = pageName;
  if (!media) {
    for (const known of KNOWN_POST_MEDIA) {
      if (known.match.test(caption)) {
        media = known.imageUrl;
        page = page ?? known.pageName;
        break;
      }
    }
  }
  return { mediaUrl: media, pageName: page };
}

export interface FetchMetadataOptions {
  facebookConnected?: boolean;
  facebookPageName?: string;
  facebookToken?: string;
}

export interface SourceMetadata {
  platform: SourcePlatform;
  url: string;
  originalCaption: string;
  mediaUrl: string;
  mediaType: TipoPost;
  /** Portada del video (su imagen): la publicacion se muestra
   * completa como es, con su foto de portada y su video. */
  coverUrl?: string;
  /** [DETECCION AUTOMATICA — 2026-12-05] El link es la PAGINA de
   * un video (YouTube, TikTok, un reel): el contenido es video
   * pero la plataforma no entrego su archivo, solo la portada.
   * El distribuidor lo ajusta a cada red con el video generado
   * de esa portada (Facebook nativo, Reel, TikTok, Short). */
  esVideoPagina?: boolean;
  title?: string;
  /** Descripción OG del enlace (preview al compartir). */
  linkDescription?: string;
  fetchedFromLink: boolean;
  needsManualInput?: boolean;
  fetchWarning?: string;
  pageName?: string;
  importSource?: "graph_api" | "og_scrape" | "manual";
  /** [DIAGNOSTICO — 2026-11-30] Huella de la lectura por Graph:
   * que token leyo el post, quien es el autor y si el archivo de
   * video llego. Se muestra bajo la vista previa. */
  importDiag?: string;
}

function normalizeUrl(url: string): string {
  return url.trim().match(/^https?:\/\//i) ? url.trim() : `https://${url.trim()}`;
}

function nombreSitio(url: string): string | undefined {
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "");
    const partes = host.split(".").filter(Boolean);
    const prefijos = new Set(["m", "mx", "es", "app", "web", "blog"]);
    while (partes.length > 2 && prefijos.has(partes[0])) partes.shift();
    const nombre = partes[0] ?? "";
    return nombre ? nombre.charAt(0).toUpperCase() + nombre.slice(1) : undefined;
  } catch {
    return undefined;
  }
}

function buildFacebookManualHint(url: string, connected: boolean): { caption: string; warning: string } {
  const page = extractFacebookPageName(url);
  const pageLabel = page ? ` de ${page}` : "";
  if (!connected) {
    return {
      caption: "",
      warning: `Facebook bloquea la lectura sin cuenta conectada${pageLabel}. Conecta tu Fan Page en Configuración → Redes, o pega el texto y sube la imagen manualmente.`,
    };
  }
  return {
    caption: "",
    warning: `No pudimos leer este post${pageLabel}. Usa el link directo del post (facebook.com/TuPagina/posts/…) o el botón Compartir → Copiar enlace.`,
  };
}

function buildPartialWarning(platform: SourcePlatform, pageName?: string, missing: "image" | "text" | "both" = "image"): string {
  if (platform === "facebook") {
    const pageLabel = pageName ? ` de ${pageName}` : "";
    if (missing === "image") return `Texto importado${pageLabel}. Falta la imagen — conecta Facebook o súbela manualmente.`;
    if (missing === "text") return `Imagen importada${pageLabel}. Falta el texto — pégalo abajo.`;
    return `Facebook no devolvió el contenido completo${pageLabel}.`;
  }
  return "No pudimos extraer todo el contenido del enlace.";
}

// [VIDEO REAL O IMAGEN — 2026-12-01] og:video no siempre es un
// archivo: en YouTube es la direccion del reproductor embebido
// (una pagina HTML), y tratarla como video entrego ese HTML a
// las redes como si fuera un MP4 — Facebook: «problem with your
// video file», Instagram: proceso que nunca termina, YouTube:
// subida aceptada que no es video y no se ve. Solo cuenta como
// video una URL de ARCHIVO directo (.mp4/.mov/.m4v/.webm); si
// no hay archivo, lo capturado es la imagen y el motor genera
// el video desde ella (la regla universal de los links).
// [DETECCION AUTOMATICA — 2026-12-05] El detector vive en
// detectPlatform (esUrlArchivoVideo): una sola regla para el
// importador, el plan y el distribuidor.

export async function fetchMetadataFromLink(
  url: string,
  options: FetchMetadataOptions = {},
): Promise<SourceMetadata> {
  if (isFacebookAdCode(url)) {
    throw new Error(
      "Eso es un código fbadcode de anuncio colaborativo de Meta, no un link público. En el post de Facebook usa Compartir → Copiar enlace y pega esa URL aquí.",
    );
  }

  const normalized = normalizeUrl(url);
  const platform = detectPlatform(normalized);
  if (!platform) throw new Error("Eso no parece un link válido.");

  const isVideo =
    platform === "tiktok" ||
    platform === "youtube" ||
    normalized.includes("/reel") ||
    normalized.includes("/shorts") ||
    normalized.includes("/share/v/");

  let resolvedPageName =
    platform === "facebook"
      ? extractFacebookPageName(normalized)
      : platform === "web"
        ? nombreSitio(normalized)
        : undefined;
  const base = (): Omit<SourceMetadata, "originalCaption" | "mediaUrl" | "fetchedFromLink"> => ({
    platform,
    url: normalized,
    mediaType: isVideo ? "video" : "imagen",
    title: undefined,
    pageName: resolvedPageName,
  });

  // [DETECCION AUTOMATICA — 2026-12-05] El link ES el archivo: un
  // link directo a un video (.mp4/.mov/.m4v/.webm) o a una foto
  // (.jpg/.png/.webp) no necesita leerse como pagina — el medio
  // es la propia URL y viaja tal cual a las redes (el video con
  // su audio). Antes un link .mp4 moria en el scrape OG («no se
  // pudo leer el enlace») y el cliente creia que su video no
  // servia.
  if (esUrlArchivoVideo(normalized) || esUrlArchivoImagen(normalized)) {
    const directoVideo = esUrlArchivoVideo(normalized);
    return {
      ...base(),
      originalCaption: "",
      mediaUrl: normalized,
      mediaType: directoVideo ? "video" : "imagen",
      fetchedFromLink: true,
      needsManualInput: false,
    };
  }

  let graphDiag: string | undefined;
  let graphHuella: string | undefined;

  // Facebook con cuenta conectada → Graph API (mock listo para producción)
  if (
    platform === "facebook" &&
    options.facebookConnected &&
    options.facebookPageName &&
    options.facebookToken
  ) {
    try {
      const graph = await fetchFacebookPostContent({
        data: {
          url: normalized,
          pageName: options.facebookPageName,
          // La sesión manda: el servidor descifra y usa el token REAL de Facebook.
          // accessToken (placeholder del cliente) solo queda para el modo demo.
          token: getSessionToken() ?? undefined,
          accessToken: options.facebookToken,
        },
      });
      graphHuella = (graph as { huella?: string }).huella;

      if (graph.ok && graph.videoUrl) {
        return {
          ...base(),
          url: graph.finalUrl,
          originalCaption: graph.caption ?? "",
          mediaUrl: graph.videoUrl,
          mediaType: "video",
          coverUrl: graph.imageUrl || undefined,
          fetchedFromLink: true,
          needsManualInput: false,
          pageName: graph.pageName ?? resolvedPageName,
          title: graph.title,
          linkDescription: graph.caption,
          importSource: "graph_api",
          // [FIDELIDAD — 2026-12-10] El archivo real llego: no hay
          // nada que diagnosticarle al cliente.
          importDiag: undefined,
        };
      }

      if (graph.ok && graph.caption && graph.imageUrl) {
        return {
          ...base(),
          url: graph.finalUrl,
          originalCaption: graph.caption,
          mediaUrl: graph.imageUrl,
          // [MODELO LINK — 2026-11-29] mediaType describe el medio que SI
          // se capturo, no el formato del post original: si solo llego la
          // portada de un Reel, lo capturado es una IMAGEN y el video vive
          // en el link (la difusion lleva el link, como en WhatsApp).
          mediaType: "imagen",
          // [DETECCION AUTOMATICA — 2026-12-05] La Graph entrego
          // la portada de un video (reel / share de video): el
          // distribuidor lo trata como link de video.
          esVideoPagina: isVideo ? true : undefined,
          fetchedFromLink: true,
          needsManualInput: false,
          pageName: graph.pageName ?? resolvedPageName,
          title: graph.title,
          linkDescription: graph.caption,
          importSource: "graph_api",
          // [FIDELIDAD — 2026-12-10] Si era un video, lo capturado
          // es solo su portada y el cliente lo lee en UNA linea;
          // la huella cruda de Meta ya no viaja a la Cabina.
          importDiag: isVideo
            ? "Facebook no entrego el archivo del video; se capturo su portada."
            : undefined,
        };
      }

      if (graph.ok && graph.caption) {
        return {
          ...base(),
          url: graph.finalUrl,
          originalCaption: graph.caption,
          mediaUrl: graph.imageUrl || "",
          fetchedFromLink: true,
          needsManualInput: !graph.imageUrl,
          fetchWarning:
            (graph as { diag?: string }).diag ??
            buildPartialWarning("facebook", graph.pageName ?? resolvedPageName, "image"),
          pageName: graph.pageName ?? resolvedPageName,
          title: graph.title,
          linkDescription: graph.caption,
          importSource: "graph_api",
          // El fetchWarning de arriba ya declara lo que falto;
          // sin diagnostico crudo para el cliente.
          importDiag: undefined,
        };
      }
      if (!graph.ok) {
        graphDiag = (graph as { diag?: string; error?: string }).diag ?? graph.error;
        graphHuella = (graph as { huella?: string }).huella;
      }
    } catch {
      /* fallback a OG */
    }
  }

  try {
    const result = await scrapeLinkOgTags({ data: { url: normalized } });

    if (!result.ok) {
      if (platform === "facebook") {
        const hint = buildFacebookManualHint(normalized, !!options.facebookConnected);
        return {
          ...base(),
          originalCaption: hint.caption,
          mediaUrl: "",
          fetchedFromLink: false,
          needsManualInput: true,
          fetchWarning: hint.warning,
          importSource: "manual",
        };
      }
      throw new Error(result.error ?? "No se pudo leer el enlace");
    }

    const { og } = result;
    const caption = pickCaption(og);
    const linkTitle = og.title?.trim();
    const linkDescription = og.description?.trim();
    let image = sanitizeMediaUrl(og.image);
    const videoCrudo = sanitizeMediaUrl(og.video);
    const video = esUrlArchivoVideo(videoCrudo) ? videoCrudo : undefined;
    const useful = isUsefulOg(og);

    if (platform === "facebook" && caption) {
      const enriched = enrichFacebookMedia(caption, image, resolvedPageName);
      image = enriched.mediaUrl;
      if (enriched.pageName) resolvedPageName = enriched.pageName;
    }

    if (platform === "facebook" && (!useful || isLoginWallText(og.title, og.description))) {
      const hint = buildFacebookManualHint(normalized, !!options.facebookConnected);
      return {
        ...base(),
        originalCaption: hint.caption,
        mediaUrl: "",
        fetchedFromLink: false,
        needsManualInput: true,
        fetchWarning: hint.warning,
        title: resolvedPageName ? `Publicación ${resolvedPageName}` : undefined,
        importSource: "manual",
      };
    }

    if (!useful && !image && !video) {
      if (platform === "facebook") {
        const hint = buildFacebookManualHint(normalized, !!options.facebookConnected);
        return {
          ...base(),
          originalCaption: hint.caption,
          mediaUrl: "",
          fetchedFromLink: false,
          needsManualInput: true,
          fetchWarning: hint.warning,
          importSource: "manual",
        };
      }
      throw new Error("El enlace no devolvió texto ni imagen.");
    }

    const hasAll = !!caption && !!(image || video);
    const previewTitle =
      linkTitle && !isLoginWallText(linkTitle)
        ? linkTitle
        : resolvedPageName
          ? `Publicación de ${resolvedPageName}`
          : SOURCE_LABELS[platform];
    const previewDescription =
      linkDescription && !isLoginWallText(linkDescription)
        ? linkDescription
        : caption || undefined;

    if (graphHuella) {
      // [FIDELIDAD — 2026-12-10] El detalle tecnico de la Graph
      // vive en el registro del servidor, no en la Cabina.
      console.warn("[import] huella Graph:", graphHuella);
    }

    return {
      ...base(),
      originalCaption: caption || previewDescription || (resolvedPageName ? `Contenido de ${resolvedPageName}` : ""),
      mediaUrl: video || image,
      // [MODELO LINK — 2026-11-29] Sin og:video no hay archivo: en
      // Facebook lo capturado es la portada (imagen) y el video vive en
      // el link; etiquetarlo "video" era la mentira que vestia una foto
      // con un reproductor negro.
      // [VIDEO REAL O IMAGEN — 2026-12-01] Sin archivo de video
      // real, lo capturado es la IMAGEN aunque el link sea de un
      // video (YouTube no entrega su archivo a nadie): la etiqueta
      // sale de lo capturado, no de la forma del link.
      mediaType: video ? "video" : "imagen",
      coverUrl: video ? image : undefined,
      // [DETECCION AUTOMATICA — 2026-12-05] Sin archivo pero con
      // forma de video (YouTube, TikTok, reel, short): el link ES
      // un video de plataforma. [REGLA DE FIDELIDAD — 2026-12-10]
      // El distribuidor lo respeta como lo que es: portada como
      // tarjeta en Facebook e Instagram, y TikTok/YouTube en
      // espera del archivo real — nunca un video fabricado.
      esVideoPagina: !video && esUrlDeVideo(normalized) ? true : undefined,
      fetchedFromLink: useful,
      needsManualInput: !hasAll,
      fetchWarning: !hasAll
        ? !image && !video && graphDiag
          ? graphDiag
          : buildPartialWarning(platform, resolvedPageName, !caption ? "text" : "image")
        : undefined,
      title: platform === "youtube" ? (previewTitle ?? caption).slice(0, 70) : previewTitle,
      linkDescription: previewDescription,
      importSource: "og_scrape",
      // [FIDELIDAD — 2026-12-10] La huella cruda de la Graph (el
      // muro de errores de Meta que el cliente leia como un
      // rechazo) queda SOLO en el registro del servidor; a la
      // Cabina viaja una linea corta y verdadera.
      importDiag: graphHuella
        ? "Meta no dejo leer el post directo; se trabajo con su portada publica."
        : undefined,
    };
  } catch {
    if (platform === "facebook") {
      const hint = buildFacebookManualHint(normalized, !!options.facebookConnected);
      return {
        ...base(),
        originalCaption: hint.caption,
        mediaUrl: "",
        fetchedFromLink: false,
        needsManualInput: true,
        fetchWarning: hint.warning,
        importSource: "manual",
      };
    }
    throw new Error("No se pudo leer el enlace. Verifica que sea público.");
  }
}
