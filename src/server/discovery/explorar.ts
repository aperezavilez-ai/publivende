import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { getSearchConfig } from "@/server/config";
import { proposeNicheCandidatesOpenAI } from "@/server/ai/openai";
import { buscarComunidades, guardarComunidades, type PresupuestoBusqueda } from "./engine";

/**
 * [EXPLORACION DE NICHOS — 2026-12-07] El mapa de nichos deja de
 * ser una lista escrita a mano. Orden de Luis: «quiero que la IA
 * navegue y vaya a buscar los nichos reales» — el catalogo de 8
 * nichos sembrados era todo el universo del descubrimiento y la
 * busqueda solo llenaba esos 8.
 *
 * El mecanismo, en dos pasos con la honestidad de siempre:
 * 1. PROPONER: la IA sugiere giros de negocio locales de Mexico
 *    que el catalogo no tiene (con sus palabras de busqueda). Si
 *    la IA no responde, propone la lista semilla de abajo: giros
 *    reales escritos una vez, SOLO como candidatos.
 * 2. VERIFICAR: cada candidato pasa por el MISMO scraping del
 *    descubrimiento (buscarComunidades contra el indice web). Un
 *    nicho solo se ACTIVA si el indice muestra >= 5 comunidades
 *    publicas reales suyas; sus comunidades quedan guardadas con
 *    fuente y evidencia. El que no llega queda registrado como
 *    explorado-sin-respaldo (activo = false) y no se reintenta:
 *    proponer no es afirmar, y el mapa solo crece con evidencia.
 *
 * [INDICE HONESTO — 2026-12-10] La regla de no-reintento protege
 * veredictos REALES, y un veredicto exige que el indice haya
 * respondido: si TODAS las consultas de un candidato fallaron
 * (llave mala, proveedor caido), el candidato queda SIN JUZGAR —
 * su fila se retira y el resumen lo declara con la causa — en
 * vez de condenarlo con un cero falso. El 2026-12-08 la llave
 * equivocada de Brave condeno asi a los 8 giros semilla; esas
 * tumbas se borraron a mano y esta es la compuerta que impide
 * que se repita. El resumen tambien declara cuantas propuestas
 * crudas dio la IA, para que un «0 revisados» nunca mas esconda
 * si la IA hablo o no.
 *
 * Los nichos activados aqui entran a market_niches y el refresco
 * semanal los mantiene como a los demas. La clasificacion de
 * posts sigue con el catalogo en codigo (NICHO_CATALOG): este
 * mapa es el territorio de comunidades, no el clasificador.
 */

export const UMBRAL_NICHO_REAL = 5;
const CONSULTAS_POR_CANDIDATO = 6;

interface Candidato {
  nombre: string;
  keywords: string[];
  hashtags: string[];
  origen: "ia" | "semilla";
}

/** Giros reales de barrio que el catalogo sembrado no traia. */
const SEMILLA: Array<{ nombre: string; keywords: string[]; hashtags: string[] }> = [
  { nombre: "Mascotas y veterinarias", keywords: ["veterinaria", "estetica canina", "alimento para mascotas", "adiestramiento canino", "pension para perros"], hashtags: ["#Veterinaria", "#EsteticaCanina", "#MascotasFelices"] },
  { nombre: "Educacion y cursos", keywords: ["cursos", "clases particulares", "academia de idiomas", "regularizacion escolar", "escuela de manejo"], hashtags: ["#Cursos", "#ClasesParticulares", "#Aprende"] },
  { nombre: "Eventos y fiestas", keywords: ["salon de eventos", "banquetes", "renta de mobiliario para fiestas", "sonido para eventos", "decoracion de fiestas"], hashtags: ["#Eventos", "#SalonDeEventos", "#Fiestas"] },
  { nombre: "Construccion y remodelacion", keywords: ["remodelacion", "plomero", "electricista", "herreria", "pintor de casas"], hashtags: ["#Remodelacion", "#Plomero", "#Construccion"] },
  { nombre: "Transporte y mudanzas", keywords: ["mudanzas", "fletes", "transporte de personal", "paqueteria local", "renta de camionetas"], hashtags: ["#Mudanzas", "#Fletes", "#Transporte"] },
  { nombre: "Florerias y regalos", keywords: ["floreria", "arreglos florales", "desayunos sorpresa", "regalos personalizados", "globos para fiestas"], hashtags: ["#Floreria", "#ArreglosFlorales", "#Regalos"] },
  { nombre: "Fotografia y video para eventos", keywords: ["fotografo de bodas", "video para eventos", "sesiones fotograficas", "fotografia de xv anos", "drone para eventos"], hashtags: ["#Fotografia", "#Bodas", "#XVAnos"] },
  { nombre: "Deportes y ligas locales", keywords: ["liga de futbol", "gimnasio de box", "academia de futbol", "torneos deportivos", "articulos deportivos"], hashtags: ["#FutbolLocal", "#Deporte", "#Ligas"] },
];

