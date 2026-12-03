import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Briefcase, Check, Loader2, RefreshCw, Send } from "lucide-react";
import { toast } from "sonner";
import { getSessionToken, isProductionModeClient } from "@/lib/production/session";
import { SERVICIOS_CASA, type ServicioCasa } from "@/lib/servicios-casa";
import {
  actualizarOrdenFn,
  misOrdenesFn,
  solicitarServicioFn,
} from "@/lib/api/servicios.functions";
import type { OrdenVista } from "@/server/servicios/ordenes";

export const Route = createFileRoute("/_app/servicios")({ component: Servicios });

/**
 * [CASA PRODUCTORA — PAGINA DE SERVICIOS, 2026-12-03]
 * El catalogo completo de la casa en un solo lugar: lo que ya vive
 * en los planes (difusion, Vendedor IA) y lo que se solicita como
 * orden (sitio web, manejo, alta asistida, sistema a la medida).
 * El cliente solicita y sigue su orden aqui; la casa (admin) ve
 * todas las ordenes y las mueve: estado, precio acordado y entrega.
 */

const ESTADO_LABEL: Record<OrdenVista["estado"], string> = {
  solicitada: "Solicitada",
  en_produccion: "En producción",
  entregada: "Entregada",
  cancelada: "Cancelada",
};

function precioTexto(s: ServicioCasa): string {
  if (s.precio === null) return "A cotizar";
  if (s.precio === 0) return s.modalidad === "plan" ? "Desde el plan Gratis" : "Gratis";
  return `${s.desde ? "Desde " : ""}$${s.precio.toLocaleString("es-MX")} MXN${s.unidad === "mes" ? " / mes" : ""}`;
}

function fechaCorta(iso: string): string {
  return new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );
}

