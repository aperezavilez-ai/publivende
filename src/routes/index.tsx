import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useAuth } from "@/lib/mock/auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PricingPlans } from "@/components/PricingPlans";
import { PubliVendeLogo } from "@/components/PubliVendeLogo";
import { Upload, Share2, MessageCircle, Instagram, Facebook, Youtube, Music2, ArrowRight, CheckCircle2, CalendarClock, Link2, Bot, BarChart3, Globe, UserPlus, Cpu, Sparkles, Video } from "lucide-react";
import { SERVICIOS_CASA, type ServicioCasa } from "@/lib/servicios-casa";

const ICONOS_SERVICIO: Record<string, typeof Share2> = {
  difusion: Share2,
  "sitio-web": Globe,
  "manejo-redes": CalendarClock,
  "alta-redes": UserPlus,
  "vendedor-ia": Bot,
  "sistema-ia": Cpu,
};

function precioServicio(s: ServicioCasa): string {
  if (s.id === "difusion") return "Desde el plan Gratis";
  if (s.precio === null) return "A cotizar";
  const monto = `$${s.precio.toLocaleString("es-MX")}`;
  const base = s.desde ? `Desde ${monto}` : monto;
  return s.unidad === "mes" ? `${base} /mes` : base;
}

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "PubliVende — Pega tu link y difúndelo en tu nicho de mercado" },
      { name: "description", content: "Pega el link de tu publicación — de video o de foto — y PubliVende lo difunde, con IA, ajustado a cada red. O pide que la casa te produzca tu sitio web, maneje tus redes o te cree un sistema con IA. Sin conectar tus cuentas." },
      { property: "og:type", content: "website" },
      { property: "og:url", content: "https://publivende.mx/" },
      { property: "og:title", content: "PubliVende — De tu link a ventas: difusión por nichos con IA y casa productora" },
      { property: "og:description", content: "Difusión de tu link en 4 redes y casa productora: sitio web, manejo de redes y sistemas con IA. Planes desde $0 MXN/mes." },
      { property: "og:image", content: "https://publivende.mx/logo-publivende.png" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Landing,
});

