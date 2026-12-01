import { findUserById } from "@/server/auth/users";
import { sendWhatsAppMessage } from "./cloud-api";
import type { Red } from "@/lib/mock/types";

export interface ConfirmacionResult {
  ok: boolean;
  error?: string;
}

/**
 * [CONFIRMACION AL CLIENTE — 2026-11-30] Pedido de Luis: el cliente
 * se registra con correo, telefono y contrasena, pega su link, y
 * para que le conste que SI se compartio, PubliVende le manda la
 * confirmacion a SU WhatsApp con los enlaces de lo publicado —
 * como cuando te mandan un link por WhatsApp: el primer enlace del
 * mensaje (el post de Facebook) se ve con su caratula y al tocarlo
 * abre la publicacion en su plataforma.
 *
 * Sale del numero API de la PLATAFORMA (la cuenta de WhatsApp del
 * usuario nombrado en WHATSAPP_DEFAULT_USER_ID, o la configuracion
 * de entorno), nunca del numero del cliente: el cliente no conecta
 * nada. El resultado SIEMPRE se devuelve declarado: si Meta lo
 * rechaza (p. ej. fuera de la ventana de 24 h, que exige plantilla
 * aprobada), el error viaja al veredicto de la Cabina en vez de
 * perderse en silencio.
 */

function linkDeRed(red: Red, externalId: string): string {
  switch (red) {
    case "facebook": {
      // El id de Graph viene como pagina_post: su URL directa.
      if (externalId.includes("_")) {
        const [pagina, post] = externalId.split("_");
        return `https://www.facebook.com/${pagina}/posts/${post}`;
      }
      return `https://www.facebook.com/${externalId}`;
    }
    case "youtube":
      return `https://www.youtube.com/watch?v=${externalId}`;
    case "tiktok":
      // El id de video de TikTok es numerico largo; si lo que llego
      // es el id de publicacion del Sandbox, se enlaza el perfil.
      return /^\d{10,}$/.test(externalId)
        ? `https://www.tiktok.com/@publivende/video/${externalId}`
        : "https://www.tiktok.com/@publivende";
    case "instagram":
      // El id de medio de Instagram no forma URL publica; se
      // enlaza el perfil oficial, donde el post es el mas reciente.
      return "https://www.instagram.com/publivendeoficial/";
    default:
      return "";
  }
}

const ORDEN: Red[] = ["facebook", "instagram", "youtube", "tiktok"];
const ETIQUETA: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
};

export async function enviarConfirmacionDifusion(input: {
  userId: string;
  externalIds: Partial<Record<Red, string>>;
  linkOriginal?: string;
}): Promise<ConfirmacionResult> {
  try {
    const redes = ORDEN.filter((r) => input.externalIds[r]);
    if (!redes.length) return { ok: false, error: "Sin publicaciones confirmadas que avisar" };

    const user = await findUserById(input.userId);
    if (!user) return { ok: false, error: "Usuario no encontrado" };

    const cel = (user.celular ?? "").replace(/\D/g, "");
    if (cel.length < 10) return { ok: false, error: "El cliente no tiene celular registrado" };
    const cc = (user.codigoPais ?? "+52").replace(/\D/g, "") || "52";
    const to = cel.startsWith(cc) ? cel : `${cc}${cel}`;

    const lineas: string[] = ["PubliVende ya compartio tu link."];
    const primera = redes[0];
    lineas.push(`Miralo en ${ETIQUETA[primera]} (toca el enlace para abrirlo):`);
    lineas.push(linkDeRed(primera, input.externalIds[primera] as string));
    const resto = redes.slice(1);
    if (resto.length) {
      lineas.push("Tambien salio en:");
      for (const r of resto) {
        lineas.push(`${ETIQUETA[r]}: ${linkDeRed(r, input.externalIds[r] as string)}`);
      }
    }
    if (input.linkOriginal) lineas.push(`Tu link: ${input.linkOriginal}`);

    const platformUserId = process.env.WHATSAPP_DEFAULT_USER_ID || undefined;
    const sent = await sendWhatsAppMessage({
      to,
      text: lineas.join("\n"),
      userId: platformUserId,
    });
    if (!sent.ok) return { ok: false, error: sent.error ?? "WhatsApp no acepto el mensaje" };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Error al enviar la confirmacion" };
  }
}
