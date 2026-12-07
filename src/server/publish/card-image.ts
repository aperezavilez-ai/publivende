import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rutaFfmpeg } from "./image-video";

/**
 * LA TARJETA DE DISENO DE PUBLIVENDE (2026-12-07).
 *
 * La imagen de un post sin material propio la genera la CASA,
 * no un proveedor de IA: la cuenta de ME AI solo ofrece modelos
 * de texto (probado por la sonda: «403 This token has no access
 * to model gpt-image-1» y el catalogo completo de la cuenta no
 * trae NINGUN modelo de imagen). La tarjeta es el formato que
 * Luis pidio: diseno moderno con la identidad de la marca
 * (degradado violeta, acento amarillo, Plus Jakarta Sans) y el
 * consejo o el titular de la publicacion como texto principal.
 *
 * Se compone con el MISMO ffmpeg que convierte imagen a video
 * (rutaFfmpeg de image-video.ts). OJO con el mecanismo de texto:
 * el binario estatico NO trae el filtro drawtext (probado contra
 * el binario real), pero SI trae libass — el texto se dibuja con
 * el filtro subtitles y una hoja ASS, y la fuente de marca se
 * aprovisiona como el binario: se descarga una vez por instancia
 * a /tmp desde Google Fonts y libass la lee con fontsdir.
 * Sin dependencias nuevas y sin costo por imagen.
 * Tamano 1080x1350 (4:5), el formato de los posts con imagen.
 */

const ANCHO = 1080;
const ALTO = 1350;
const MARGEN = 84;
const CSS_FUENTE =
  "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;800&display=swap";
const DIR_FUENTES = join(tmpdir(), "publivende-fuentes");

let fuentesPromise: Promise<void> | null = null;

async function descargarFuente(peso: 400 | 800, css: string): Promise<void> {
  const destino = join(DIR_FUENTES, `jakarta-${peso}.ttf`);
  try {
    await access(destino);
    return;
  } catch {
    /* aun no esta en esta instancia: se descarga */
  }
  // El css2 trae un bloque por peso; se toma la URL ttf de ESE bloque.
  const bloques = css.split("font-weight:");
  let url: string | null = null;
  for (const b of bloques) {
    if (b.trimStart().startsWith(String(peso))) {
      url = b.match(/url\((https:[^)]+\.ttf)\)/)?.[1] ?? null;
      if (url) break;
    }
  }
  if (!url) {
    throw new Error(`Google Fonts no ofrecio la fuente de marca (peso ${peso}).`);
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`No se pudo descargar la fuente de marca (${res.status}).`);
  }
  const bin = Buffer.from(await res.arrayBuffer());
  if (bin.length < 10_000) {
    throw new Error("La fuente de marca llego incompleta.");
  }
  const temporal = `${destino}.tmp`;
  await writeFile(temporal, bin);
  await rename(temporal, destino);
}

async function asegurarFuentes(): Promise<void> {
  if (!fuentesPromise) {
    fuentesPromise = (async () => {
      await mkdir(DIR_FUENTES, { recursive: true });
      // UA antiguo: el css2 responde con URLs .ttf directas.
      const res = await fetch(CSS_FUENTE, { headers: { "User-Agent": "Wget/1.21" } });
      if (!res.ok) {
        throw new Error(`No se pudo pedir la fuente de marca (${res.status}).`);
      }
      const css = await res.text();
      await descargarFuente(400, css);
      await descargarFuente(800, css);
    })();
    // Un fallo no envenena la instancia: el siguiente intento reintenta.
    fuentesPromise.catch(() => {
      fuentesPromise = null;
    });
  }
  return fuentesPromise;
}

async function correrFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  const bin = await rutaFfmpeg();
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, _stdout, stderr) => {
        if (err) {
          const detalle = String(stderr || err.message).slice(-400);
          reject(new Error(`El componedor de la tarjeta fallo: ${detalle}`));
        } else resolve();
      },
    );
  });
}

/**
 * El texto de la tarjeta solo admite el alfabeto latino con
 * acentos: fuera URLs, emojis y simbolos que la fuente no trae
 * (saldrian como cuadros), y fuera llaves y diagonales, que en
 * la hoja ASS son sintaxis, no texto.
 */