function Landing() {
  const { user, loading } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (loading || !user) return;
    navigate({ to: "/dashboard" });
  }, [user, loading, navigate]);

  if (!loading && user) {
    return (
      <div className="min-h-screen flex items-center justify-center text-muted-foreground bg-white">
        Entrando a tu panel…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <PubliVendeLogo to="/" size="sm" showText />
          <div className="flex items-center gap-2">
            <a href="#servicios" className="hidden md:inline-block text-sm text-slate-600 hover:text-slate-900 px-3">
              Servicios
            </a>
            <a href="#precios" className="hidden md:inline-block text-sm text-slate-600 hover:text-slate-900 px-3">
              Planes
            </a>
            <a href="#como-funciona" className="hidden md:inline-block text-sm text-slate-600 hover:text-slate-900 px-3">
              Cómo funciona
            </a>
            <a href="#faq" className="hidden md:inline-block text-sm text-slate-600 hover:text-slate-900 px-3">
              FAQ
            </a>
            <Link to="/auth" search={{ mode: "login", plan: "free" }}>
              <Button variant="outline">Iniciar sesión</Button>
            </Link>
            <Link to="/auth" search={{ mode: "signup", plan: "free" }} className="hidden sm:block">
              <Button>Crear cuenta</Button>
            </Link>
          </div>
        </div>
      </header>

      {/* HERO */}
      <section className="py-16 md:py-24 bg-white">
        <div className="max-w-6xl mx-auto px-4 text-center">
          <p className="text-sm font-semibold text-blue-700 mb-4">Difusión por nichos con IA + Casa productora</p>
          <h1 className="text-3xl md:text-5xl font-bold tracking-tight max-w-3xl mx-auto">
            Pega tu link. PubliVende lo difunde en tu nicho de mercado
          </h1>
          <p className="mt-5 text-lg text-slate-600 max-w-2xl mx-auto">
            Sin conectar tus cuentas: copias el link de tu publicación — de video o de foto, el sistema lo detecta solo — y la IA lo comparte ajustado a cada red en las cuentas oficiales de tu nicho. ¿Todavía no tienes página, redes o sitio web? La casa productora de PubliVende te los crea.
          </p>
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
            <Link to="/auth" search={{ mode: "signup", plan: "free" }}>
              <Button size="lg" className="w-full sm:w-auto">
                Crear cuenta gratis <ArrowRight className="w-4 h-4 ml-1" />
              </Button>
            </Link>
            <a href="#servicios">
              <Button size="lg" variant="outline" className="w-full sm:w-auto">
                Ver los servicios de la casa
              </Button>
            </a>
          </div>
          <div className="mt-10 flex flex-wrap justify-center items-center gap-5 text-slate-500">
            <Instagram className="w-6 h-6" />
            <Music2 className="w-6 h-6" />
            <Facebook className="w-6 h-6" />
            <Youtube className="w-6 h-6" />
            <MessageCircle className="w-6 h-6" />
            <span className="text-xs w-full sm:w-auto mt-2 sm:mt-0">
              Sin tarjeta · Cancela cuando quieras
            </span>
          </div>
        </div>
      </section>

      {/* CÓMO FUNCIONA */}
      <section id="como-funciona" className="py-20 bg-slate-50 border-y border-slate-200">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-14">
            <h2 className="text-3xl md:text-4xl font-bold">En 3 pasos, de tu link a ventas</h2>
            <p className="mt-3 text-slate-600 max-w-2xl mx-auto">
              Te registras, pegas el link de tu publicación — o subes tu archivo — y PubliVende lo difunde en su red de nichos de mercado.
            </p>
          </div>
          <div className="grid md:grid-cols-3 gap-6">
            <Card className="p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-blue-700 flex items-center justify-center mb-4">
                <Upload className="w-6 h-6 text-white" />
              </div>
              <h3 className="font-bold text-lg mb-2">1. Pega tu link o sube tu archivo</h3>
              <p className="text-sm text-slate-600">El link puede ser de una foto o de un video: el sistema lo detecta en automático y lee su contenido. Y si el video es tuyo, adjunta el archivo y sale el video real, con su audio.</p>
            </Card>
            <Card className="p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-blue-700 flex items-center justify-center mb-4">
                <Sparkles className="w-6 h-6 text-white" />
              </div>
              <h3 className="font-bold text-lg mb-2">2. La IA arma tu plan y tú lo apruebas</h3>
              <p className="text-sm text-slate-600">La IA detecta tu nicho y te presenta el plan de acción: en qué redes sale, qué días y a qué horas, y los textos a la vista. Nada se publica hasta que tú lo autorizas.</p>
            </Card>
            <Card className="p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-blue-700 flex items-center justify-center mb-4">
                <Share2 className="w-6 h-6 text-white" />
              </div>
              <h3 className="font-bold text-lg mb-2">3. Sale ajustado a cada red y vendes</h3>
              <p className="text-sm text-slate-600">Tu compartida sale en las cuentas oficiales de tu nicho, con el formato de cada red: Facebook, Instagram, TikTok y YouTube. Tú sigues los clics y atiendes a tus clientes por WhatsApp.</p>
            </Card>
          </div>
        </div>
      </section>

      {/* SERVICIOS — LA CASA PRODUCTORA */}
      <section id="servicios" className="py-20 bg-white">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-12">
            <h2 className="text-3xl md:text-4xl font-bold">La casa productora: todo tu publicidad en un solo lugar</h2>
            <p className="mt-3 text-slate-600 max-w-2xl mx-auto">
              PubliVende no solo difunde tu link: es la empresa que vende y produce todos los servicios de tu publicidad, integrados en un solo catálogo. Contratas desde tu panel y sigues tu orden ahí mismo.
            </p>
          </div>
          <div className="grid md:grid-cols-3 gap-6">
            {SERVICIOS_CASA.map((s) => {
              const Icono = ICONOS_SERVICIO[s.id] ?? Sparkles;
              return (
                <Card key={s.id} className="p-6 bg-white flex flex-col">
                  <div className="w-12 h-12 rounded-lg bg-blue-700 flex items-center justify-center mb-4">
                    <Icono className="w-6 h-6 text-white" />
                  </div>
                  <h3 className="font-bold text-lg mb-2">{s.nombre}</h3>
                  <p className="text-sm text-slate-600 mb-4">{s.descripcion}</p>
                  <ul className="text-sm text-slate-600 space-y-1.5 mb-4">
                    {s.incluye.map((inc) => (
                      <li key={inc} className="flex gap-2">
                        <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                        <span>{inc}</span>
                      </li>
                    ))}
                  </ul>
                  {s.nota && <p className="text-xs text-slate-500 mb-4">{s.nota}</p>}
                  <div className="mt-auto flex items-center justify-between gap-3">
                    <span className="font-bold text-lg">{precioServicio(s)}</span>
                    <Link to="/auth" search={{ mode: "signup", plan: "free" }}>
                      <Button variant="outline" size="sm">
                        Solicitarlo <ArrowRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      </section>

      {/* QUÉ INCLUYE — capacidades del producto, sin prueba social inventada */}
      <section className="py-20 bg-slate-50 border-y border-slate-200">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-12">
            <h2 className="text-3xl md:text-4xl font-bold">Qué incluye</h2>
            <p className="mt-3 text-slate-600 max-w-2xl mx-auto">
              Las funciones del panel, tal como están construidas.
            </p>
          </div>
          <div className="grid md:grid-cols-3 gap-6">
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <CalendarClock className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">Difusión en la Red PubliVende</h3>
              <p className="text-sm text-slate-600">
                Cada compartida se publica en las cuentas oficiales de tu nicho en hasta 4 redes, sin que conectes ninguna cuenta tuya. El sistema detecta solo si tu link es de video o de foto y ajusta el formato a cada red: video nativo en Facebook, Reel en Instagram, video en TikTok y YouTube.
              </p>
            </div>
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <Link2 className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">Enlace rastreable por compartida</h3>
              <p className="text-sm text-slate-600">
                Cada compartida genera un enlace único, para saber qué contenido trae clics y conversaciones a tu WhatsApp.
              </p>
            </div>
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <Video className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">Tu video sale como video</h3>
              <p className="text-sm text-slate-600">Si el video es tuyo, adjunta el archivo y sale tal cual, con su audio, en las cuatro redes. Si pegas el link de un video de YouTube o Facebook, sale en las cuatro redes con el video que el motor genera de su portada y tu link en el texto.</p>
            </div>
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <BarChart3 className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">Resultados de tus compartidas</h3>
              <p className="text-sm text-slate-600">Consulta los clics y el rendimiento de cada compartida desde tu panel.</p>
            </div>
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <Share2 className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">Sin conectar tus cuentas</h3>
              <p className="text-sm text-slate-600">No te pedimos acceso a tus redes sociales: trabajas solo con el link de tu publicación.</p>
            </div>
            <div className="border border-slate-200 rounded-lg p-6 bg-white">
              <div className="w-12 h-12 rounded-lg bg-slate-100 flex items-center justify-center mb-4">
                <MessageCircle className="w-6 h-6 text-blue-700" />
              </div>
              <h3 className="font-bold mb-2">CRM de WhatsApp</h3>
              <p className="text-sm text-slate-600">Contactos, etapas de venta y automatizaciones básicas en un solo lugar.</p>
            </div>
          </div>
        </div>
      </section>

      {/* PRECIOS */}
      <section id="precios" className="py-20 bg-white">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-10">
            <h2 className="text-3xl md:text-4xl font-bold">Planes que crecen contigo</h2>
            <p className="mt-3 text-slate-600 max-w-2xl mx-auto">
              Empieza gratis con 1 compartida y actualiza cuando necesites más compartidas al mes.
            </p>
          </div>
          <PricingPlans signupLinks />
          <p className="text-center text-xs text-slate-500 mt-6">
            Todos los planes incluyen prueba sin tarjeta · Cancela cuando quieras
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="py-20 bg-white">
        <div className="max-w-3xl mx-auto px-4">
          <div className="text-center mb-10">
            <h2 className="text-3xl font-bold">Preguntas frecuentes</h2>
          </div>
          <div className="space-y-3">
            {[
              { q: "¿Necesito tarjeta para empezar?", a: "No. El plan Free no requiere tarjeta e incluye 1 compartida de prueba para que veas cómo funciona la difusión." },
              { q: "¿Qué es una compartida?", a: "Es un impulso de tu publicación en la Red PubliVende: la IA detecta tu nicho y la comparte en las cuentas oficiales que casan con ese nicho, en hasta 4 redes." },
              { q: "¿En qué redes se difunde mi publicación?", a: "En las cuentas oficiales de la Red PubliVende en Facebook, Instagram, TikTok y YouTube, según tu nicho. No necesitas conectar tus cuentas: solo pegas tu link." },
              { q: "¿Puedo difundir un video?", a: "Sí. Pega el link de tu video — el sistema detecta solo que es un video — y sale en las cuatro redes con el formato de cada una. Si el video es tuyo y quieres que salga el video real con su audio, adjunta el archivo en tu panel: un link de YouTube o Facebook no entrega su archivo a ninguna app, por eso con el link sale el video que el motor genera de su portada, con tu link en el texto." },
              { q: "¿Qué más puede hacer PubliVende por mi negocio?", a: "Es una casa productora: además de difundir tu link, produce tu sitio web, maneja tus redes cada mes, da de alta tus cuentas de negocio y crea sistemas con IA a la medida, como un vendedor que atiende tu WhatsApp las 24 horas. Todo se contrata desde el mismo catálogo de servicios, en tu panel." },
              { q: "¿Cómo funciona el vendedor IA de WhatsApp?", a: "Conectas tu número de WhatsApp (Embedded Signup de Meta), subes tu catálogo y la IA responde a tus clientes, recomienda productos y envía links de pago automáticamente." },
              { q: "¿Puedo cancelar cuando quiera?", a: "Sí, todos los planes son de suscripción mensual sin permanencia. Cancelas desde tu panel en segundos." },
            ].map((f) => (
              <details key={f.q} className="group bg-white rounded-lg border border-slate-200 px-5 py-4">
                <summary className="flex items-center justify-between cursor-pointer list-none font-medium text-sm">
                  {f.q}
                  <ArrowRight className="w-4 h-4 text-slate-500 transition-transform group-open:rotate-90" />
                </summary>
                <p className="mt-3 text-sm text-slate-600">{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* CTA FINAL */}
      <section className="py-16 bg-white border-t border-slate-200">
        <div className="max-w-3xl mx-auto px-4 text-center">
          <CheckCircle2 className="w-10 h-10 text-blue-700 mx-auto mb-4" />
          <h2 className="text-2xl md:text-3xl font-bold mb-2">¿Listo para empezar?</h2>
          <p className="text-slate-600 mb-6">Crea tu cuenta y comparte tu primer link hoy — o pide a la casa tu sitio web, el manejo de tus redes o tu sistema con IA.</p>
          <Link to="/auth" search={{ mode: "signup", plan: "free" }}>
            <Button size="lg">
              Crear cuenta gratis <ArrowRight className="w-4 h-4 ml-1" />
            </Button>
          </Link>
        </div>
      </section>

      <footer className="border-t border-slate-200 py-8 text-center text-sm text-slate-500 space-y-2 bg-white">
        <p>© 2026 PubliVende.</p>
        <p>
          <Link to="/terminos" className="hover:underline text-blue-700">Términos de servicio</Link>
          {" · "}
          <Link to="/privacidad" className="hover:underline text-blue-700">Política de privacidad</Link>
        </p>
      </footer>
    </div>
  );
}