function Servicios() {
  const [ordenes, setOrdenes] = useState<{ mias: OrdenVista[]; deLaCasa: OrdenVista[] | null } | null>(null);
  const [esAdmin, setEsAdmin] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [notas, setNotas] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [edicion, setEdicion] = useState<Record<string, { estado: string; entrega: string; precio: string }>>({});

  const cargar = useCallback(async () => {
    if (!isProductionModeClient()) {
      setCargando(false);
      return;
    }
    const token = getSessionToken();
    if (!token) {
      setCargando(false);
      return;
    }
    const res = await misOrdenesFn({ data: { token } });
    if (res.ok) {
      setOrdenes(res.ordenes);
      setEsAdmin(res.esAdmin);
    }
    setCargando(false);
  }, []);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const solicitar = async (servicio: ServicioCasa) => {
    const token = getSessionToken();
    if (!token) {
      toast.error("Tu sesión expiró; vuelve a entrar.");
      return;
    }
    setEnviando(true);
    const res = await solicitarServicioFn({ data: { token, servicio: servicio.id, notas } });
    setEnviando(false);
    if (res.ok) {
      toast.success(`Solicitud enviada: ${servicio.nombre}. La casa la revisa y te contacta.`);
      setAbierto(null);
      setNotas("");
      void cargar();
    } else {
      toast.error(res.error ?? "No se pudo enviar la solicitud");
    }
  };

  const guardarOrden = async (o: OrdenVista) => {
    const token = getSessionToken();
    if (!token) return;
    const ed = edicion[o.id] ?? { estado: o.estado, entrega: o.entrega, precio: o.precioAcordado?.toString() ?? "" };
    const res = await actualizarOrdenFn({
      data: {
        token,
        id: o.id,
        estado: ed.estado,
        entrega: ed.entrega,
        precioAcordado: ed.precio.trim() === "" ? null : Number(ed.precio),
      },
    });
    if (res.ok) {
      toast.success("Orden actualizada");
      void cargar();
    } else {
      toast.error(res.error ?? "No se pudo actualizar");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Briefcase className="w-5 h-5 text-primary" /> Servicios de la Casa Productora
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Todo lo que PubliVende produce para tu negocio en un solo lugar: lo contratas aquí y sigues tu orden aquí.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void cargar()} className="gap-1.5 shrink-0">
          <RefreshCw className="w-3.5 h-3.5" /> Actualizar
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {SERVICIOS_CASA.map((s) => (
          <Card key={s.id} className="p-5 flex flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-semibold leading-snug">{s.nombre}</h3>
              <Badge variant={s.modalidad === "plan" ? "secondary" : "default"} className="shrink-0">
                {s.modalidad === "plan" ? "En los planes" : "Servicio de la casa"}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground leading-relaxed">{s.descripcion}</p>
            <ul className="space-y-1">
              {s.incluye.map((i) => (
                <li key={i} className="text-xs flex items-start gap-1.5">
                  <Check className="w-3.5 h-3.5 text-primary shrink-0 mt-px" /> {i}
                </li>
              ))}
            </ul>
            <div className="mt-auto pt-2 flex items-center justify-between gap-2">
              <span className="font-bold">{precioTexto(s)}</span>
              {s.modalidad === "plan" ? (
                <Button asChild size="sm" variant="outline">
                  <Link to="/configuracion">Ver planes</Link>
                </Button>
              ) : (
                <Button size="sm" onClick={() => setAbierto(abierto === s.id ? null : s.id)}>
                  Solicitar
                </Button>
              )}
            </div>
            {s.nota && <p className="text-[11px] text-muted-foreground leading-relaxed">{s.nota}</p>}
            {s.modalidad === "orden" && abierto === s.id && (
              <div className="space-y-2 border-t pt-3">
                <Textarea
                  value={notas}
                  onChange={(e) => setNotas(e.target.value)}
                  placeholder="Cuéntanos qué necesitas: tu giro, qué quieres lograr, links de referencia…"
                  rows={3}
                  maxLength={1000}
                />
                <Button className="w-full gap-2" disabled={enviando} onClick={() => void solicitar(s)}>
                  {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Enviar solicitud
                </Button>
                <p className="text-[11px] text-muted-foreground">
                  La casa revisa tu solicitud, acuerda el precio contigo y tu orden queda aquí con su estado.
                </p>
              </div>
            )}
          </Card>
        ))}
      </div>

      <div>
        <h2 className="font-semibold mb-3">Mis servicios contratados</h2>
        {cargando ? (
          <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
        ) : !ordenes || ordenes.mias.length === 0 ? (
          <p className="text-sm text-muted-foreground">Todavía no solicitas ningún servicio de la casa.</p>
        ) : (
          <div className="space-y-2">
            {ordenes.mias.map((o) => (
              <Card key={o.id} className="p-4 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <span className="font-medium text-sm">{o.nombreServicio}</span>
                <Badge variant="outline">{ESTADO_LABEL[o.estado]}</Badge>
                <span className="text-xs text-muted-foreground">{fechaCorta(o.creada)}</span>
                {o.precioAcordado !== null && (
                  <span className="text-xs">Precio acordado: ${o.precioAcordado.toLocaleString("es-MX")} MXN</span>
                )}
                {o.entrega && (
                  <span className="text-xs">
                    Entrega:{" "}
                    {o.entrega.startsWith("http") ? (
                      <a href={o.entrega} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                        {o.entrega}
                      </a>
                    ) : (
                      o.entrega
                    )}
                  </span>
                )}
              </Card>
            ))}
          </div>
        )}
      </div>

      {esAdmin && ordenes?.deLaCasa && (
        <div>
          <h2 className="font-semibold mb-1">Órdenes de la casa</h2>
          <p className="text-xs text-muted-foreground mb-3">Vista de administrador: todas las solicitudes de los clientes.</p>
          {ordenes.deLaCasa.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin órdenes todavía.</p>
          ) : (
            <div className="space-y-2">
              {ordenes.deLaCasa.map((o) => {
                const ed = edicion[o.id] ?? {
                  estado: o.estado,
                  entrega: o.entrega,
                  precio: o.precioAcordado?.toString() ?? "",
                };
                const setEd = (parche: Partial<typeof ed>) =>
                  setEdicion((prev) => ({ ...prev, [o.id]: { ...ed, ...parche } }));
                return (
                  <Card key={o.id} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium text-sm">{o.nombreServicio}</span>
                      <span className="text-xs text-muted-foreground">{o.dueno ?? "—"}</span>
                      <span className="text-xs text-muted-foreground">{fechaCorta(o.creada)}</span>
                      <Badge variant="outline">{ESTADO_LABEL[o.estado]}</Badge>
                    </div>
                    {o.notas && <p className="text-xs text-muted-foreground whitespace-pre-wrap">{o.notas}</p>}
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={ed.estado}
                        onChange={(e) => setEd({ estado: e.target.value })}
                        className="h-9 rounded-md border bg-background px-2 text-sm"
                      >
                        <option value="solicitada">Solicitada</option>
                        <option value="en_produccion">En producción</option>
                        <option value="entregada">Entregada</option>
                        <option value="cancelada">Cancelada</option>
                      </select>
                      <Input
                        value={ed.precio}
                        onChange={(e) => setEd({ precio: e.target.value })}
                        placeholder="Precio acordado (MXN)"
                        inputMode="decimal"
                        className="w-44"
                      />
                      <Input
                        value={ed.entrega}
                        onChange={(e) => setEd({ entrega: e.target.value })}
                        placeholder="Entrega (link o nota)"
                        className="flex-1 min-w-48"
                      />
                      <Button size="sm" onClick={() => void guardarOrden(o)}>
                        Guardar
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
