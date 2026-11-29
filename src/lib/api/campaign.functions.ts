import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { isProductionMode } from "@/server/config";
import { verifySessionToken } from "@/server/auth/crypto";
import { findUserById } from "@/server/auth/users";
import {
  cancelCampaignPost,
  createCampaign,
  getCampaignChannels,
  getCampaignQueue,
  previewCampaignReach,
  type NivelAlcance,
} from "@/server/campaign/engine";
import type { NichoKey } from "@/services/import/inferNiche";
import type { Red } from "@/lib/mock/types";

/**
 * [CAMPAÑA INTERNA DE PUBLIVENDE — 2026-11-28]
 * Panel, creación y cancelación de la campaña de la casa.
 * Solo super admin, mismo patrón de sesión que operator.functions.ts.
 */

async function requireAdmin(token: string) {
  const session = await verifySessionToken(token);
  if (!session) throw new Error("Sesión inválida");
  const user = await findUserById(session.userId);
  if (!user) throw new Error("Sesión inválida");
  if (!user.isAdmin) throw new Error("Solo administradores");
  return user;
}

function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : "Error inesperado";
}

const NICHO_IDS = [
  "automotriz",
  "belleza_tatuajes",
  "gastronomia",
  "hogar_inmuebles",
  "servicios_profesionales",
  "comercio_general",
  "salud_fitness",
  "tecnologia_gadgets",
  "general",
] as const;

export const getCampaignPanel = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireAdmin(data.token);
      const channels = await getCampaignChannels();
      const queue = await getCampaignQueue();
      return {
        ok: true as const,
        ciudad: user.ciudad ?? "",
        channels,
        proximos: queue.proximos,
        recientes: queue.recientes,
      };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const previewReach = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      nicho: z.enum(NICHO_IDS),
      nivel: z.enum(["local", "estatal", "nacional", "global"]),
      ciudad: z.string().max(80).default(""),
      estado: z.string().max(80).default(""),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireAdmin(data.token);
      const alcance = await previewCampaignReach({
        nicho: data.nicho as NichoKey,
        nivel: data.nivel as NivelAlcance,
        ciudad: data.ciudad || user.ciudad || "",
        estado: data.estado,
      });
      return { ok: true as const, ...alcance };
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const createCampaignFn = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      token: z.string(),
      nicho: z.enum(NICHO_IDS),
      tema: z.string().max(300).optional(),
      nivel: z.enum(["local", "estatal", "nacional", "global"]),
      redes: z.array(z.enum(["facebook", "instagram", "tiktok", "youtube"])).min(1).max(4),
      imagenUrl: z.string().url().max(2000).optional(),
      fechas: z.array(z.string().datetime()).min(1).max(14),
      ciudad: z.string().max(80).default(""),
      estado: z.string().max(80).default(""),
    }),
  )
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      const user = await requireAdmin(data.token);
      const res = await createCampaign({
        nicho: data.nicho as NichoKey,
        tema: data.tema,
        nivel: data.nivel as NivelAlcance,
        redes: data.redes as Red[],
        imagenUrl: data.imagenUrl,
        fechas: data.fechas,
        ciudad: data.ciudad || user.ciudad || "",
        estado: data.estado,
      });
      return res;
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });

export const cancelCampaignPostFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({ token: z.string(), id: z.string().uuid() }))
  .handler(async ({ data }) => {
    if (!isProductionMode()) return { ok: false as const, error: "Requiere modo producción" };
    try {
      await requireAdmin(data.token);
      return await cancelCampaignPost(data.id);
    } catch (err) {
      return { ok: false as const, error: errorMessage(err) };
    }
  });
