import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { DbUser } from "@/server/db/schema";
import { isRealAIEnabled } from "@/server/config";
import { listHubChannels, listOfficialOAuthChannels } from "@/server/red/channels";
import { publishForUser } from "@/server/publish/service";
import { classifyNicheOpenAI, generateDifusionPostOpenAI, generateHubPostOpenAI } from "@/server/ai/openai";
import { stageDataUrlMedia } from "@/server/publish/host-media";
import { generateCardImage } from "@/server/publish/card-image";
import { redLlegaConMotor } from "@/lib/red/limits";
import { boostQuota, createBoostRequest } from "@/server/red/boost";
import { inferNichoFromText, NICHO_CATALOG, type NichoKey } from "@/services/import/inferNiche";
import { esUrlArchivoVideo } from "@/services/import/detectPlatform";
import type { Red, ScheduleMeta } from "@/lib/mock/types";
import type { AprendizajeContenido } from "@/server/brain/aprendizaje-contenido";

/**
 * [PLAN IA — 2026-11-29] La pantalla de chat donde el usuario arma su plan
 * de difusión por SEMANAS (1-4) hablando con la IA: pega un link y dice
 * «este link lo quiero la semana 1», otro link o el mismo para la semana 2,
 * y así. La IA clasifica (Cerebro), estima alcance (banco de comunidades),
 * escribe los copies y, al aprobarse, programa los posts.
 *
 * Decisiones de raíz (órdenes de Luis del 2026-11-29):
 * - Es función de la PLATAFORMA para todos los usuarios, no solo del admin;
 *   el admin tiene además el modo «casa» para crecer las cuentas oficiales.
 * - Sustituye y ELIMINA: la página suelta «Campaña interna», el Operador IA
 *   y el piloto automático dormido (sin pantalla, activo=false).
 * - Cada post programado de un cliente consume UNA compartida de su plan:
 *   la cuota vive en boost_requests (boostQuota), así que programar crea el
 *   post (publishForUser con programar → el cron publish-scheduled lo
 *   publica solo) Y su boost_request con la revisión IA de siempre.
 * - La IA aprende: los días/hora de las semanas salen del mejor horario
 *   real del usuario según sus métricas (post_metrics), no de una plantilla.
 * - Alcance honesto: potencial del banco de comunidades del nicho a su
 *   nivel (15%–35% de miembros), etiquetado «potencial», nunca vistas.
 */

export type NivelAlcance = "local" | "estatal" | "nacional" | "global";
export const NIVELES_ALCANCE: NivelAlcance[] = ["local", "estatal", "nacional", "global"];
export const PUBLIVENDE_URL = "https://publivende.mx";

/* ------------------------------------------------------------------ */
/* Tipos del plan                                                      */
/* ------------------------------------------------------------------ */

export interface PlanFuente {
  tipo: "link" | "tema" | "libre";
  /** Nombre del negocio dueño del link (la pagina que lo publico).
   * Antes se perdia al importar y TODO salia a nombre del negocio
   * registrado del usuario: por eso un link de comida «era» tatuajes. */
  negocio?: string;
  url?: string;
  titulo?: string;
  texto?: string;
  imagen?: string;
  video?: string;
  mediaTipo?: "imagen" | "video" | "texto";
  /** [DETECCION AUTOMATICA — 2026-12-05] El link es la pagina de
   * un video de plataforma: llego su portada, no su archivo. El
   * plan lo declara y el distribuidor ajusta las cuatro redes
   * con el video generado de la portada. */
  esVideoPagina?: boolean;
  tema?: string;
}

export interface PlanSlot {
  /** Instante ISO en que saldrá el post. */
  fecha: string;
  copy: string;
  redes: Red[];
  fuente: "ia" | "reglas";
}

export interface PlanWeek {
  redesElegidas?: Red[];
  semana: number;
  fuente: PlanFuente | null;
  nicho: NichoKey;
  nivel: NivelAlcance;
  alcanceMin: number;
  alcanceMax: number;
  comunidades: number;
  slots: PlanSlot[];
  /** Aviso de la IA: qué falta para que la semana salga en más redes. */
  nota?: string;
  /** Como se detecto el giro de esta semana (declarado en la tarjeta). */
  detecto?: string;
}

export interface PlanDraft {
  semanas: PlanWeek[];
  /** [PLAN DE ACCION — regla de Luis, 2026-11-29] Lo que la IA
   * propone y AUN no se programa ni se publica: espera su si. */
  propuesta?: PlanPropuesta | null;
}

/** El plan de accion: analisis + semana ya armada tal cual se
 * propone. Si Luis lo aprueba, se programa EXACTAMENTE esto
 * (mismos textos, mismos dias): lo que ve es lo que sale. */
export interface PlanPropuesta {
  fuente: PlanFuente;
  semana: number;
  publicarAhora: boolean;
  semanaPlan: PlanWeek;
  dias: number[];
  hora: number;
  origenHorario: "historial" | "plantilla" | "tuyo";
  redesElegidas?: Red[];
  nivel: NivelAlcance;
  /** [BUCLE QUE APRENDE — 2026-11-30] Resumen del aprendizaje de
   * contenido medido de la cuenta, para declararlo en el plan. */
  aprendizajeContenido?: string | null;
}