export function limpiarTextoTarjeta(texto: string): string {
  return texto
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[^\x20-\x7E¡¿áéíóúÁÉÍÓÚñÑüÜ«»“”‘’—–·-]/g, "")
    .replace(/[{}\\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function envolver(texto: string, porLinea: number, maxLineas: number): string[] {
  const palabras = texto.split(" ").filter(Boolean);
  const lineas: string[] = [];
  let actual = "";
  for (const p of palabras) {
    const intento = actual ? `${actual} ${p}` : p;
    if (intento.length <= porLinea || !actual) {
      actual = intento;
    } else {
      lineas.push(actual);
      actual = p;
      if (lineas.length === maxLineas) break;
    }
  }
  if (lineas.length < maxLineas && actual) lineas.push(actual);
  if (lineas.length === maxLineas) {
    // Sobraron palabras: la ultima linea cierra con puntos suspensivos.
    const consumidas = lineas.join(" ").split(" ").length;
    if (consumidas < palabras.length) {
      lineas[maxLineas - 1] = `${lineas[maxLineas - 1].replace(/[.,:;]$/, "")}…`;
    }
  }
  return lineas;
}

export interface TarjetaOpts {
  /** El nicho o giro, para la etiqueta (se pasa a mayusculas). */
  nicho: string;
  /** Etiqueta completa de la pastilla; por defecto, el nicho. */
  etiqueta?: string;
  /** El titular: el consejo del dia o el titulo de la publicacion. */
  titular: string;
  /** Las dos lineas bajo la raya: quien publica y el cierre de marca. */
  bajada: [string, string];
}

/** Hoja ASS con los estilos de la marca y un evento por bloque. */
function hojaAss(opts: {
  etiqueta: string;
  titularLineas: string[];
  tamTitular: number;
  bajada: string[];
  divisorY: number;
}): string {
  const estilo = (
    nombre: string,
    tam: number,
    color: string,
    bold: boolean,
  ): string =>
    // El peso 800 se pide por su nombre completo: con el nombre de
    // familia solo, libass toma el peso regular aunque Bold vaya
    // marcado (probado contra el binario real el 2026-12-07).
    `Style: ${nombre},${bold ? "Plus Jakarta Sans ExtraBold" : "Plus Jakarta Sans"},${tam},${color},&HFFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`;
  const evento = (est: string, x: number, y: number, texto: string): string =>
    `Dialogue: 0,0:00:00.00,0:00:01.00,${est},,0,0,0,,{\\pos(${x},${y})}${texto}`;
  const lineas = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${ANCHO}`,
    `PlayResY: ${ALTO}`,
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    estilo("Marca", 46, "&HFFFFFF", true),
    estilo("DominioTop", 30, "&H40FFFFFF", false),
    estilo("Pastilla", 29, "&H471024", true),
    estilo("Titular", opts.tamTitular, "&HFFFFFF", true),
    estilo("Bajada", 33, "&H1EFFFFFF", false),
    estilo("DominioPie", 32, "&HFFFFFF", true),
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    evento("Marca", MARGEN, 78, "PUBLIVENDE"),
    evento("DominioTop", 726, 92, "publivende.mx"),
    evento("Pastilla", MARGEN + 24, 203, opts.etiqueta),
    evento("Titular", MARGEN, 322, opts.titularLineas.join("\\N")),
    evento("Bajada", MARGEN, opts.divisorY + 36, opts.bajada.join("\\N")),
    evento("DominioPie", MARGEN, 1242, "publivende.mx"),
  ];
  return lineas.join("\n");
}

/**
 * Compone la tarjeta y devuelve el PNG en base64 (el mismo
 * formato que el resto del sistema hospeda con stageDataUrlMedia).
 */
export async function generateCardImage(
  opts: TarjetaOpts,
): Promise<{ b64: string }> {
  await asegurarFuentes();
  const titularLimpio = limpiarTextoTarjeta(opts.titular).slice(0, 220);
  if (titularLimpio.length < 8) {
    throw new Error("La tarjeta necesita un titular con texto aprovechable.");
  }
  // Tamano segun largo: titular corto va grande, largo va menor.
  const tam =
    titularLimpio.length <= 80 ? 66 : titularLimpio.length <= 140 ? 57 : 50;
  const porLinea = Math.floor((ANCHO - MARGEN * 2) / (tam * 0.52));
  const lineas = envolver(titularLimpio, porLinea, 7);
  const divisorY = 330 + lineas.length * Math.round(tam * 1.3) + 52;
  const etiqueta = limpiarTextoTarjeta(
    (opts.etiqueta ?? opts.nicho).toUpperCase(),
  );
  const anchoPastilla = Math.min(
    ANCHO - MARGEN * 2,
    Math.round(etiqueta.length * 18.5) + 56,
  );
  const bajada = opts.bajada
    .map((l) => limpiarTextoTarjeta(l))
    .filter(Boolean);

  const dir = await mkdtemp(join(tmpdir(), "publivende-tarjeta-"));
  try {
    const base = join(dir, "base.png");
    const salida = join(dir, "tarjeta.png");
    const hoja = join(dir, "tarjeta.ass");
    await writeFile(
      hoja,
      hojaAss({ etiqueta, titularLineas: lineas, tamTitular: tam, bajada, divisorY }),
      "utf8",
    );
    // Pasada 1: el fondo — degradado y las formas (drawbox si
    // existe en el binario; drawtext NO, por eso el texto va aparte).
    const formas = [
      `drawbox=x=0:y=290:w=${ANCHO}:h=${divisorY + 210 - 290}:color=white@0.05:t=fill`,
      `drawbox=x=${MARGEN}:y=196:w=${anchoPastilla}:h=60:color=0xFFC531:t=fill`,
      `drawbox=x=${MARGEN}:y=${divisorY}:w=120:h=8:color=0xFFC531:t=fill`,
      `drawbox=x=${MARGEN}:y=1216:w=${ANCHO - MARGEN * 2}:h=2:color=white@0.25:t=fill`,
    ].join(",");
    await correrFfmpeg(
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `nullsrc=s=${ANCHO}x${ALTO},geq=r='42+67*Y/${ALTO}':g='16+24*Y/${ALTO}':b='82+135*Y/${ALTO}',format=rgb24,${formas}`,
        "-frames:v",
        "1",
        base,
      ],
      30_000,
    );
    // Pasada 2: el texto, con libass y la fuente de marca.
    await correrFfmpeg(
      [
        "-y",
        "-i",
        base,
        "-vf",
        `subtitles=filename='${hoja}':fontsdir='${DIR_FUENTES}'`,
        "-frames:v",
        "1",
        salida,
      ],
      30_000,
    );
    const png = await readFile(salida);
    if (png.length < 10_000) {
      throw new Error("La tarjeta generada llego incompleta.");
    }
    return { b64: png.toString("base64") };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