/** El slug del nicho: minusculas, sin acentos, con guiones bajos. */
export function slugNicho(nombre: string): string {
  return nombre
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

export interface ExploracionSummary {
  ok: true;
  propuestos: number;
  propuestasIa: number;
  verificados: Array<{ id: string; nombre: string; comunidades: number }>;
  sinRespaldo: Array<{ id: string; nombre: string; comunidades: number }>;
  sinJuzgar: Array<{ id: string; nombre: string; causa: string }>;
  consultas: number;
  consultasFallidas: number;
  errorProveedor?: string;
}

export async function explorarNichosNuevos(opts?: {
  maxCandidatos?: number;
}): Promise<ExploracionSummary | { ok: false; error: string }> {
  const cfg = getSearchConfig();
  if (!cfg) {
    return {
      ok: false,
      error:
        "Sin proveedor de búsqueda configurado. Define SERPAPI_API_KEY o BRAVE_SEARCH_API_KEY en Vercel para activar la exploración.",
    };
  }
  const db = getDb();
  const existentes = await db
    .select({ id: schema.marketNiches.id, nombre: schema.marketNiches.nombre })
    .from(schema.marketNiches);
  const idsConocidos = new Set(existentes.map((n) => n.id));

  const deIa = await proposeNicheCandidatesOpenAI({
    existentes: existentes.map((n) => n.nombre),
  });
  const candidatos: Array<Candidato & { id: string }> = [
    ...deIa.map((c) => ({ ...c, origen: "ia" as const })),
    ...SEMILLA.map((c) => ({ ...c, origen: "semilla" as const })),
  ]
    .map((c) => ({ ...c, id: slugNicho(c.nombre) }))
    .filter((c) => c.id.length >= 3 && !idsConocidos.has(c.id))
    .filter((c, i, arr) => arr.findIndex((o) => o.id === c.id) === i)
    .slice(0, opts?.maxCandidatos ?? 8);

  const presupuesto: PresupuestoBusqueda = {
    usadas: 0,
    max: CONSULTAS_POR_CANDIDATO * 10,
    fallidas: 0,
  };
  const verificados: ExploracionSummary["verificados"] = [];
  const sinRespaldo: ExploracionSummary["sinRespaldo"] = [];
  const sinJuzgar: ExploracionSummary["sinJuzgar"] = [];
  const now = new Date();
  const fecha = now.toISOString().slice(0, 10);

  for (const cand of candidatos) {
    // El candidato nace registrado como NO activo: existe en el
    // catalogo para que no se reprograme, pero no cuenta como
    // nicho hasta que el scraping lo respalde.
    await db
      .insert(schema.marketNiches)
      .values({
        id: cand.id,
        nombre: cand.nombre,
        descripcion: `Candidato de exploracion (${cand.origen === "ia" ? "propuesto por la IA" : "lista semilla"}) — pendiente de verificacion por descubrimiento real.`,
        keywords: cand.keywords,
        hashtags: cand.hashtags,
        activo: false,
      })
      .onConflictDoNothing();

    const usadasAntes = presupuesto.usadas;
    const fallidasAntes = presupuesto.fallidas;
    const halladas = await buscarComunidades(cand, cfg, presupuesto);
    const intentadas = presupuesto.usadas - usadasAntes;
    const fallidasCand = presupuesto.fallidas - fallidasAntes;
    if (intentadas === 0 || fallidasCand >= intentadas) {
      // El indice no respondio para este candidato (o se acabo el
      // presupuesto): NO hay veredicto. Se retira la fila recien
      // creada para no dejar una tumba falsa y se declara la causa.
      await db.delete(schema.marketNiches).where(eq(schema.marketNiches.id, cand.id));
      sinJuzgar.push({
        id: cand.id,
        nombre: cand.nombre,
        causa:
          intentadas === 0
            ? "se agoto el presupuesto de consultas de la pasada"
            : `el indice no respondio (${presupuesto.ultimoError ?? "sin causa"})`,
      });
      continue;
    }
    if (halladas.size > 0) {
      await guardarComunidades(cand.id, halladas, cfg, now);
    }
    if (halladas.size >= UMBRAL_NICHO_REAL) {
      await db
        .update(schema.marketNiches)
        .set({
          activo: true,
          descripcion: `Nicho REAL verificado por descubrimiento el ${fecha}: ${halladas.size} comunidades publicas observadas en el indice web.`,
        })
        .where(eq(schema.marketNiches.id, cand.id));
      verificados.push({ id: cand.id, nombre: cand.nombre, comunidades: halladas.size });
    } else {
      await db
        .update(schema.marketNiches)
        .set({
          descripcion: `Explorado el ${fecha}: ${halladas.size} comunidades observadas (minimo ${UMBRAL_NICHO_REAL} para activarse) — fuera del mapa activo hasta que el mercado muestre mas.`,
        })
        .where(eq(schema.marketNiches.id, cand.id));
      sinRespaldo.push({ id: cand.id, nombre: cand.nombre, comunidades: halladas.size });
    }
  }

  return {
    ok: true,
    propuestos: candidatos.length,
    propuestasIa: deIa.length,
    verificados,
    sinRespaldo,
    sinJuzgar,
    consultas: presupuesto.usadas,
    consultasFallidas: presupuesto.fallidas,
    ...(presupuesto.fallidas > 0 ? { errorProveedor: presupuesto.ultimoError } : {}),
  };
}