export function emptyDraft(): PlanDraft {
  return {
    semanas: [1, 2, 3, 4].map((semana) => ({
      semana,
      fuente: null,
      nicho: "general" as NichoKey,
      nivel: "nacional" as NivelAlcance,
      alcanceMin: 0,
      alcanceMax: 0,
      comunidades: 0,
      slots: [],
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Utilidades puras (batería)                                          */
/* ------------------------------------------------------------------ */

function norm(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

export function formatAlcance(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".", ",")} M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(".", ",")} mil`;
  return `${n}`;
}

export interface WeekRange {
  semana: number;
  inicio: Date;
  fin: Date;
}

const DAY_MS = 86400000;

/**
 * Las 4 semanas del plan: la semana en curso (lunes a domingo, hora local
 * del usuario) y las 3 siguientes. tzOffsetMin = Date.getTimezoneOffset()
 * del navegador (minutos que se suman a la hora local para llegar a UTC).
 */
export function weekRanges(now: Date, tzOffsetMin: number): WeekRange[] {
  const wall = new Date(now.getTime() - tzOffsetMin * 60000);
  const monday = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate()));
  const dow = (monday.getUTCDay() + 6) % 7; // 0 = lunes
  monday.setUTCDate(monday.getUTCDate() - dow);
  const out: WeekRange[] = [];
  for (let i = 0; i < 4; i++) {
    const iniWall = monday.getTime() + i * 7 * DAY_MS;
    out.push({
      semana: i + 1,
      inicio: new Date(iniWall + tzOffsetMin * 60000),
      fin: new Date(iniWall + 7 * DAY_MS - 1 + tzOffsetMin * 60000),
    });
  }
  return out;
}

/**
 * Los instantes de publicación de una semana: hasta 3, en los días
 * preferidos (aprendidos o lunes/miércoles/viernes) a la hora preferida
 * (hora local). Solo instantes futuros dentro de la semana; si los días
 * preferidos ya pasaron, usa los días que queden. Pura.
 */
export function slotInstants(
  range: WeekRange,
  now: Date,
  tzOffsetMin: number,
  diasPref: number[],
  horaPref: number,
): Date[] {
  const iniWall = range.inicio.getTime() - tzOffsetMin * 60000;
  const orden: number[] = [];
  for (const d of diasPref) if (d >= 0 && d <= 6 && !orden.includes(d)) orden.push(d);
  for (let d = 0; d < 7; d++) if (!orden.includes(d)) orden.push(d);
  const out: Date[] = [];
  for (const d of orden) {
    if (out.length >= 3) break;
    const slotWall = new Date(iniWall + d * DAY_MS);
    slotWall.setUTCHours(horaPref, 0, 0, 0);
    const instant = new Date(slotWall.getTime() + tzOffsetMin * 60000);
    if (instant.getTime() > now.getTime() + 5 * 60000 && instant.getTime() <= range.fin.getTime()) {
      out.push(instant);
    }
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

export interface ChatIntent {
  url?: string;
  semana?: number;
  mismo: boolean;
  quitar: boolean;
  nivel?: NivelAlcance;
  libre: boolean;
  publicarAhora: boolean;
  hoy: boolean;
  redesSolo?: Red[];
  redesFuera?: Red[];
  nuevoPlan: boolean;
  /** [PLAN DE ACCION] Su palabra sobre la propuesta en espera. */
  aprobar: boolean;
  cancelarPropuesta: boolean;
  horario?: { dias?: number[]; hora?: number };
}

/** Dias y hora DICHOS por el usuario: «los martes y jueves a las
 * 18:00», «el domingo 9 am». Su autoridad sobre el horario por fin
 * existe como orden del chat. Pura. */
export function horarioDeTexto(texto: string): { dias?: number[]; hora?: number } | undefined {
  const t = ` ${norm(texto)} `;
  const idx: Record<string, number> = {
    lunes: 0, martes: 1, miercoles: 2, jueves: 3, viernes: 4, sabado: 5, domingo: 6,
  };
  const diasSet = new Set<number>();
  const diaRe = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?\b/g;
  let m: RegExpExecArray | null;
  while ((m = diaRe.exec(t))) diasSet.add(idx[m[1]]);
  let hora: number | undefined;
  const hm =
    t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/) ??
    t.match(/\ba las\s+(\d{1,2})(?::(\d{2}))?\b/) ??
    t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (hm) {
    let h = Number(hm[1]);
    if (hm[3] === "pm" && h < 12) h += 12;
    if (hm[3] === "am" && h === 12) h = 0;
    if (h >= 0 && h <= 23) hora = h;
  }
  const dias = diasSet.size ? [...diasSet].sort((a, b) => a - b) : undefined;
  if (!dias && hora === undefined) return undefined;
  return { dias, hora };
}

/** Redes nombradas en el mensaje: «solo en facebook e instagram», «sin tiktok». */
export function redesDeTexto(t: string): { redesSolo?: Red[]; redesFuera?: Red[] } {
  const menciones: Red[] = [];
  if (/\bfacebook\b/.test(t)) menciones.push("facebook");
  if (/\binstagram\b/.test(t)) menciones.push("instagram");
  if (/\btik\s?tok\b/.test(t)) menciones.push("tiktok");
  if (/\byoutube\b|\bgoogle\b/.test(t)) menciones.push("youtube");
  const fuera: Red[] = [];
  for (const m of menciones) {
    const nombre = m === "youtube" ? "(youtube|google)" : m === "tiktok" ? "tik\\s?tok" : m;
    if (new RegExp(`\\b(sin|fuera|quita|no en)\\s+(de\\s+)?${nombre}\\b`).test(t)) fuera.push(m);
  }
  const solo = /\bsolo\b|\bsolamente\b|\bnada mas\b/.test(t)
    ? menciones.filter((m) => !fuera.includes(m))
    : undefined;
  return {
    ...(solo && solo.length ? { redesSolo: solo } : {}),
    ...(fuera.length ? { redesFuera: fuera } : {}),
  };
}

/** Intención del mensaje del chat, determinista (sin IA). Pura. */
export function parseChatIntent(texto: string): ChatIntent {
  const urlMatch = texto.match(/https?:\/\/[^\s)]+/i);
  const t = ` ${norm(texto)} `;
  const semanaMatch = t.match(/semana\s*([1-4])\b/);
  let nivel: NivelAlcance | undefined;
  if (/\bestatal\b/.test(t)) nivel = "estatal";
  else if (/\blocal\b/.test(t)) nivel = "local";
  else if (/\bglobal\b|\bmundial\b/.test(t)) nivel = "global";
  else if (/\bnacional\b/.test(t)) nivel = "nacional";
  return {
    url: urlMatch?.[0],
    semana: semanaMatch ? Number(semanaMatch[1]) : undefined,
    mismo: /\bmism[oa]\b/.test(t),
    quitar: /\bquita\b|\bborra\b|\belimina\b|\bvacia\b|\bcancela\b/.test(t),
    nivel,
    libre: /\bpropon\w*\b|\blibre\b|\btu elige|\btu decide|\blo que quieras\b|\bsorprendeme\b/.test(t),
    publicarAhora:
      /\b(publica|comparte|compartir|publicar|difunde|difundir|sube|subir)\w*\b[^.]*\b(ya|ahora|de una vez|en este momento)\b/.test(t) ||
      /\b(publicalo|compartelo|difundelo|subelo)\b/.test(t),
    hoy: /\bhoy\b/.test(t),
    nuevoPlan:
      /\bnuevo plan\b|\bplan nuevo\b|\bempieza de cero\b|\bempezar de cero\b|\botro negocio\b|\bnuevo negocio\b|\bborra el plan\b|\breinicia\w*\b/.test(t),
    aprobar:
      texto.trim().length <= 80 &&
      /\b(si|aprobado|aprobada|de acuerdo|hazlo|adelante|confirmo|programalo|va|sale|ok|okay|perfecto|procede)\b/.test(t),
    cancelarPropuesta:
      /\b(cancela|cancelar|descarta|descartar|dejalo|olvidalo|no lo quiero)\b/.test(t) ||
      texto.trim().toLowerCase() === "no",
    horario: horarioDeTexto(texto),
    ...redesDeTexto(t),
  };
}

/* ------------------------------------------------------------------ */
/* Copys: plantillas por nicho (absorbidas del Operador IA eliminado)  */
/* ------------------------------------------------------------------ */

export function nicheNombre(nicho: NichoKey): string {
  return NICHO_CATALOG.find((n) => n.id === nicho)?.nombre ?? "Negocios locales";
}

function nicheHashtags(nicho: NichoKey): string[] {
  const entry = NICHO_CATALOG.find((n) => n.id === nicho);
  const base = entry ? entry.hashtags.slice(0, 4) : ["#NegociosLocales", "#EmprendedoresMX"];
  return [...base, "#PubliVende"];
}

const CONSEJO_POR_NICHO: Record<string, string> = {
  automotriz:
    "revisa la presión de tus llantas una vez al mes: rodar con la presión correcta ahorra gasolina y alarga la vida de la llanta",
  belleza_tatuajes:
    "antes de tatuarte, pide ver trabajos ya cicatrizados del estudio: ahí se nota la verdadera calidad de la línea y el color",
  gastronomia:
    "fotografía tu platillo con luz natural junto a una ventana: la comida se vende primero por los ojos y no necesitas equipo caro",
  hogar_inmuebles:
    "si rentas o vendes una casa, publica primero las fotos de la fachada y la sala con luz de día: son las dos que deciden si te escriben",
  servicios_profesionales:
    "responde los mensajes de tus clientes en menos de 15 minutos: la mayoría contrata al primero que contesta, no al más barato",
  comercio_general:
    "publica tu producto con precio visible y botón de WhatsApp: cada paso extra entre «me interesa» y la compra te cuesta ventas",
  salud_fitness:
    "la constancia vence a la intensidad: 30 minutos diarios de movimiento sostenido transforman más que un solo día de exceso",
  tecnologia_gadgets:
    "antes de cambiar de celular, revisa batería y almacenamiento: muchas veces una limpieza y batería nueva le dan otro año de vida",
  general:
    "publica con constancia, no con prisa: tres publicaciones buenas por semana venden más que diez hechas al aventón",
};

export function invitationSuffix(nicho: NichoKey): string {
  const tema =
    nicho === "general" ? "tu giro" : nicheNombre(nicho).split(",")[0].trim().toLowerCase();
  return (
    `📣 ¿Tienes un negocio de ${tema}? Con PubliVende publicas una vez y tu anuncio se difunde ` +
    `en las cuentas y nichos de tu giro, con los mensajes directo a tu WhatsApp. ` +
    `Empieza gratis 👉 ${PUBLIVENDE_URL}`
  );
}

function dayOfYearUtc(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / DAY_MS);
}

/** Copy de plantilla de la CASA (consejo del nicho + invitación). Pura. */
export function buildTemplateCopy(input: { nicho: NichoKey; date: Date }): string {
  const consejo = CONSEJO_POR_NICHO[input.nicho] ?? CONSEJO_POR_NICHO.general;
  const consejoCap = consejo.charAt(0).toUpperCase() + consejo.slice(1);
  const variant = dayOfYearUtc(input.date) % 3;
  const hashtags = nicheHashtags(input.nicho).join(" ");
  const body =
    variant === 0
      ? `💡 Consejo del día: ${consejo}.`
      : variant === 1
        ? `¿Ya lo haces así? ${consejoCap}. Los negocios que venden por redes lo aplican a diario.`
        : `Dato útil para tu negocio: ${consejo}. Guárdalo y compártelo con quien lo necesite.`;
  return `${body}\n\n${invitationSuffix(input.nicho)}\n\n${hashtags}`;
}

/** Tema para pedirle a la IA contenido de valor. Pura. */
export function buildAiTema(nicho: NichoKey, date: Date): string {
  const nombre = nicheNombre(nicho);
  const variant = dayOfYearUtc(date) % 3;
  if (variant === 0)
    return `Un consejo práctico y accionable para negocios de ${nombre} que venden por redes sociales en México`;
  if (variant === 1)
    return `Una tendencia o dato útil de hoy para la audiencia de ${nombre} en México, explicado en lenguaje simple`;
  return `Un error común que cometen los negocios de ${nombre} al vender por redes sociales y cómo evitarlo`;
}

const PILARES = [
  "consejo práctico y accionable",
  "pregunta directa a la audiencia que invite a comentar",
  "dato útil o tendencia del giro",
  "error común del giro y cómo evitarlo",
  "invitación a guardar y compartir el post",
] as const;

export function pillarForIndex(index: number): string {
  return PILARES[index % PILARES.length];
}

/* ------------------------------------------------------------------ */
/* Alcance: banco de comunidades por nivel (de la Campaña absorbida)   */
/* ------------------------------------------------------------------ */

interface CommunityLike {
  nicheId: string;
  tipoAlcance: string;
  estado: string;
  ciudad: string | null;
  pais?: string | null;
  miembrosEstimados: number;
}

export function filterCommunitiesByNivel<T extends CommunityLike>(
  communities: T[],
  nivel: NivelAlcance,
  ciudad: string,
  estado: string,
): T[] {
  // [ALCANCE MONOTONO — 2026-11-29] Los numeros no cuadraban en vivo:
  // estatal daba 0 (el estado del usuario nunca llega y el banco del
  // nicho puede no tener filas tipadas «estatal») y global empataba
  // con nacional (ambos devolvian todo). Ahora los conjuntos son
  // ACUMULATIVOS por construccion: local <= estatal <= nacional <=
  // global, siempre. El estado del usuario se deriva del propio
  // banco (las comunidades de su ciudad traen su estado).
  const byCiudad = communities.filter(
    (c) => norm(c.ciudad ?? "") !== "" && norm(c.ciudad ?? "") === norm(ciudad) && norm(ciudad) !== "",
  );
  const estadoDerivado =
    norm(estado) !== ""
      ? estado
      : (byCiudad.find((c) => norm(c.estado) !== "" && norm(c.estado) !== "general")?.estado ?? "");
  const byEstado = communities.filter(
    (c) => norm(estadoDerivado) !== "" && norm(c.estado) === norm(estadoDerivado),
  );
  const setLocal = new Set<T>([
    ...byCiudad,
    ...communities.filter(
      (c) => c.tipoAlcance === "local" && (byCiudad.includes(c) || byEstado.includes(c)),
    ),
  ]);
  if (!setLocal.size) {
    for (const c of communities.filter((c) => c.tipoAlcance === "local")) setLocal.add(c);
  }
  if (nivel === "local") return [...setLocal];
  const setEstatal = new Set<T>([
    ...setLocal,
    ...byEstado,
    ...communities.filter((c) => c.tipoAlcance === "estatal"),
  ]);
  if (nivel === "estatal") return [...setEstatal];
  const setNacional = new Set<T>([
    ...setEstatal,
    ...communities.filter(
      (c) =>
        norm(c.pais ?? "mexico") === "mexico" ||
        c.tipoAlcance === "local" ||
        c.tipoAlcance === "estatal" ||
        c.tipoAlcance === "nacional",
    ),
  ]);
  if (nivel === "nacional") return [...setNacional];
  return communities;
}

/** Alcance potencial estimado: misma fórmula del Cerebro (15%–35%). Pura. */
export function estimateReach(communities: Array<{ miembrosEstimados: number }>): {
  totalMiembros: number;
  comunidades: number;
  min: number;
  max: number;
} {
  const totalMiembros = communities.reduce((acc, c) => acc + (c.miembrosEstimados || 0), 0);
  return {
    totalMiembros,
    comunidades: communities.length,
    min: Math.round(totalMiembros * 0.15),
    max: Math.round(totalMiembros * 0.35),
  };
}

export interface AlcanceReal {
  total: number | null;
  porRed: Array<{ red: string; seguidores: number }>;
  medidoEn: string | null;
  /** Alcance REAL por publicacion: lo que los posts difundidos por la
   * Red alcanzaron de verdad, medido post a post en post_metrics. */
  porPublicacion: {
    postsMedidos: number;
    alcancePromedio: number | null;
    alcanceMediana: number | null;
    vistasPromedio: number | null;
  };
}

let alcanceRealCache: { at: number; value: AlcanceReal } | null = null;

/**
 * [ALCANCE REAL — 2026-11-29] La medicion sale de las redes mismas:
 * los seguidores REALES de las cuentas oficiales, que los colectores
 * de Metricas ya traen de cada API (Facebook followers_count,
 * Instagram followers_count, TikTok follower_count, YouTube
 * subscriberCount) y guardan en account_snapshots. Nada del banco de
 * comunidades sembrado a mano: ese banco es un MAPA de donde esta la
 * gente, no una audiencia medible, y usarlo como «alcance» era poner
 * numeros por poner (veredicto de Luis, 2026-11-29). Sin snapshots
 * todavia, total = null y la pantalla lo dice: aun sin medicion.
 */
export async function getAlcanceRealRed(): Promise<AlcanceReal> {
  if (alcanceRealCache && Date.now() - alcanceRealCache.at < 5 * 60 * 1000) {
    return alcanceRealCache.value;
  }
  const sinMedir = { postsMedidos: 0, alcancePromedio: null, alcanceMediana: null, vistasPromedio: null };
  let value: AlcanceReal = { total: null, porRed: [], medidoEn: null, porPublicacion: sinMedir };
  try {
    const oficiales = await listOfficialOAuthChannels();
    const ownerIds = [...new Set(oficiales.map((o) => o.userId))];
    if (ownerIds.length) {
      const snaps = await getDb()
        .select()
        .from(schema.accountSnapshots)
        .where(inArray(schema.accountSnapshots.userId, ownerIds))
        .orderBy(asc(schema.accountSnapshots.fecha));
      const latest = new Map<string, { seguidores: number; fecha: string }>();
      for (const sn of snaps) {
        latest.set(sn.red, { seguidores: sn.seguidores, fecha: String(sn.fecha) });
      }
      const porRed = [...latest.entries()].map(([red, v]) => ({ red, seguidores: v.seguidores }));
      if (porRed.length) {
        value = {
          total: porRed.reduce((acc, r) => acc + r.seguidores, 0),
          porRed,
          medidoEn: porRed.length
            ? [...latest.values()].map((v) => v.fecha).sort().slice(-1)[0]!
            : null,
          porPublicacion: sinMedir,
        };
      }
    }
    // Alcance por publicacion, medido post a post (todas las redes
    // sumadas por post): promedio y mediana reales, con su n.
    try {
      const rows = await getDb()
        .select({
          postId: schema.postMetrics.postId,
          alcance: schema.postMetrics.alcance,
          vistas: schema.postMetrics.vistas,
        })
        .from(schema.postMetrics);
      const porPost = new Map<string, { alcance: number; vistas: number; medido: boolean }>();
      for (const r of rows) {
        const cur = porPost.get(r.postId) ?? { alcance: 0, vistas: 0, medido: false };
        if (r.alcance !== null && r.alcance !== undefined) {
          cur.alcance += r.alcance;
          cur.medido = true;
        }
        cur.vistas += r.vistas ?? 0;
        porPost.set(r.postId, cur);
      }
      const medidos = [...porPost.values()].filter((v) => v.medido);
      if (medidos.length) {
        const alcances = medidos.map((v) => v.alcance).sort((a, b) => a - b);
        const prom = Math.round(alcances.reduce((a, b) => a + b, 0) / alcances.length);
        const med =
          alcances.length % 2 === 1
            ? alcances[(alcances.length - 1) / 2]!
            : Math.round((alcances[alcances.length / 2 - 1]! + alcances[alcances.length / 2]!) / 2);
        value.porPublicacion = {
          postsMedidos: medidos.length,
          alcancePromedio: prom,
          alcanceMediana: med,
          vistasPromedio: Math.round(medidos.reduce((a, v) => a + v.vistas, 0) / medidos.length),
        };
      }
    } catch {
      /* porPublicacion queda sin medir */
    }
  } catch {
    value = { total: null, porRed: [], medidoEn: null, porPublicacion: sinMedir };
  }
  alcanceRealCache = { at: Date.now(), value };
  return value;
}

async function reachFor(nicho: NichoKey, nivel: NivelAlcance, ciudad: string, estado: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.brainCommunities)
    .where(eq(schema.brainCommunities.activo, true));
  const delNicho = nicho === "general" ? rows : rows.filter((r) => r.nicheId === nicho);
  return estimateReach(filterCommunitiesByNivel(delNicho, nivel, ciudad, estado));
}

/* ------------------------------------------------------------------ */
/* Canales oficiales                                                   */
/* ------------------------------------------------------------------ */

export interface PlannerChannel {
  red: Red;
  nombre: string;
}

export async function getPlannerChannels(): Promise<PlannerChannel[]> {
  const channels = await listHubChannels();
  const activas = channels.filter((c) => c.activo && c.estadoConexion === "conectada");
  const seen = new Set<string>();
  const out: PlannerChannel[] = [];
  for (const c of activas) {
    if (seen.has(c.red)) continue;
    seen.add(c.red);
    out.push({ red: c.red as Red, nombre: c.nombre });
  }
  // [REGISTRO UNICO] Lo que el hub no tenga, se lee de las cuentas
  // oficiales OAuth (la misma verdad que muestra Conectar redes).
  const oficiales = await listOfficialOAuthChannels().catch(() => []);
  for (const o of oficiales) {
    if (seen.has(o.red)) continue;
    seen.add(o.red);
    out.push({ red: o.red, nombre: o.nombre });
  }
  return out;
}

function redesForMedia(
  mediaTipo: "imagen" | "video" | "texto",
  channels: PlannerChannel[],
): Red[] {
  // [MOTOR COMPLETO — 2026-11-29] El plan promete lo que el motor
  // si entrega: con imagen, la compartida llega a las cuatro
  // redes (TikTok y YouTube con el video generado de la imagen).
  return channels.filter((c) => redLlegaConMotor(c.red, mediaTipo)).map((c) => c.red);
}

// [REGLA DE FIDELIDAD — 2026-12-10, orden de Luis] Un link que ES
// un video de plataforma no trae el archivo, solo su portada, y
// Publivende no fabrica un video en lugar del real: el plan de
// ese post sale solo en Facebook e Instagram (la portada como
// tarjeta, con el link en el texto) y TikTok/YouTube quedan
// declarados en espera del archivo — si el cliente lo adjunta,
// la fuente ya es video real y llega a las cuatro. El
// distribuidor (expand.ts) aplica la misma regla al publicar,
// para que ningun camino la salte.
function redesFidelidad(redes: Red[], fuente: PlanFuente): Red[] {
  if (!fuente.esVideoPagina) return redes;
  return redes.filter((r) => r === "facebook" || r === "instagram");
}

/* ------------------------------------------------------------------ */
/* Aprendizaje: el mejor horario REAL del usuario (sus métricas)       */
/* ------------------------------------------------------------------ */

export interface Aprendizaje {
  dias: number[]; // 0 = lunes … 6 = domingo
  hora: number; // hora local
  aprendido: boolean;
  resumen: string | null;
}

const DIA_NOMBRES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];

export function diaNombre(dia: number): string {
  return DIA_NOMBRES[((dia % 7) + 7) % 7];
}

export async function bestSchedule(userId: string, tzOffsetMin: number): Promise<Aprendizaje> {
  const fallback: Aprendizaje = { dias: [0, 2, 4], hora: 10, aprendido: false, resumen: null };
  const db = getDb();
  const desde = new Date(Date.now() - 120 * DAY_MS);
  const posts = await db
    .select({ id: schema.posts.id, fechaPublicacion: schema.posts.fechaPublicacion })
    .from(schema.posts)
    .where(
      and(
        eq(schema.posts.userId, userId),
        eq(schema.posts.estado, "publicado"),
        gte(schema.posts.fechaPublicacion, desde),
      ),
    )
    .orderBy(desc(schema.posts.fechaPublicacion))
    .limit(80);
  const conFecha = posts.filter((p) => p.fechaPublicacion);
  if (conFecha.length < 3) return fallback;

  const metrics = await db
    .select()
    .from(schema.postMetrics)
    .where(
      inArray(
        schema.postMetrics.postId,
        conFecha.map((p) => p.id),
      ),
    );
  const scorePorPost = new Map<string, number>();
  for (const m of metrics) {
    const score = (m.alcance ?? m.vistas ?? 0) + (m.likes + m.comentarios) * 15;
    scorePorPost.set(m.postId, (scorePorPost.get(m.postId) ?? 0) + score);
  }
  if (!scorePorPost.size) return fallback;

  const porDia = new Map<number, { total: number; n: number }>();
  const porHora = new Map<number, { total: number; n: number }>();
  for (const p of conFecha) {
    const score = scorePorPost.get(p.id);
    if (score === undefined) continue;
    const wall = new Date(p.fechaPublicacion!.getTime() - tzOffsetMin * 60000);
    const dia = (wall.getUTCDay() + 6) % 7;
    const hora = Math.min(21, Math.max(8, wall.getUTCHours()));
    const d = porDia.get(dia) ?? { total: 0, n: 0 };
    d.total += score;
    d.n += 1;
    porDia.set(dia, d);
    const h = porHora.get(hora) ?? { total: 0, n: 0 };
    h.total += score;
    h.n += 1;
    porHora.set(hora, h);
  }
  if (!porDia.size) return fallback;

  // En orden de puntaje (mejor día primero): slotInstants toma los 3
  // primeros disponibles en ese orden de preferencia.
  const dias = [...porDia.entries()]
    .sort((a, b) => b[1].total / b[1].n - a[1].total / a[1].n)
    .slice(0, 3)
    .map(([d]) => d);
  const hora = [...porHora.entries()].sort((a, b) => b[1].total / b[1].n - a[1].total / a[1].n)[0][0];
  return {
    dias,
    hora,
    aprendido: true,
    resumen: `Aprendí de tus publicaciones: tu audiencia responde mejor los ${dias
      .map(diaNombre)
      .join(", ")} cerca de las ${hora}:00 — las semanas nuevas salen en ese horario.`,
  };
}

/* ------------------------------------------------------------------ */
/* Construcción de una semana                                          */
/* ------------------------------------------------------------------ */

/**
 * [IMPULSO VIRAL — 2026-11-29] Garantía determinista: salga de la IA o
 * de la plantilla, NINGUNA publicación se entrega con menos de 3
 * hashtags — si el texto trae pocos, se cierra con el bloque del nicho.
 */
export function conHashtags(copy: string, nicho: NichoKey): string {
  const actuales = (copy.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
  if (actuales >= 3) return copy;
  return `${copy.trim()}\n\n${nicheHashtags(nicho).join(" ")}`;
}

/**
 * [REESCRITURA — 2026-11-29] El error a corregir (visto en vivo): la
 * plantilla volcaba el texto COMPLETO del post original en cada slot —
 * tres copias casi iguales y cero mejora. Esto extrae los datos duros
 * del original (precio, WhatsApp, condiciones con ✔) y recompone una
 * publicación corta y estructurada, distinta según el índice del slot.
 */
export function resumenEstructurado(texto: string): {
  nucleo: string;
  precio?: string;
  whatsapp?: string;
  condiciones: string[];
} {
  const limpio = texto.replace(/\s+/g, " ").trim();
  const precio = limpio.match(/\$\s?[\d.,]+\s?(MXN|pesos)?/i)?.[0]?.trim();
  const whatsapp = limpio.match(/(?:\+?52[\s-]?)?\d{3}[\s-]\d{3}[\s-]\d{4}/)?.[0]?.trim();
  const condiciones = [...limpio.matchAll(/[✔✓]\s?([^✔✓\n]{2,40})/g)]
    .map((m) => {
      let c = m[1].replace(/^\uFE0F?\s*/, "").split(/\s{2,}|(?<=[a-záéíóúñ])\.\s/i)[0].trim();
      if (c.length > 30) c = c.slice(0, 30).replace(/\s+\S*$/, "").trim();
      // La última condición suele sangrar hacia la frase siguiente («Sin
      // 3D No es una promo…»): si la 4ª palabra empieza en mayúscula, ahí
      // arrancaba otra oración — se corta en 3 palabras.
      const palabras = c.split(/\s+/);
      const arranques = ["No", "Es", "Son", "Para", "Agenda", "Envíanos", "Aprovecha", "Ven", "Haz", "Pide", "Llama", "Reserva"];
      const corte = palabras.findIndex((w, i) => i >= 2 && arranques.includes(w));
      if (corte > 0) c = palabras.slice(0, corte).join(" ");
      return c.replace(/[\.·]+$/, "");
    })
    .filter((c) => c.length >= 2)
    .slice(0, 3);
  const sinHashtags = limpio.replace(/#[\p{L}\p{N}_]+/gu, "").trim();
  const frases = sinHashtags.split(/(?<=[.!?])\s+/).filter((f) => f.length > 12);
  let nucleo = (frases[0] ?? sinHashtags).replace(/^[\p{Extended_Pictographic}\s]+/u, "").trim();
  if (frases[1] && nucleo.length < 90) nucleo = `${nucleo} ${frases[1].trim()}`;
  if (nucleo.length > 200) nucleo = `${nucleo.slice(0, 197).trim()}…`;
  return { nucleo, precio, whatsapp, condiciones };
}

export function copyEstructurado(opts: {
  fuente: PlanFuente;
  indice: number;
  hashtags: string;
}): string {
  const r = resumenEstructurado(opts.fuente.texto || opts.fuente.titulo || "");
  const datos: string[] = [];
  if (r.precio) datos.push(`✨ Precio especial: ${r.precio}`);
  if (r.condiciones.length) datos.push(r.condiciones.map((c) => `✔️ ${c}`).join("\n"));
  if (r.whatsapp) datos.push(`📲 Agenda por WhatsApp: ${r.whatsapp}`);
  const datosTxt = datos.length ? `\n\n${datos.join("\n")}` : "";
  const cta = "\n\n💬 Comenta, comparte o escríbenos y te atendemos hoy.";
  const link = `\n\n👉 ${opts.fuente.url ?? ""}`;
  const variantes = [
    `🔥 ${r.nucleo}${datosTxt}${cta}${link}\n\n${opts.hashtags}`,
    `¿Todavía no lo conoces? 😱\n\n${r.nucleo}${datosTxt}${cta}${link}\n\n${opts.hashtags}`,
    `Guárdalo porque lo vas a querer: ${r.nucleo}${datosTxt}${cta}${link}\n\n${opts.hashtags}`,
  ];
  return variantes[opts.indice % variantes.length];
}

export async function buildCopy(opts: {
  fuente: PlanFuente;
  nicho: NichoKey;
  fecha: Date;
  indice: number;
  cuenta: string;
  negocio?: string;
  redPrincipal: Red;
  casa: boolean;
  /** [BUCLE QUE APRENDE] Evidencia medida de la cuenta, al redactor. */
  aprendizajeBloque?: string | null;
}): Promise<{ copy: string; fuente: "ia" | "reglas" }> {
  const { fuente, nicho, fecha, indice, cuenta, redPrincipal, casa } = opts;
  const pilar = pillarForIndex(indice);
  const hashtags = nicheHashtags(nicho).join(" ");
  let tema = "";
  if (fuente.tipo === "link") {
    const base = (fuente.titulo || fuente.texto || "esta publicación").slice(0, 160);
    tema = `Difundir esta publicación de ${nicheNombre(nicho)}: «${base}». Enfoque de este post: ${pilar}`;
  } else if (fuente.tipo === "tema") {
    tema = `${fuente.tema ?? ""}. Enfoque de este post: ${pilar}`;
  } else {
    tema = `${buildAiTema(nicho, fecha)} (Enfoque de este post: ${pilar})`;
  }

  if (isRealAIEnabled()) {
    try {
      // Cliente = DIFUSIÓN viral de su publicación; casa = contenido del hub.
      const aiCopy =
        !casa && fuente.tipo !== "libre"
          ? await generateDifusionPostOpenAI({
              negocio: opts.negocio || fuente.negocio || nicheNombre(nicho),
              nicho: nicheNombre(nicho),
              textoBase: fuente.tipo === "link" ? (fuente.texto || fuente.titulo || "") : (fuente.tema ?? ""),
              titulo: fuente.tipo === "link" ? (fuente.titulo ?? "") : "",
              mediaTipo: fuente.mediaTipo ?? "",
              red: redPrincipal,
              pilar,
              indice,
              aprendizaje: opts.aprendizajeBloque ?? undefined,
            })
          : await generateHubPostOpenAI({
              cuenta,
              red: redPrincipal,
              nichos: [nicheNombre(nicho)],
              tema,
            });
      if (aiCopy.trim().length >= 40) {
        let copy = aiCopy.trim();
        if (fuente.tipo === "link" && fuente.url) copy = `${copy}\n\n👉 ${fuente.url}`;
        else if (casa) copy = `${copy}\n\n${invitationSuffix(nicho)}`;
        return { copy: conHashtags(copy, nicho), fuente: "ia" };
      }
    } catch (err) {
      console.error("[planner] IA falló, se usa plantilla:", err);
    }
  }

  // Plantillas (fuente «reglas», declarada): reescritura estructurada,
  // jamás el volcado completo del post original.
  if (fuente.tipo === "link") {
    return { copy: copyEstructurado({ fuente, indice, hashtags }), fuente: "reglas" };
  }
  if (casa) return { copy: buildTemplateCopy({ nicho, date: fecha }), fuente: "reglas" };
  const consejo = CONSEJO_POR_NICHO[nicho] ?? CONSEJO_POR_NICHO.general;
  const temaCorto = fuente.tipo === "tema" ? (fuente.tema ?? "").trim() : buildAiTema(nicho, fecha);
  return {
    copy: conHashtags(
      `${temaCorto.charAt(0).toUpperCase() + temaCorto.slice(1)}\n\n💡 ${consejo.charAt(0).toUpperCase() + consejo.slice(1)}.\n\n${hashtags}`,
      nicho,
    ),
    fuente: "reglas",
  };
}

/** La primera frase de un texto: el titular natural de la tarjeta. */
export function primeraFrase(texto: string): string {
  const limpio = texto.replace(/\s+/g, " ").trim();
  const corte = limpio.search(/[.!?]\s/);
  if (corte >= 30) return limpio.slice(0, corte + 1);
  if (limpio.length <= 170) return limpio;
  const recorte = limpio.slice(0, 170);
  const ultimoEspacio = recorte.lastIndexOf(" ");
  return ultimoEspacio > 60 ? recorte.slice(0, ultimoEspacio) : recorte;
}

/**
 * [MEDIOS PROPIOS — 2026-11-29, raiz corregida 2026-12-07] Si la
 * fuente no trae imagen ni video, la casa CREA la imagen del post:
 * la tarjeta de diseno de PubliVende (card-image.ts) con el consejo
 * o el titular como texto principal. Antes la imagen se pedia a
 * ME AI, pero esa cuenta no tiene NINGUN modelo de imagen (sonda
 * del 2026-12-07: «403 This token has no access to model
 * gpt-image-1») y el catch vacio original lo escondia: todos los
 * posts sin material salian solo texto y solo en Facebook. La
 * tarjeta es motor propio: sin proveedor, sin costo por imagen.
 * Si la composicion falla, la causa se DECLARA en errorImagen.
 */
export async function asegurarImagen(opts: {
  userId?: string;
  fuente: PlanFuente;
  nicho: NichoKey;
  negocio?: string;
  casa: boolean;
  /** Titular exacto de la tarjeta (la casa lo pasa desde su copy). */
  titular?: string;
  /** Etiqueta de la pastilla (la casa la arma segun el pilar). */
  etiqueta?: string;
}): Promise<{ fuente: PlanFuente; generada: boolean; errorImagen?: string }> {
  const { fuente } = opts;
  if (fuente.imagen || fuente.video || !opts.userId) {
    return { fuente, generada: false };
  }
  try {
    const titular =
      opts.titular ??
      fuente.titulo ??
      (fuente.texto ? primeraFrase(fuente.texto) : undefined) ??
      (fuente.tipo === "tema" ? (fuente.tema ?? undefined) : undefined) ??
      `Consejo del día · ${nicheNombre(opts.nicho)}`;
    const img = await generateCardImage({
      nicho: nicheNombre(opts.nicho),
      etiqueta: opts.etiqueta,
      titular,
      bajada: opts.casa
        ? [
            "La casa que difunde tu negocio",
            "en Facebook, Instagram, TikTok y YouTube",
          ]
        : [
            opts.negocio ?? "El negocio",
            "Difundido por PubliVende en las 4 redes",
          ],
    });
    const publicUrl = await stageDataUrlMedia(
      opts.userId,
      `data:image/png;base64,${img.b64}`,
    );
    if (!publicUrl) {
      return {
        fuente,
        generada: false,
        errorImagen: "La tarjeta se genero pero el hospedaje no devolvio una URL publica.",
      };
    }
    return { fuente: { ...fuente, imagen: publicUrl, mediaTipo: "imagen" }, generada: true };
  } catch (e) {
    // [IMAGEN DECLARADA — 2026-12-07] La causa viaja al que llamo
    // y se declara; jamas silencio (asi se escondio el fallo
    // original de la imagen durante dias).
    return {
      fuente,
      generada: false,
      errorImagen: e instanceof Error ? e.message.slice(0, 200) : "Error desconocido generando la imagen.",
    };
  }
}

/** «Hoy» es hoy: un único post hoy, a la siguiente hora en punto +1. */
export function instanteHoy(now: Date, tzOffsetMin: number): Date | undefined {
  const local = new Date(now.getTime() + tzOffsetMin * 60000);
  const candidata = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    local.getUTCHours() + 2,
    0,
    0,
  );
  const cand = new Date(candidata - tzOffsetMin * 60000);
  const candLocal = new Date(cand.getTime() + tzOffsetMin * 60000);
  if (candLocal.getUTCDate() !== local.getUTCDate()) return undefined;
  if (cand.getTime() <= now.getTime()) return undefined;
  return cand;
}

/**
 * [DETECCION REAL — 2026-11-29] El giro de una fuente se detecta en
 * dos pisos y se DECLARA de cual salio: (1) palabras clave de su
 * publicacion; (2) si no hay senal, la IA clasifica semanticamente
 * (entiende «Cool-ichis» = comida sinaloense). Si ninguno lo ubica,
 * queda «general» honesto — JAMAS el giro del perfil del usuario
 * para un link ajeno, que era el veneno que tatuaba todo.
 */
export async function detectarNicho(
  fuente: PlanFuente,
  nichoDefecto: NichoKey,
): Promise<{ nicho: NichoKey; via: string }> {
  if (fuente.tipo === "link") {
    const det = inferNichoFromText(
      `${fuente.negocio ?? ""} ${fuente.titulo ?? ""} ${fuente.texto ?? ""}`,
    );
    if (det !== "general") return { nicho: det, via: "las palabras de su publicacion" };
    if (isRealAIEnabled()) {
      try {
        const key = await classifyNicheOpenAI({
          negocio: fuente.negocio || fuente.titulo || "",
          texto: fuente.texto || fuente.titulo || "",
          opciones: NICHO_CATALOG.map((n) => ({ key: n.id, nombre: n.nombre })),
        });
        if (key && key !== "general") {
          return { nicho: key as NichoKey, via: "el analisis de la IA" };
        }
      } catch {
        /* sin IA disponible: general honesto */
      }
    }
    return { nicho: "general", via: "sin senal suficiente en su publicacion" };
  }
  if (fuente.tipo === "tema") {
    const inferred = inferNichoFromText(fuente.tema ?? "");
    return inferred !== "general"
      ? { nicho: inferred, via: "las palabras del tema" }
      : { nicho: nichoDefecto, via: "el giro de tu negocio registrado" };
  }
  return { nicho: nichoDefecto, via: "el giro de tu negocio registrado" };
}

export async function buildWeek(opts: {
  fuente: PlanFuente;
  negocio?: string;
  semana: number;
  nivel: NivelAlcance;
  now: Date;
  tzOffsetMin: number;
  ciudad: string;
  estado: string;
  nichoDefecto: NichoKey;
  channels: PlannerChannel[];
  aprendizaje: Aprendizaje;
  aprendizajeContenido?: AprendizajeContenido | null;
  casa: boolean;
  userId?: string;
  instanteUnico?: Date;
  redesElegidas?: Red[];
}): Promise<PlanWeek> {
  const { semana, nivel, now, tzOffsetMin, channels, aprendizaje, casa } = opts;
  let fuente = opts.fuente;
  const detec = await detectarNicho(fuente, opts.nichoDefecto);
  const nicho: NichoKey = detec.nicho;
  const detecto = `${nicheNombre(nicho)} — detectado por ${detec.via}`;

  // Sin imagen ni video, la IA genera la imagen del post (marca + nicho).
  let imagenGenerada = false;
  if (!fuente.imagen && !fuente.video) {
    const aseg = await asegurarImagen({
      userId: opts.userId,
      fuente,
      nicho,
      negocio: opts.negocio,
      casa,
    });
    fuente = aseg.fuente;
    imagenGenerada = aseg.generada;
  }

  const mediaTipo: "imagen" | "video" | "texto" =
    fuente.tipo === "link"
      ? (fuente.mediaTipo ?? "texto")
      : fuente.imagen
        ? "imagen"
        : "texto";
  let redes = redesForMedia(mediaTipo, channels);
  // [SELECCION DE REDES] El usuario manda: si eligio redes, la semana
  // sale solo en esas (de las que el medio y la conexion permiten).
  if (opts.redesElegidas?.length) {
    const filtradas = redes.filter((r) => opts.redesElegidas!.includes(r));
    if (filtradas.length) redes = filtradas;
  }
  // [REGLA DE FIDELIDAD — 2026-12-10] Video de plataforma: el
  // plan solo programa Facebook e Instagram; TikTok y YouTube
  // quedan en espera del archivo real, declarado en la nota.
  redes = redesFidelidad(redes, fuente);
  // [ALCANCE REAL] La semana ya no hereda el «potencial» del banco
  // sembrado: su alcance es el de la Red oficial medida de las APIs.
  const real = await getAlcanceRealRed();
  const alcance = { min: real.total ?? 0, max: real.total ?? 0, comunidades: 0 };

  const ranges = weekRanges(now, tzOffsetMin);
  const range = ranges[semana - 1];
  const instants = opts.instanteUnico
    ? [opts.instanteUnico]
    : slotInstants(range, now, tzOffsetMin, aprendizaje.dias, aprendizaje.hora);
  const cuentaPrincipal = channels.find((c) => c.red === redes[0])?.nombre ?? "PubliVende";

  // [LATENCIA — 2026-12-01] Los copies de los slots son independientes
  // entre si (misma fuente y nicho; difieren en fecha y pilar): se piden
  // TODOS a la vez y se reensamblan en orden por indice. Antes iban en
  // fila con await dentro del for: hasta 3 llamadas a la IA en serie
  // sumaban minutos al plan (Luis midio 86 s+ en vivo). La salida —
  // slots, textos y orden — es identica a la de antes.
  const construidos = await Promise.all(
    instants.map((fecha, i) =>
      buildCopy({
        fuente,
        nicho,
        fecha,
        indice: i,
        cuenta: cuentaPrincipal,
        negocio: opts.negocio,
        redPrincipal: redes[0] ?? "facebook",
        casa,
        aprendizajeBloque: opts.aprendizajeContenido?.bloque ?? null,
      }),
    ),
  );
  const slots: PlanSlot[] = construidos.map((built, i) => ({
    fecha: instants[i].toISOString(),
    copy: built.copy,
    redes,
    fuente: built.fuente,
  }));

  let nota: string | undefined;
  if (imagenGenerada) {
    nota = "Generé la imagen de esta semana con IA (enfoque de marca): sale en las cuatro redes — Facebook e Instagram con la imagen, y TikTok y YouTube con el video que genero de esa misma imagen.";
  } else if (mediaTipo === "texto") {
    nota =
      "Sin imagen ni video, esta semana sale solo en Facebook. Adjunta tu imagen con el clip del chat y sale en las cuatro redes: en TikTok y YouTube como el video que genero de tu imagen.";
  } else if (mediaTipo === "imagen" && fuente.esVideoPagina) {
    nota = "Es un link de video: su plataforma no entrega el archivo a ninguna app, solo su portada — y Publivende no fabrica un video en lugar del real. Sale en Facebook e Instagram con su portada como tarjeta y el link original en el texto; TikTok y YouTube quedan en espera del archivo. Si el video es tuyo, adjunta el archivo con el clip del chat y sale el video real, con su audio, en las cuatro redes.";
  } else if (mediaTipo === "imagen") {
    nota = "Con imagen sale en las cuatro redes: Facebook e Instagram con tu imagen, y TikTok y YouTube con el video que genero de esa misma imagen.";
  }
  if (!slots.length) {
    nota = "Esta semana ya no tiene días disponibles por delante; mueve el contenido a la siguiente semana.";
  }

  return {
    semana,
    fuente,
    redesElegidas: opts.redesElegidas,
    nicho,
    nivel,
    alcanceMin: alcance.min,
    alcanceMax: alcance.max,
    comunidades: alcance.comunidades,
    slots,
    nota,
    detecto,
  };
}

/* ------------------------------------------------------------------ */
/* Conversación: aplicar un mensaje al borrador                        */
/* ------------------------------------------------------------------ */

function limpiarTema(mensaje: string, url?: string): string {
  let t = mensaje;
  if (url) t = t.replace(url, " ");
  t = t.replace(/semana\s*[1-4]/gi, " ");
  t = t.replace(
    /\b(este|esta|el|la|link|enlace|quiero|pon|ponlo|programa|programalo|programala|para|en|de|la|el)\b/gi,
    " ",
  );
  return t.replace(/\s+/g, " ").trim();
}

/**
 * [CABINA IA — 2026-11-29] La IA SIEMPRE informa al usuario de qué le
 * alcanza con su plan: cuántas compartidas le quedan, cuánto usa el plan
 * en armado, y si no alcanza, la invitación a recargar o cambiar de plan.
 */
export async function lineaCuota(user: DbUser, draft: PlanDraft, casa: boolean): Promise<string> {
  if (casa) return "Modo casa: las publicaciones de la casa no consumen cuota.";
  const quota = await boostQuota(user);
  const plan = user.plan ?? "free";
  const totalPlan = draft.semanas.reduce((acc, w) => acc + w.slots.length, 0);
  if (quota.limite === null) {
    return `Tu plan ${plan} no tiene límite de compartidas: publica tranquilo.`;
  }
  const restantes = Math.max(0, quota.limite - quota.usados);
  if (totalPlan > restantes) {
    return (
      `Ojo con tu saldo: tu plan ${plan} tiene ${restantes} compartida(s) disponible(s) y el plan lleva ${totalPlan} posts — ` +
      `te alcanza para los primeros ${restantes}. Para el mes completo, recarga saldo o cámbiate de plan en «Mi Plan & Saldo».`
    );
  }
  if (totalPlan > 0) {
    return `Con tu plan ${plan} te quedan ${restantes} compartidas y el plan usa ${totalPlan}: te alcanza completo y te sobran ${restantes - totalPlan}.`;
  }
  return `Con tu plan ${plan} tienes ${restantes} compartida(s) disponible(s): dime qué difundimos.`;
}

/**
 * [CABINA IA — 2026-11-29] Prepara una publicación inmediata desde el
 * chat («publícalo ya»): mismo generador de textos y mismas redes por
 * tipo de medio que usa el plan semanal — una sola maquinaria.
 */
export async function preparePublishNow(opts: {
  user: DbUser;
  fuente: PlanFuente;
  casa: boolean;
  tzOffsetMin: number;
  now: Date;
  nichoDefecto: NichoKey;
  /** El texto que Luis YA aprobo en el plan de accion: sale ese,
   * no uno regenerado. */
  copyPrevio?: string;
  aprendizajeContenido?: AprendizajeContenido | null;
}): Promise<{
  copy: string;
  redes: Red[];
  nicho: NichoKey;
  mediaTipo: "imagen" | "video" | "texto";
  semana: number;
  copyFuente: "ia" | "reglas";
}> {
  const { fuente, casa, now, tzOffsetMin } = opts;
  const channels = await getPlannerChannels();
  let nicho: NichoKey;
  if (fuente.tipo === "link") {
    nicho = inferNichoFromText(`${fuente.titulo ?? ""} ${fuente.texto ?? ""}`);
  } else if (fuente.tipo === "tema") {
    const inferred = inferNichoFromText(fuente.tema ?? "");
    nicho = inferred !== "general" ? inferred : opts.nichoDefecto;
  } else {
    nicho = opts.nichoDefecto;
  }
  const fuenteConImagen = (
    await asegurarImagen({
      userId: opts.user.id,
      fuente,
      nicho,
      negocio: opts.user.nombreNegocio ?? undefined,
      casa,
    })
  ).fuente;
  const mediaTipo: "imagen" | "video" | "texto" =
    fuenteConImagen.tipo === "link"
      ? (fuenteConImagen.mediaTipo ?? "texto")
      : fuenteConImagen.imagen
        ? "imagen"
        : "texto";
  const redes = redesFidelidad(redesForMedia(mediaTipo, channels), fuenteConImagen);
  const cuentaPrincipal = channels.find((c) => c.red === redes[0])?.nombre ?? "PubliVende";
  const built = await buildCopy({
    fuente: fuenteConImagen,
    nicho,
    fecha: now,
    indice: 0,
    cuenta: cuentaPrincipal,
    negocio: opts.user.nombreNegocio || undefined,
    redPrincipal: redes[0] ?? "facebook",
    casa,
    aprendizajeBloque: opts.aprendizajeContenido?.bloque ?? null,
  });
  const ranges = weekRanges(now, tzOffsetMin);
  const idx = ranges.findIndex((r) => now >= r.inicio && now <= r.fin);
  return {
    copy: opts.copyPrevio ?? built.copy,
    redes,
    nicho,
    mediaTipo,
    semana: idx >= 0 ? idx + 1 : 1,
    copyFuente: built.fuente,
  };
}

/**
 * [NIVEL DE ALCANCE — 2026-11-29] El selector de nivel (local, estatal,
 * nacional, global) que la Cabina manual tenia y la Cabina IA perdio.
 * Aplicarlo deja el nivel puesto en todo el plan: es el alcance de
 * DISTRIBUCION con el que programPlan publica (ciudad, estado, pais
 * o mundo). No regenera textos, no mueve fechas y ya NO recalcula
 * cifras del banco: la audiencia real es la de la Red oficial,
 * medida de las cuentas (getAlcanceRealRed).
 */
export async function aplicarNivel(opts: {
  user: DbUser;
  draft: PlanDraft;
  nivel: NivelAlcance;
}): Promise<PlanDraft> {
  const draft: PlanDraft = JSON.parse(JSON.stringify(opts.draft)) as PlanDraft;
  for (const w of draft.semanas) {
    w.nivel = opts.nivel;
    if (w.fuente) {
      // El nivel es el alcance de DISTRIBUCION (ciudad/estado/pais/
      // mundo) con el que se publica; la audiencia real es la de la
      // Red oficial y no cambia con el nivel: no se recalcula nada.
      w.comunidades = 0;
    }
  }
  return draft;
}


/** El PLAN DE ACCION en palabras: analisis, propuesta con sus
 * dias/horas y el POR QUE de ese horario, textos a la vista en la
 * tarjeta. Nada de esto programa ni publica todavia. */
export function planTexto(p: PlanPropuesta, tzOffsetMin: number, encabezado: string): string {
  const w = p.semanaPlan;
  const f = p.fuente;
  const medio = f.video
    ? "video real (el archivo si llego en la captacion)"
    : f.mediaTipo === "video" || f.esVideoPagina
      ? "un VIDEO de plataforma: la plataforma no entrega su archivo a ninguna app, solo su portada — y Publivende no fabrica un video en su lugar: Facebook e Instagram salen con la portada como tarjeta y el link original en el texto, y TikTok y YouTube quedan en espera del archivo real; para difundir el video real con su audio, adjunta el archivo con el clip del chat"
      : f.imagen || f.mediaTipo === "imagen"
        ? "imagen"
        : "solo texto";
  // [ANALISIS REAL — 2026-11-30] El plan NOMBARA el contenido
  // (su titulo) y DECLARA cuando el link trajo poco texto: la
  // IA trabaja con lo que el link trae, sin inventar; si falta
  // contexto, lo pide en vez de rellenar con texto generico.
  const contenidoTxt =
    f.tipo === "link" && f.titulo ? ` Contenido: «${f.titulo.slice(0, 140)}».` : "";
  const pocoTexto =
    f.tipo === "link" && (f.texto ?? "").trim().length < 80
      ? " OJO: este link trajo poco texto (casi solo el titulo), asi que los textos se escriben SOLO desde el titulo y el negocio, sin inventar datos. Si me pegas aqui de que trata el contenido (o el texto de la publicacion), los reescribo con eso y quedan mucho mas fuertes."
      : "";
  const analisis =
    f.tipo === "link"
      ? `Analice tu link: es de ${f.negocio || "un negocio"} — giro ${w.detecto ?? nicheNombre(w.nicho)}. Medio: ${medio}.${contenidoTxt}${pocoTexto}`
      : `Tema: ${f.tema || "libre"} — giro ${w.detecto ?? nicheNombre(w.nicho)}. Medio: ${medio}.`;
  const fechas = w.slots
    .map((s) => {
      const wall = new Date(new Date(s.fecha).getTime() - tzOffsetMin * 60000);
      return `${diaNombre((wall.getUTCDay() + 6) % 7)} ${wall.getUTCDate()} a las ${wall.getUTCHours()}:00`;
    })
    .join(", ");
  const porque =
    p.origenHorario === "tuyo"
      ? "Los dias y la hora los pusiste TU."
      : p.origenHorario === "historial"
        ? "Dias y hora salen de TU historial medido: son los dias en que tus publicaciones pasadas mejor respondieron."
        : "Dias y hora de la PLANTILLA inicial (lunes, miercoles y viernes): aun no hay historial medido suficiente para aprender de el. Dime otros y los cambio.";
  const alcanceTxt =
    w.alcanceMax > 0
      ? `Audiencia real: la Red oficial tiene ${formatAlcance(w.alcanceMax)} seguidores medidos (tarjeta de contabilidad).`
      : "La Red oficial aun no tiene medicion de seguidores.";
  const redes = (w.slots[0]?.redes ?? []).join(", ") || "ninguna red disponible";
  const accion = p.publicarAhora ? "publicarlo AHORA" : `programarlo en la semana ${p.semana}`;
  // [BUCLE QUE APRENDE — 2026-11-30] El plan DECLARA lo que la
  // cuenta ya aprendio de sus publicaciones medidas (si hay datos;
  // sin datos, no se menciona: no se inventa aprendizaje).
  const aprendizajeTxt = p.aprendizajeContenido
    ? `Aprendizaje de tu cuenta: ${p.aprendizajeContenido} `
    : "";
  return (
    `${encabezado} ${analisis} ` +
    `Plan: ${accion} — sale ${fechas} en ${redes}, a nivel ${p.nivel}. ${porque} ${aprendizajeTxt}${alcanceTxt} ` +
    `El primer texto dice: «${(w.slots[0]?.copy ?? "").slice(0, 220)}» — los ${w.slots.length} textos completos estan en la tarjeta del plan, abajo. ` +
    (w.nota ? `${w.nota} ` : "") +
    `NADA se ha ${p.publicarAhora ? "publicado" : "programado"} todavia. Di «si» y se ${p.publicarAhora ? "publica" : "programa"} tal cual lo ves; ` +
    `corrigelo en el chat («los martes y jueves a las 18:00», «sin tiktok») o di «cancela» y se descarta.`
  );
}

/** [MEDIO ADJUNTO — 2026-12-05] Un solo clasificador para todo
 * medio que llega adjunto al chat: si la URL es un archivo de
 * video, la fuente gana su VIDEO REAL (y sale tal cual en las
 * cuatro redes); si es imagen, va como imagen sin pisar un
 * video que la fuente ya trajera. Antes todo adjunto se
 * etiquetaba «imagen» — un video adjunto habria salido como
 * foto. */
function conMedioAdjunto(fuente: PlanFuente, url: string): PlanFuente {
  if (esUrlArchivoVideo(url)) {
    return { ...fuente, video: url, mediaTipo: "video" };
  }
  return { ...fuente, imagen: url, mediaTipo: fuente.video ? "video" : "imagen" };
}

export async function applyChatMessage(opts: {
  user: DbUser;
  draft: PlanDraft;
  mensaje: string;
  mediaUrl?: string;
  fuenteImportada?: PlanFuente | null;
  tzOffsetMin: number;
  now: Date;
  casa: boolean;
  aprendizaje: Aprendizaje;
  aprendizajeContenido?: AprendizajeContenido | null;
  channels: PlannerChannel[];
  nichoDefecto: NichoKey;
}): Promise<{
  respuesta: string;
  draft: PlanDraft;
  publicarAhora?: PlanFuente;
  /** La respuesta es el plan o su desenlace: va EXACTA, sin que la
   * voz del cerebro la reescriba. */
  respuestaExacta?: boolean;
  /** El texto aprobado en el plan, para publicar ese y no otro. */
  copyAprobado?: string;
}> {
  const { user, mensaje, tzOffsetMin, now, casa, aprendizaje, channels, nichoDefecto } = opts;
  const draft: PlanDraft = JSON.parse(JSON.stringify(opts.draft)) as PlanDraft;
  if (!draft.semanas?.length) Object.assign(draft, emptyDraft());
  const intent = parseChatIntent(mensaje);
  const semanaDe = (n: number) => draft.semanas.find((w) => w.semana === n)!;

  if (intent.quitar && intent.semana) {
    const w = semanaDe(intent.semana);
    w.fuente = null;
    w.slots = [];
    w.nota = undefined;
    const cuotaTxt = await lineaCuota(user, draft, casa);
    return {
      respuesta: `Listo, la semana ${intent.semana} quedó vacía. ¿Qué ponemos ahí? ${cuotaTxt}`,
      draft,
    };
  }

  // [PLAN DE ACCION — ciclo de vida] Hay una propuesta esperando la
  // palabra de Luis y este mensaje NO trae material nuevo: el manda.
  const traeFuenteNueva = !!opts.fuenteImportada || !!intent.url || !!intent.mismo || !!intent.libre || !!opts.mediaUrl;
  if (draft.propuesta && !traeFuenteNueva) {
    const P = draft.propuesta;
    if (intent.cancelarPropuesta) {
      draft.propuesta = null;
      const cuotaTxt = await lineaCuota(user, draft, casa);
      return {
        respuesta: `Plan descartado: no se programo ni se publico nada de ${P.fuente.negocio || "ese material"}. Tu mes queda como estaba. ${cuotaTxt}`,
        draft,
        respuestaExacta: true,
      };
    }
    if (intent.publicarAhora || (intent.aprobar && P.publicarAhora)) {
      const copyAprobado = P.semanaPlan.slots[0]?.copy;
      draft.propuesta = null;
      return {
        respuesta:
          "Aprobado por ti: sale ahora mismo en las cuentas oficiales, con el texto exacto del plan que viste.",
        draft,
        publicarAhora: P.fuente,
        copyAprobado,
        respuestaExacta: true,
      };
    }
    if (intent.aprobar) {
      const idx = draft.semanas.findIndex((w) => w.semana === P.semana);
      if (idx >= 0) draft.semanas[idx] = P.semanaPlan;
      draft.propuesta = null;
      const cuotaTxt = await lineaCuota(user, draft, casa);
      return {
        respuesta:
          `Aprobado y programado: la semana ${P.semana} quedo tal cual la viste en el plan ` +
          `(${P.semanaPlan.slots.length} publicacion(es), giro ${nicheNombre(P.semanaPlan.nicho)}). ` +
          `Cuando quieras, pulsa «Programar plan» y todo sale solo a su hora. ${cuotaTxt}`,
        draft,
        respuestaExacta: true,
      };
    }
    if (intent.horario || intent.redesSolo || intent.redesFuera) {
      const dias = intent.horario?.dias ?? P.dias;
      const hora = intent.horario?.hora ?? P.hora;
      const origen = intent.horario ? ("tuyo" as const) : P.origenHorario;
      let redesElegidas = intent.redesSolo ?? P.redesElegidas;
      if (intent.redesFuera?.length) {
        redesElegidas = (redesElegidas ?? channels.map((c) => c.red)).filter(
          (r) => !intent.redesFuera!.includes(r),
        );
      }
      const built = await buildWeek({
        fuente: P.fuente,
        negocio: P.fuente.negocio || user.nombreNegocio || undefined,
        semana: P.semana,
        nivel: P.nivel,
        now,
        tzOffsetMin,
        ciudad: user.ciudad ?? "",
        estado: "",
        nichoDefecto,
        channels,
        aprendizaje: origen === "tuyo" ? { dias, hora, aprendido: false, resumen: null } : aprendizaje,
        casa,
        userId: user.id,
        redesElegidas,
      });
      if (!built.slots.length) {
        return {
          respuesta: `Con ese cambio la semana ${P.semana} se queda sin dias disponibles (ya pasaron). El plan anterior sigue intacto, esperando tu decision.`,
          draft,
          respuestaExacta: true,
        };
      }
      const P2: PlanPropuesta = { ...P, semanaPlan: built, dias, hora, origenHorario: origen, redesElegidas };
      draft.propuesta = P2;
      return {
        respuesta: planTexto(P2, tzOffsetMin, "Plan corregido — sigue sin programarse nada:"),
        draft,
        respuestaExacta: true,
      };
    }
    if (intent.nivel) {
      const P2: PlanPropuesta = { ...P, nivel: intent.nivel, semanaPlan: { ...P.semanaPlan, nivel: intent.nivel } };
      draft.propuesta = P2;
      return {
        respuesta: planTexto(P2, tzOffsetMin, "Plan corregido — sigue sin programarse nada:"),
        draft,
        respuestaExacta: true,
      };
    }
    if (mensaje.trim().length <= 60) {
      return {
        respuesta:
          `Tienes un plan esperando TU decision (semana ${P.semana}: ${P.fuente.negocio || nicheNombre(P.semanaPlan.nicho)}). ` +
          `Nada se ha programado ni publicado. Di «si» para ${P.publicarAhora ? "publicarlo" : "programarlo"}, ` +
          `dime otros dias y hora («los martes a las 18:00») o redes («sin tiktok») para corregirlo, o «cancela» para descartarlo.`,
        draft,
        respuestaExacta: true,
      };
    }
    // Mensaje largo sin relacion con el plan: sigue el flujo normal
    // y la propuesta nueva reemplaza a esta.
  }

  if (intent.publicarAhora) {
    let fuenteYa: PlanFuente | null = null;
    if (opts.fuenteImportada) fuenteYa = opts.fuenteImportada;
    else if (intent.url) fuenteYa = { tipo: "link", url: intent.url, mediaTipo: "texto" };
    else {
      const previa = [...draft.semanas]
        .filter((w) => w.fuente)
        .sort((a, b) => b.semana - a.semana)[0];
      if (previa?.fuente) fuenteYa = { ...previa.fuente };
    }
    if (!fuenteYa) {
      const cuotaTxt = await lineaCuota(user, draft, casa);
      return {
        respuesta: `Claro que lo publico ya — pero todavía no tengo qué publicar. Pégame el link de tu publicación y lo saco de inmediato. ${cuotaTxt}`,
        draft,
      };
    }
    if (opts.mediaUrl) {
      fuenteYa = conMedioAdjunto(fuenteYa, opts.mediaUrl);
    }
    // [PLAN DE ACCION] Material NUEVO con «publicalo ya»: ni siquiera
    // publicar es inmediato — primero el plan, con su analisis y su
    // texto, y Luis lo aprueba. (Lo ya programado por el SI se
    // publica directo: ya fue aprobado antes.)
    const esMaterialNuevo = !!opts.fuenteImportada || !!intent.url;
    if (esMaterialNuevo) {
      const semanaP = draft.semanas.find((w) => !w.fuente)?.semana ?? 1;
      const built = await buildWeek({
        fuente: fuenteYa,
        negocio: fuenteYa.negocio || user.nombreNegocio || undefined,
        semana: semanaP,
        nivel: semanaDe(semanaP).nivel ?? "nacional",
        now,
        tzOffsetMin,
        ciudad: user.ciudad ?? "",
        estado: "",
        nichoDefecto,
        channels,
        aprendizaje,
        aprendizajeContenido: opts.aprendizajeContenido,
        casa,
        userId: user.id,
        instanteUnico: new Date(now),
      });
      const wall0 = new Date((built.slots[0]?.fecha ? new Date(built.slots[0].fecha) : now).getTime() - tzOffsetMin * 60000);
      const P: PlanPropuesta = {
        fuente: fuenteYa,
        semana: semanaP,
        publicarAhora: true,
        semanaPlan: built,
        dias: [(wall0.getUTCDay() + 6) % 7],
        hora: wall0.getUTCHours(),
        origenHorario: aprendizaje.aprendido ? "historial" : "plantilla",
        nivel: built.nivel,
        aprendizajeContenido: opts.aprendizajeContenido?.resumen ?? null,
      };
      draft.propuesta = P;
      return {
        respuesta: planTexto(P, tzOffsetMin, "Antes de publicar, el plan de accion:"),
        draft,
        respuestaExacta: true,
      };
    }
    return {
      respuesta:
        "Perfecto: lo publico ahora mismo en las cuentas oficiales de PubliVende. Dame un momento…",
      draft,
      publicarAhora: fuenteYa,
    };
  }

  // Solo nivel («a nivel estatal»): se aplica al plan entero y se
  // recalcula el alcance real de cada semana.
  if (intent.nivel && !opts.fuenteImportada && !intent.url && !intent.mismo) {
    const nuevo = await aplicarNivel({ user, draft, nivel: intent.nivel });
    const cuotaTxt = await lineaCuota(user, nuevo, casa);
    return {
      respuesta:
        `Listo: todo tu mes queda a nivel ${intent.nivel}; tu difusion sale a ese nivel ` +
        `y la audiencia real es la de la Red oficial, medida en la tarjeta de contabilidad. ${cuotaTxt}`,
      draft: nuevo,
    };
  }

  // Fuente del mensaje
  let fuente: PlanFuente | null = null;
  if (opts.fuenteImportada) fuente = opts.fuenteImportada;
  else if (intent.url) fuente = { tipo: "link", url: intent.url, mediaTipo: "texto" };
  else if (intent.mismo) {
    const previa = [...draft.semanas]
      .filter((w) => w.fuente && (intent.semana ? w.semana < intent.semana : true))
      .sort((a, b) => b.semana - a.semana)[0];
    if (previa?.fuente) fuente = { ...previa.fuente };
  } else if (intent.libre) fuente = { tipo: "libre" };
  else {
    const tema = limpiarTema(mensaje, intent.url);
    if (tema.length >= 4) fuente = { tipo: "tema", tema };
  }

  // [NEGOCIO NUEVO — 2026-11-29] «nuevo plan» con una fuente en la
  // mano: el mes se reinicia para ESE negocio y su link abre la
  // semana 1. Cambiar de empresa ya no convive con el plan viejo.
  if (intent.nuevoPlan && (fuente || opts.fuenteImportada)) {
    Object.assign(draft, emptyDraft());
  }

  let semanaObjetivo =
    intent.semana ?? draft.semanas.find((w) => !w.fuente)?.semana ?? undefined;

  // [MEDIOS — 2026-11-29] Imagen adjunta en el chat (clip o pegar): si el
  // mensaje trae fuente, la imagen va en esa fuente; si no, se aplica a
  // la semana que ya tiene contenido (o se crea la semana con la imagen).
  if (opts.mediaUrl) {
    if (fuente) {
      fuente = conMedioAdjunto(fuente, opts.mediaUrl);
    } else {
      const wT = semanaDe(
        semanaObjetivo ??
          intent.semana ??
          draft.semanas.find((w) => w.fuente)?.semana ??
          1,
      );
      if (wT.fuente) {
        fuente = conMedioAdjunto(wT.fuente, opts.mediaUrl);
      } else {
        fuente = esUrlArchivoVideo(opts.mediaUrl)
          ? { tipo: "tema", tema: "", video: opts.mediaUrl, mediaTipo: "video" }
          : { tipo: "tema", tema: "", imagen: opts.mediaUrl, mediaTipo: "imagen" };
      }
      semanaObjetivo = wT.semana;
    }
  }

  if (!fuente || !semanaObjetivo) {
    const cuotaTxt = await lineaCuota(user, draft, casa);
    // Hay link pero el mes esta lleno: NADA de pedir el material que
    // ya trajo. La IA lo ANALIZA (negocio y giro detectados) y le da
    // las dos salidas concretas.
    if (fuente && !semanaObjetivo) {
      const detec = await detectarNicho(fuente, nichoDefecto);
      const negociosPlan = [
        ...new Set(
          draft.semanas.map((w) => w.fuente?.negocio).filter((n): n is string => !!n),
        ),
      ];
      const choque =
        fuente.negocio && negociosPlan.length && !negociosPlan.includes(fuente.negocio)
          ? ` Tu mes actual es de ${negociosPlan.join(", ")}: este es OTRO negocio.`
          : "";
      return {
        respuesta:
          `Analice tu link: es de ${fuente.negocio || "un negocio"} — giro ${nicheNombre(detec.nicho)} (detectado por ${detec.via}). ` +
          `Tu mes ya tiene las 4 semanas llenas.${choque} ` +
          `Dime «nuevo plan» y armo el mes de este negocio desde cero, o toca la semana en la tarjeta de arriba para reemplazar solo esa. ${cuotaTxt}`,
        draft,
      };
    }
    return {
      respuesta:
        `Para armar tus publicaciones necesito tu material: pégame el link de tu publicación (o dime el tema) y a qué semana va — o dime «publícalo ya» y sale de inmediato. ${cuotaTxt}`,
      draft,
    };
  }

  const week = semanaDe(semanaObjetivo);
  const nivel = intent.nivel ?? week.nivel ?? "nacional";
  const buildArgs = {
    fuente,
    // El negocio del LINK manda: si el link es de otro negocio, los
    // copies salen a SU nombre, no al del perfil del usuario.
    negocio: fuente.negocio || user.nombreNegocio || undefined,
    nivel,
    now,
    tzOffsetMin,
    ciudad: user.ciudad ?? "",
    estado: "",
    nichoDefecto,
    channels,
    aprendizaje,
    aprendizajeContenido: opts.aprendizajeContenido,
    casa,
    userId: user.id,
    instanteUnico:
      intent.hoy && semanaObjetivo === 1 ? instanteHoy(now, tzOffsetMin) : undefined,
    redesElegidas: (() => {
      let base: Red[] | undefined = intent.redesSolo ?? week.redesElegidas;
      if (intent.redesFuera?.length) {
        base = (base ?? channels.map((c) => c.red)).filter(
          (r) => !intent.redesFuera!.includes(r),
        );
      }
      return base;
    })(),
  };
  let built = await buildWeek({ ...buildArgs, semana: semanaObjetivo });
  let rodada = "";
  if (built.slots.length === 0 && !intent.semana) {
    // La semana salió sin días (p. ej. es domingo por la tarde): la IA no
    // deja el contenido en el aire — lo rueda sola a la primera semana
    // que sí tenga días y lo dice.
    for (let n = semanaObjetivo + 1; n <= 4; n++) {
      const intento = await buildWeek({ ...buildArgs, semana: n });
      if (intento.slots.length > 0) {
        rodada = ` La semana ${semanaObjetivo} ya no tiene días disponibles, así que te lo dejé en la semana ${n}.`;
        semanaObjetivo = n;
        built = intento;
        break;
      }
    }
  }
  // [PLAN DE ACCION] La semana ya armada NO se programa: se
  // PROPONE. Queda en draft.propuesta, a la vista en su tarjeta,
  // hasta que Luis diga «si» (o la corrija, o la cancele).
  if (!built.slots.length) {
    const cuotaTxt = await lineaCuota(user, draft, casa);
    return {
      respuesta:
        `Analice tu link: es de ${fuente.negocio || "un negocio"} — giro ${built.detecto ?? nicheNombre(built.nicho)}. ` +
        `Pero ninguna semana tiene dias disponibles por delante, asi que no hay plan que proponerte todavia. ${cuotaTxt}`,
      draft,
      respuestaExacta: true,
    };
  }
  const diasUsados = [
    ...new Set(
      built.slots.map((sl) => {
        const wall = new Date(new Date(sl.fecha).getTime() - tzOffsetMin * 60000);
        return (wall.getUTCDay() + 6) % 7;
      }),
    ),
  ].sort((a, b) => a - b);
  const horaUsada =
    intent.hoy && built.slots[0]
      ? new Date(new Date(built.slots[0].fecha).getTime() - tzOffsetMin * 60000).getUTCHours()
      : aprendizaje.hora;
  const propuestaNueva: PlanPropuesta = {
    fuente,
    semana: semanaObjetivo,
    publicarAhora: false,
    semanaPlan: built,
    dias: diasUsados,
    hora: horaUsada,
    origenHorario: aprendizaje.aprendido ? "historial" : "plantilla",
    redesElegidas: buildArgs.redesElegidas,
    nivel,
    aprendizajeContenido: opts.aprendizajeContenido?.resumen ?? null,
  };
  draft.propuesta = propuestaNueva;
  let respuestaPlan = planTexto(
    propuestaNueva,
    tzOffsetMin,
    rodada ? `Plan de accion (la semana pedida ya no tenia dias; te lo propongo en la siguiente con dias):` : "Plan de accion — nada esta programado todavia:",
  );
  if (!casa) {
    const quota = await boostQuota(user);
    const totalPlan =
      draft.semanas.reduce((acc, w) => acc + w.slots.length, 0) + built.slots.length;
    if (quota.limite !== null) {
      const restantes = Math.max(0, quota.limite - quota.usados);
      respuestaPlan +=
        totalPlan > restantes
          ? ` Ojo: tu plan tiene ${restantes} compartida(s) disponible(s) y con esta propuesta llevarias ${totalPlan} posts.`
          : ` Tu plan tiene ${restantes} compartida(s) disponible(s).`;
    }
  }
  return { respuesta: respuestaPlan, draft, respuestaExacta: true };

}

/* ------------------------------------------------------------------ */
/* Programar el plan (crear los posts)                                 */
/* ------------------------------------------------------------------ */

export interface ProgramResult {
  programados: number;
  sinCuota: number;
  fallos: Array<{ semana: number; fecha: string; motivo: string }>;
}

export async function programPlan(opts: {
  user: DbUser;
  draft: PlanDraft;
  casa: boolean;
}): Promise<ProgramResult> {
  const { user, draft, casa } = opts;
  let restantes = Infinity;
  if (!casa) {
    const quota = await boostQuota(user);
    restantes = quota.limite === null ? Infinity : Math.max(0, quota.limite - quota.usados);
  }

  const pendientes: Array<{ week: PlanWeek; slot: PlanSlot }> = [];
  for (const week of draft.semanas) {
    if (!week.fuente) continue;
    for (const slot of week.slots) pendientes.push({ week, slot });
  }
  pendientes.sort((a, b) => a.slot.fecha.localeCompare(b.slot.fecha));

  let programados = 0;
  let sinCuota = 0;
  const fallos: ProgramResult["fallos"] = [];

  for (const { week, slot } of pendientes) {
    if (restantes <= 0) {
      sinCuota++;
      continue;
    }
    const fuente = week.fuente!;
    const tipo: "texto" | "imagen" | "video" =
      fuente.tipo === "link"
        ? (fuente.mediaTipo ?? "texto")
        : fuente.imagen
          ? "imagen"
          : "texto";
    const meta: ScheduleMeta = {
      plan: {
        semana: week.semana,
        casa,
        nicho: week.nicho,
        nivel: week.nivel,
        fuente_tipo: fuente.tipo,
        fuente_url: fuente.url,
        fuente: slot.fuente,
        alcance_min: week.alcanceMin,
        alcance_max: week.alcanceMax,
        generado_at: new Date().toISOString(),
      },
    };
    try {
      const res = await publishForUser({
        userId: user.id,
        post: {
          tipo,
          media_url: fuente.video ?? fuente.imagen ?? "",
          copy: slot.copy,
          redes: slot.redes,
          source_url: fuente.url,
          programar: slot.fecha,
          nicho_label: nicheNombre(week.nicho),
          schedule_meta: meta,
        },
      });
      if (!res.ok) {
        fallos.push({ semana: week.semana, fecha: slot.fecha, motivo: res.error ?? "No se pudo guardar el post" });
        continue;
      }
      const postId = (res as { post?: { id: string } }).post?.id;
      if (!casa) {
        if (!postId) throw new Error("El post se guardó sin id");
        // La compartida se cobra aquí: boost_request + revisión IA de siempre.
        await createBoostRequest(user.id, postId);
      }
      programados++;
      restantes--;
    } catch (err) {
      fallos.push({
        semana: week.semana,
        fecha: slot.fecha,
        motivo: err instanceof Error ? err.message : "Error inesperado",
      });
    }
  }
  return { programados, sinCuota, fallos };
}

/* ------------------------------------------------------------------ */
/* Posts ya programados por el Plan IA                                 */
/* ------------------------------------------------------------------ */

export interface PlannedPost {
  id: string;
  fecha: string | null;
  estado: string;
  copy: string;
  semana: number;
  casa: boolean;
  nicho: string;
  nivel: string;
  alcanceMin: number;
  alcanceMax: number;
  redes: Red[];
}

export async function listPlannedPosts(userId: string): Promise<PlannedPost[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.posts)
    .where(eq(schema.posts.userId, userId))
    .orderBy(asc(schema.posts.fechaProgramada))
    .limit(200);
  const out: PlannedPost[] = [];
  for (const p of rows) {
    const meta = p.scheduleMeta as ScheduleMeta | null;
    if (!meta?.plan) continue;
    if (!["programado", "publicado", "error"].includes(p.estado)) continue;
    // Sincronización perezosa: si el post ya salió, su boost también.
    if (p.estado === "publicado" && !meta.plan.casa) {
      const boosts = await db
        .select()
        .from(schema.boostRequests)
        .where(eq(schema.boostRequests.postId, p.id));
      for (const b of boosts) {
        if (b.estado !== "publicado" && b.estado !== "rechazado") {
          await db
            .update(schema.boostRequests)
            .set({ estado: "publicado", publicadoAt: p.fechaPublicacion ?? new Date(), updatedAt: new Date() })
            .where(eq(schema.boostRequests.id, b.id));
        }
      }
    }
    out.push({
      id: p.id,
      fecha: p.fechaProgramada?.toISOString() ?? null,
      estado: p.estado,
      copy: p.copy,
      semana: meta.plan.semana,
      casa: meta.plan.casa,
      nicho: meta.plan.nicho,
      nivel: meta.plan.nivel,
      alcanceMin: meta.plan.alcance_min,
      alcanceMax: meta.plan.alcance_max,
      redes: (p.redesDestino ?? []) as Red[],
    });
  }
  return out;
}

export async function cancelPlannedPost(user: DbUser, postId: string): Promise<{ ok: boolean; error?: string }> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.posts)
    .where(and(eq(schema.posts.id, postId), eq(schema.posts.userId, user.id)))
    .limit(1);
  const post = rows[0];
  if (!post) return { ok: false, error: "Publicación no encontrada" };
  if (post.estado !== "programado") return { ok: false, error: "Esa publicación ya no está programada" };
  await db
    .update(schema.posts)
    .set({ estado: "borrador", fechaProgramada: null })
    .where(eq(schema.posts.id, postId));
  // Cancelar devuelve la compartida: el boost se rechaza con motivo y la
  // cuota (que excluye rechazados) lo deja de contar.
  const meta = post.scheduleMeta as ScheduleMeta | null;
  if (!meta?.plan?.casa) {
    await db
      .update(schema.boostRequests)
      .set({ estado: "rechazado", motivoRechazo: "Cancelado desde el Plan IA", updatedAt: new Date() })
      .where(eq(schema.boostRequests.postId, postId));
  }
  return { ok: true };
}
