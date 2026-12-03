/**
 * [CASA PRODUCTORA — CATALOGO DE SERVICIOS, 2026-12-03]
 *
 * El catalogo unico de la casa productora: todo lo que PubliVende
 * vende como empresa de publicidad, integrado en un solo lugar.
 * Los servicios de «plan» ya viven en los planes de siempre (la
 * difusion y el Vendedor IA); los de «orden» se solicitan aqui y la
 * casa los produce — con su motor propio o con las herramientas de
 * la casa — y el cliente sigue su orden en su panel.
 *
 * precio null = «a cotizar»: la casa acuerda el precio con el
 * cliente y lo registra en la orden. Ningun precio se inventa.
 */

export interface ServicioCasa {
  id: string;
  nombre: string;
  descripcion: string;
  incluye: string[];
  modalidad: "plan" | "orden";
  precio: number | null;
  unidad: "unico" | "mes";
}

export const SERVICIOS_CASA: ServicioCasa[] = [
  {
    id: "difusion",
    nombre: "Difusión en la Red PubliVende",
    descripcion:
      "Pegas el link de tu página o perfil y la IA lo difunde en Facebook, Instagram, TikTok y YouTube, sin que conectes tus cuentas.",
    incluye: ["Análisis del contenido con IA", "Textos escritos para tu giro", "Publicación en las 4 redes", "Reporte de resultados"],
    modalidad: "plan",
    precio: 0,
    unidad: "mes",
  },
  {
    id: "sitio-web",
    nombre: "Sitio web para tu negocio",
    descripcion:
      "La casa produce el sitio web profesional de tu negocio: tu información, tus productos o servicios y tu botón de WhatsApp, listo para compartir.",
    incluye: ["Diseño profesional de tu sitio", "Tu información y tus productos o servicios", "Botón de WhatsApp para tus clientes", "Entrega con tu enlace listo"],
    modalidad: "orden",
    precio: null,
    unidad: "unico",
  },
  {
    id: "manejo-redes",
    nombre: "Manejo integral de tus redes",
    descripcion:
      "La casa opera tu publicidad cada mes: calendario de contenido, textos e imágenes con IA, difusión diaria y tu reporte de resultados.",
    incluye: ["Calendario mensual de contenido", "Textos e imágenes creados con IA", "Difusión diaria en la Red", "Reporte mensual de resultados"],
    modalidad: "orden",
    precio: null,
    unidad: "mes",
  },
  {
    id: "alta-redes",
    nombre: "Alta asistida de tus redes sociales",
    descripcion:
      "Nuestro equipo crea y configura las cuentas de tu negocio (Facebook, Instagram, TikTok y YouTube), listas para difundir.",
    incluye: ["Creación de tus cuentas de negocio", "Configuración completa de cada red", "Imagen de perfil y portada", "Entrega de tus accesos"],
    modalidad: "orden",
    precio: null,
    unidad: "unico",
  },
  {
    id: "vendedor-ia",
    nombre: "Vendedor IA en WhatsApp 24/7",
    descripcion:
      "Un vendedor con IA atiende a tus clientes en WhatsApp a toda hora y cada interesado queda atribuido a su publicación.",
    incluye: ["Atención 24/7 a tus clientes", "Atribución de cada lead a su publicación", "Respuestas con la información de tu negocio"],
    modalidad: "plan",
    precio: 999,
    unidad: "mes",
  },
  {
    id: "sistema-ia",
    nombre: "Sistema con IA a la medida",
    descripcion:
      "Analizamos la operación de tu negocio y la casa construye un sistema con IA hecho para lo que necesitas.",
    incluye: ["Análisis de tu operación", "Diseño del sistema a tu medida", "Construcción y entrega por la casa", "Acompañamiento en el arranque"],
    modalidad: "orden",
    precio: null,
    unidad: "unico",
  },
];

export function servicioPorId(id: string): ServicioCasa | undefined {
  return SERVICIOS_CASA.find((s) => s.id === id);
}
