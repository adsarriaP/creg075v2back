import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CorreoAdjuntoPayload, EmcaliMailService } from './emcali-mail.service';
import {
  buildEmcaliMailHtml,
  buildEmcaliMailSubject,
  buildFlujoEtapasBody,
  buildNotificacionProcesoBody,
  buildFactibilidadDocumentosDevueltosBody,
  buildSolicitudDevueltaBody,
  buildSolicitudRechazadaBody,
  getAppLogoUrl,
} from './emcali-mail.template';
import {
  ROLES_CORREO_ADMIN,
  ROLES_CORREO_JEFE,
} from '../proyectos/proyectos-roles.catalog';

const FLUJO_ETAPAS = {
  solicitud: { nombre: 'Solicitud del servicio', paso: 1 },
  factibilidad: { nombre: 'Diseño y factibilidad del servicio', paso: 2 },
  revision: { nombre: 'Supervisión y aprobación', paso: 3 },
  ejecucion: { nombre: 'Ejecución de obras', paso: 4 },
  puesta: { nombre: 'Puesta en servicio', paso: 5 },
} as const;
const TOTAL_PASOS = 5;

const CAMPOS_SOLICITUD_LABELS: Record<string, string> = {
  codigo: 'Código',
  nombre: 'Nombre del proyecto',
  tipo_proyecto: 'Tipo de proyecto',
  nivel_tension: 'Nivel de tensión',
  fecha_estimada_operacion: 'Fecha estimada de operación',
  numero_usuarios: 'Número de usuarios',
  carga_total_solicitada_kva: 'Carga total solicitada (kVA)',
  tipo_subestacion: 'Tipo de subestación',
  nodo_referencia: 'Nodo de referencia',
  nombre_solicitante: 'Nombre del solicitante',
  tipo_documento: 'Tipo de documento',
  documento_solicitante: 'Documento',
  tipo_persona: 'Tipo de persona',
  tipo_persona_juridica: 'Tipo de persona jurídica',
  correo_notificacion: 'Correo',
  telefono_solicitante: 'Celular',
  telefono_fijo: 'Teléfono fijo',
  predio_departamento: 'Departamento del predio',
  predio_municipio: 'Municipio del predio',
  predio_comuna: 'Comuna del predio',
  direccion_predio: 'Dirección del predio',
  observaciones: 'Observaciones',
  responsable_emcali: 'Responsable EMCALI',
  fecha_radicado: 'Fecha de solicitud',
};

export type ProyectoMailContext = {
  id: number;
  codigo: string;
  nombre: string;
  solicitante: string | null;
  correo_notificacion: string;
  municipio: string | null;
  tipo_proyecto: string | null;
  responsable_emcali: string | null;
};

@Injectable()
export class ProyectosNotificacionesService {
  private readonly logger = new Logger(ProyectosNotificacionesService.name);

  constructor(
    private readonly mail: EmcaliMailService,
    private readonly dataSource: DataSource,
  ) {}

  private esEmail(valor: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(valor || '').trim());
  }

  private getFrontBaseUrl(): string {
    return String(process.env.APP_PUBLIC_URL || process.env.FRONT_PUBLIC_URL || '')
      .trim()
      .replace(/\/$/, '');
  }

  private linkCorreccionPortal(): string {
    const base = this.getFrontBaseUrl();
    return base ? `${base}/proyectos/crear/correccion` : '/proyectos/crear/correccion';
  }

  private linkEstadoPortal(): string {
    const base = this.getFrontBaseUrl();
    return base ? `${base}/proyectos/crear/estado` : '/proyectos/crear/estado';
  }

  private emailsDesdeEnv(clave: string): string[] {
    const raw = String(process.env[clave] || '').trim();
    if (!raw) return [];
    return raw
      .split(/[,;]/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => this.esEmail(e));
  }

  /** Correos de usuarios activos con el rol indicado en proyectos_roles_usuarios. */
  async emailsPorRoles(rolesDb: string[]): Promise<string[]> {
    const roles = [...new Set(rolesDb.map((r) => String(r || '').toLowerCase().trim()).filter(Boolean))];
    if (!roles.length) return [];
    const placeholders = roles.map(() => '?').join(',');
    const rows = await this.dataSource.query(
      `SELECT DISTINCT LOWER(TRIM(u.correo)) AS correo
       FROM usuarios u
       INNER JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
       WHERE LOWER(TRIM(r.rol)) IN (${placeholders})
         AND TRIM(u.correo) <> ''`,
      roles,
    );
    const emails = (rows || [])
      .map((x: { correo?: string }) => String(x.correo || '').trim().toLowerCase())
      .filter((e: string) => this.esEmail(e));
    return [...new Set<string>(emails)];
  }

  private async destinatariosJefe(): Promise<string[]> {
    const porRol = await this.emailsPorRoles([...ROLES_CORREO_JEFE]);
    if (porRol.length) return porRol;
    const fallback = this.emailsDesdeEnv('EMCALI_JEFE_PROYECTOS_EMAILS');
    if (fallback.length) {
      this.logger.warn(
        'No hay usuarios con rol jefe; usando EMCALI_JEFE_PROYECTOS_EMAILS como respaldo.',
      );
    }
    return fallback;
  }

  private async destinatariosAdmin(): Promise<string[]> {
    const porRol = await this.emailsPorRoles([...ROLES_CORREO_ADMIN]);
    const env = this.emailsDesdeEnv('EMCALI_NOTIFICACIONES_ADMIN_EMAILS');
    return [...new Set([...porRol, ...env])];
  }

  private ccResponsable(ctx: ProyectoMailContext): string[] {
    const r = String(ctx.responsable_emcali || '').trim();
    return this.esEmail(r) ? [r] : [];
  }

  private safe(fn: () => Promise<void>): void {
    void fn().catch((err) => {
      this.logger.warn(
        `Notificación por correo omitida: ${err?.message || JSON.stringify(err)}`,
      );
    });
  }

  private async enviarVarios(
    destinatarios: string[],
    params: {
      subject: string;
      title: string;
      subtitle: string;
      bodyHtml: string;
      cc?: string[];
      attachments?: CorreoAdjuntoPayload[];
    },
  ): Promise<void> {
    const unicos = [...new Set(destinatarios.filter((e) => this.esEmail(e)))];
    if (!unicos.length) return;
    const html = buildEmcaliMailHtml({
      title: params.title,
      subtitle: params.subtitle,
      bodyHtml: params.bodyHtml,
      logoUrl: getAppLogoUrl(),
    });
    const cc = (params.cc || []).filter((e) => this.esEmail(e));
    for (const to of unicos) {
      await this.mail.enviarCorreo({
        to,
        subject: params.subject,
        html,
        cc: cc.length ? cc : undefined,
        attachments: params.attachments,
      });
    }
  }

  private async enviarSolicitante(
    ctx: ProyectoMailContext,
    params: {
      subject: string;
      title: string;
      subtitle: string;
      bodyHtml: string;
      ccExtra?: string[];
      attachments?: CorreoAdjuntoPayload[];
    },
  ): Promise<void> {
    const to = String(ctx.correo_notificacion || '').trim().toLowerCase();
    if (!this.esEmail(to)) {
      this.logger.warn(`Proyecto ${ctx.codigo}: sin correo de notificación válido.`);
      return;
    }
    const cc = [...new Set([...this.ccResponsable(ctx), ...(params.ccExtra || [])])];
    await this.enviarVarios([to], { ...params, cc });
  }

  async cargarProyecto(proyectoId: number): Promise<ProyectoMailContext | null> {
    const rows = await this.dataSource.query(
      `SELECT id, codigo, nombre, solicitante, correo_notificacion, municipio, tipo_proyecto, responsable_emcali
       FROM proyectos_creg075 WHERE id = ? LIMIT 1`,
      [proyectoId],
    );
    const p = rows?.[0];
    if (!p) return null;
    return {
      id: Number(p.id),
      codigo: String(p.codigo || ''),
      nombre: String(p.nombre || ''),
      solicitante: p.solicitante != null ? String(p.solicitante) : null,
      correo_notificacion: String(p.correo_notificacion || '').trim().toLowerCase(),
      municipio: p.municipio != null ? String(p.municipio) : null,
      tipo_proyecto: p.tipo_proyecto != null ? String(p.tipo_proyecto) : null,
      responsable_emcali: p.responsable_emcali != null ? String(p.responsable_emcali) : null,
    };
  }

  notificarCreacion(params: {
    to: string;
    codigo: string;
    nombre: string;
    solicitante?: string;
    municipio?: string;
    tipoProyecto?: string;
    cc?: string[];
  }): void {
    this.safe(async () => {
      const to = String(params.to || '').trim().toLowerCase();
      if (!this.esEmail(to)) return;
      await this.mail.enviarConfirmacionDatosBasicos({
        to,
        codigo: params.codigo,
        nombre: params.nombre,
        solicitante: params.solicitante,
        correo: to,
        municipio: params.municipio,
        tipoProyecto: params.tipoProyecto,
        cc: params.cc,
      });
    });
  }

  private parseObservacionesSolicitud(observacionesRaw?: string | null): {
    obs: string;
    editableFields: string[];
  } {
    let obs = '';
    let editableFields: string[] = [];
    if (!observacionesRaw) return { obs, editableFields };
    try {
      const parsed =
        typeof observacionesRaw === 'string'
          ? JSON.parse(observacionesRaw)
          : observacionesRaw;
      obs = String(parsed?.revision_observaciones || '').trim();
      editableFields = Array.isArray(parsed?.editable_fields)
        ? parsed.editable_fields.filter((f: unknown) => typeof f === 'string')
        : [];
    } catch {
      /* ignore */
    }
    return { obs, editableFields };
  }

  notificarSolicitudDecision(
    proyectoId: number,
    decision: string,
    observacionesRaw?: string | null,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const codigo = ctx.codigo;
      const { obs, editableFields } = this.parseObservacionesSolicitud(observacionesRaw);

      if (decision === 'Aprobado') {
        await this.enviarSolicitante(ctx, {
          subject: buildEmcaliMailSubject('Solicitud aprobada', codigo),
          title: 'Su solicitud fue aprobada',
          subtitle: 'NOTIFICACIÓN DE PROCESO',
          bodyHtml: buildNotificacionProcesoBody({
            mensaje:
              'Su solicitud de proyecto fue <strong>aprobada</strong> por el equipo de proyectos EMCALI. Debe ingresar al portal de corrección y cargar la <strong>documentación de gestión documental</strong> (checklist de conexiones complejas) para continuar el trámite. El plano en AutoCAD se solicitará en el paso de diseño, después de asignar el diseñador.',
            codigo,
            nombre: ctx.nombre,
            accion: 'Solicitud del servicio — Aprobada',
            etapaFlujoHtml: buildFlujoEtapasBody({
              etapaCompletada: FLUJO_ETAPAS.solicitud.nombre,
              etapaSiguiente: 'Gestión documental de diseño',
              pasoActual: FLUJO_ETAPAS.solicitud.paso,
              totalPasos: TOTAL_PASOS,
            }),
            link: this.linkCorreccionPortal(),
            linkTexto: 'Ir a cargar documentación',
          }),
        });
        return;
      }

      if (decision === 'Devuelto') {
        const camposLabels = editableFields.map(
          (k) => CAMPOS_SOLICITUD_LABELS[k] || k,
        );
        await this.enviarSolicitante(ctx, {
          subject: buildEmcaliMailSubject('Solicitud devuelta para corrección', codigo),
          title: 'Debe corregir y reenviar su solicitud',
          subtitle: 'NOTIFICACIÓN DE PROCESO',
          bodyHtml: buildSolicitudDevueltaBody({
            codigo,
            nombre: ctx.nombre,
            observaciones: obs,
            camposLabels,
            linkCorreccion: this.linkCorreccionPortal(),
          }),
        });
        return;
      }

      if (decision === 'Rechazado') {
        await this.enviarSolicitante(ctx, {
          subject: buildEmcaliMailSubject('Solicitud rechazada', codigo),
          title: 'Su solicitud fue rechazada y descartada',
          subtitle: 'NOTIFICACIÓN DE PROCESO',
          bodyHtml: buildSolicitudRechazadaBody({
            codigo,
            nombre: ctx.nombre,
            observaciones: obs,
            linkEstado: this.linkEstadoPortal(),
          }),
        });
      }
    });
  }

  notificarGestionDocumentalDecision(
    proyectoId: number,
    decision: string,
    resena?: string,
    documentosDevueltos?: Array<{ tipo: string; etiqueta: string; observacion: string }>,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      if (decision === 'Aprobado') {
        await this.enviarSolicitante(ctx, {
          subject: buildEmcaliMailSubject('Gestión documental aprobada', ctx.codigo),
          title: 'Gestión documental aprobada',
          subtitle: 'NOTIFICACIÓN DE PROCESO',
          bodyHtml: buildNotificacionProcesoBody({
            mensaje:
              'EMCALI <strong>aprobó la gestión documental</strong> de su proyecto. El trámite continúa con la <strong>asignación del diseñador</strong>; luego podrá cargar el <strong>plano</strong> y el <strong>presupuesto de diseño</strong> por el portal.',
            codigo: ctx.codigo,
            nombre: ctx.nombre,
            detalle: resena,
            accion: 'Gestión documental — Aprobada',
            link: this.linkEstadoPortal(),
            linkTexto: 'Consultar estado del trámite',
          }),
        });
        return;
      }

      const docs = documentosDevueltos?.length ? documentosDevueltos : [];
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Gestión documental devuelta', ctx.codigo),
        title: 'Debe corregir la gestión documental',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildFactibilidadDocumentosDevueltosBody({
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          observacionesGenerales: resena,
          documentos: docs.map((d) => ({
            etiqueta: d.etiqueta,
            observacion: d.observacion,
          })),
          linkCorreccion: this.linkCorreccionPortal(),
        }),
      });
    });
  }

  notificarFactibilidadDecision(
    proyectoId: number,
    decision: string,
    resena?: string,
    documentosDevueltos?: Array<{ tipo: string; etiqueta: string; observacion: string }>,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const aprobado = decision === 'Aprobado';
      if (aprobado) {
        await this.enviarSolicitante(ctx, {
          subject: buildEmcaliMailSubject('Documentación aprobada - avanza a diseño', ctx.codigo),
          title: 'Documentación de solicitud aprobada',
          subtitle: 'NOTIFICACIÓN DE PROCESO',
          bodyHtml: buildNotificacionProcesoBody({
            mensaje:
              'La <strong>documentación de su solicitud</strong> (cédula y documentos de soporte) fue revisada y <strong>aprobada</strong>. El trámite continúa en la etapa de <strong>diseño</strong>.',
            codigo: ctx.codigo,
            nombre: ctx.nombre,
            accion: 'Factibilidad documental — Aprobada',
            etapaFlujoHtml: buildFlujoEtapasBody({
              etapaCompletada: 'Revisión documental de la solicitud',
              etapaSiguiente: FLUJO_ETAPAS.factibilidad.nombre,
              pasoActual: 2,
              totalPasos: TOTAL_PASOS,
            }),
            link: this.linkEstadoPortal(),
            linkTexto: 'Consultar estado del trámite',
          }),
        });
        return;
      }

      const docs =
        documentosDevueltos && documentosDevueltos.length
          ? documentosDevueltos
          : [];
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Debe corregir documentos de la solicitud', ctx.codigo),
        title: 'Documentos devueltos para corrección',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildFactibilidadDocumentosDevueltosBody({
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          observacionesGenerales: resena,
          documentos: docs.map((d) => ({
            etiqueta: d.etiqueta,
            observacion: d.observacion,
          })),
          linkCorreccion: this.linkCorreccionPortal(),
        }),
      });
    });
  }

  notificarSupervisionDocumentoRechazado(
    proyectoId: number,
    etiquetaDocumento: string,
    observacion: string,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Documento rechazado en supervisión', ctx.codigo),
        title: 'Documento devuelto en supervisión y aprobación',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildFactibilidadDocumentosDevueltosBody({
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          observacionesGenerales:
            'Un revisor de EMCALI rechazó un documento de la etapa de supervisión. Debe corregirlo y volver a cargarlo por el portal.',
          documentos: [
            {
              etiqueta: etiquetaDocumento,
              observacion: observacion || 'Sin observación detallada.',
            },
          ],
          linkCorreccion: this.linkCorreccionPortal(),
        }),
      });
    });
  }

  notificarSupervisionDocumentosDevueltos(
    proyectoId: number,
    documentos: Array<{ tipo: string; etiqueta: string; observacion: string }>,
    observacionGeneral?: string,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      if (!documentos.length) return;
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Supervisión: documentos a corregir', ctx.codigo),
        title: 'Documentos devueltos en supervisión',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildFactibilidadDocumentosDevueltosBody({
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          observacionesGenerales: observacionGeneral,
          documentos: documentos.map((d) => ({
            etiqueta: d.etiqueta,
            observacion: d.observacion,
          })),
          linkCorreccion: this.linkCorreccionPortal(),
        }),
      });
    });
  }

  notificarDisenoRevision(
    proyectoId: number,
    decision: string,
    observacion?: string,
    documentosDevueltos?: string[],
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const devuelto = decision === 'Devuelto';
      const docs = (documentosDevueltos || []).filter((d) => d === 'plano' || d === 'presupuesto');
      const etiquetas = docs.map((d) => (d === 'plano' ? 'plano' : 'presupuesto')).join(' y ');
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject(
          `Revisión de diseño ${devuelto ? 'con observaciones' : 'aprobada'}`,
          ctx.codigo,
        ),
        title: devuelto ? 'Diseño devuelto con observaciones' : 'Diseño aprobado en revisión',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: devuelto
            ? `En la revisión de <strong>diseño</strong> se devolvió: <strong>${etiquetas || 'documentación'}</strong>. En el portal de corrección solo podrá volver a cargar ${docs.length === 1 ? 'ese documento' : 'los documentos indicados'}.`
            : 'La revisión de <strong>diseño</strong> fue aprobada. Debe cargar la <strong>carta remisoria al jefe de la unidad de PMT</strong> y el <strong>comprobante de pago diseño</strong> por el portal de corrección.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          detalle: observacion,
          accion: `Revisión de diseño — ${decision}`,
          link: this.linkCorreccionPortal(),
          linkTexto: 'Portal de corrección y cargue de documentos',
        }),
      });
    });
  }

  procesarCambioRevisionChecklist(
    proyectoId: number,
    prevCk: Record<string, any>,
    nextCk: Record<string, any>,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;

      const prevRw = String(prevCk?.redisenno_workflow?.estado || '').trim();
      const nextRw = String(nextCk?.redisenno_workflow?.estado || '').trim();
      if (prevRw !== 'pendiente_admin' && nextRw === 'pendiente_admin') {
        const admins = await this.destinatariosAdmin();
        const motivo = String(nextCk?.redisenno_workflow?.motivo || '').trim();
        await this.enviarVarios(admins, {
          subject: buildEmcaliMailSubject('Rediseño pendiente de aprobación', ctx.codigo),
          title: 'Solicitud de rediseño',
          subtitle: 'NOTIFICACIÓN INTERNA',
          bodyHtml: buildNotificacionProcesoBody({
            mensaje:
              'Se solicitó volver a la fase de <strong>diseño (rediseño)</strong>. Requiere aprobación del administrador en el módulo de proyectos.',
            codigo: ctx.codigo,
            nombre: ctx.nombre,
            detalle: motivo,
            accion: 'Rediseño — Pendiente administrador',
          }),
        });
      }

      const prevSup = Array.isArray(prevCk?.supervision_workflow?.trazabilidad)
        ? prevCk.supervision_workflow.trazabilidad.length
        : 0;
      const nextSupArr = Array.isArray(nextCk?.supervision_workflow?.trazabilidad)
        ? nextCk.supervision_workflow.trazabilidad
        : [];
      if (nextSupArr.length > prevSup) {
        const last = nextSupArr[nextSupArr.length - 1];
        const decision = String(last?.decision || '').trim();
        const obs = String(last?.observacion || '').trim();
        if (decision) {
          const devuelto = decision === 'Devuelto';
          if (devuelto) {
            const rechazados: Array<{ tipo: string; etiqueta: string; observacion: string }> = [];
            for (const [key, val] of Object.entries(nextCk || {})) {
              if (!key.startsWith('doc_validation__')) continue;
              const v = val as Record<string, any>;
              if (String(v?.estado || '') !== 'Desaprobado') continue;
              const suffix = key.replace('doc_validation__', '');
              const tipo = suffix.startsWith('revision_doc_')
                ? suffix
                : `revision_doc_${suffix}`;
              rechazados.push({
                tipo,
                etiqueta: tipo.replace(/_/g, ' '),
                observacion: String(v?.observacion || '').trim(),
              });
            }
            if (rechazados.length) {
              /* Correo por documento ya enviado al rechazar en el validador. */
            } else {
              await this.enviarSolicitante(ctx, {
                subject: buildEmcaliMailSubject('Supervisión devuelta', ctx.codigo),
                title: 'Supervisión devuelta con observaciones',
                subtitle: 'NOTIFICACIÓN DE PROCESO',
                bodyHtml: buildNotificacionProcesoBody({
                  mensaje:
                    'La <strong>supervisión</strong> fue devuelta. Revise las observaciones en el portal de corrección.',
                  codigo: ctx.codigo,
                  nombre: ctx.nombre,
                  detalle: obs,
                  accion: 'Supervisión — Devuelto',
                  link: this.linkCorreccionPortal(),
                  linkTexto: 'Ir al portal de corrección',
                }),
              });
            }
          } else {
            await this.enviarSolicitante(ctx, {
              subject: buildEmcaliMailSubject('Supervisión aprobada', ctx.codigo),
              title: 'Supervisión aprobada',
              subtitle: 'NOTIFICACIÓN DE PROCESO',
              bodyHtml: buildNotificacionProcesoBody({
                mensaje:
                  'La <strong>supervisión</strong> fue aprobada. El proyecto avanza a la siguiente etapa.',
                codigo: ctx.codigo,
                nombre: ctx.nombre,
                detalle: obs,
                accion: 'Supervisión — Aprobado',
                etapaFlujoHtml: buildFlujoEtapasBody({
                  etapaCompletada: FLUJO_ETAPAS.revision.nombre,
                  etapaSiguiente: FLUJO_ETAPAS.ejecucion.nombre,
                  pasoActual: FLUJO_ETAPAS.revision.paso,
                  totalPasos: TOTAL_PASOS,
                }),
                link: this.linkEstadoPortal(),
                linkTexto: 'Consultar estado',
              }),
            });
          }
        }
      }

      const prevCarta = String(prevCk?.carta_remisoria_jefe?.estado || '').trim();
      const nextCarta = String(nextCk?.carta_remisoria_jefe?.estado || '').trim();
      if (prevCarta !== nextCarta && nextCarta) {
        if (nextCarta === 'pendiente_carga_solicitante') {
          await this.enviarSolicitante(ctx, {
            subject: buildEmcaliMailSubject('Cargue carta remisoria y comprobante de pago', ctx.codigo),
            title: 'Debe cargar documentos para el jefe de proyectos',
            subtitle: 'NOTIFICACIÓN DE PROCESO',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'La <strong>liquidación de diseño</strong> fue enviada. Tras realizar el pago, cargue por el portal de corrección la <strong>carta remisoria al jefe de la unidad de PMT</strong> y el <strong>comprobante de pago diseño</strong>.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Carta remisoria y comprobante — Pendiente de carga',
              link: this.linkCorreccionPortal(),
              linkTexto: 'Cargar documentos en el portal',
            }),
          });
        } else if (nextCarta === 'pendiente_jefe') {
          const jefes = await this.destinatariosJefe();
          await this.enviarVarios(jefes, {
            subject: buildEmcaliMailSubject(
              'Carta remisoria y comprobante pendientes de aprobación',
              ctx.codigo,
            ),
            title: 'Documentos para revisión del jefe',
            subtitle: 'NOTIFICACIÓN INTERNA',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'El solicitante cargó la <strong>carta remisoria</strong> y el <strong>comprobante de pago diseño</strong>. Requiere su aprobación o rechazo en el menú «Asignación interventor».',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Carta remisoria y comprobante — Pendiente asignación interventor',
              link: this.getFrontBaseUrl()
                ? `${this.getFrontBaseUrl()}/proyectos-asignacion-interventor`
                : undefined,
              linkTexto: 'Ir a asignación interventor',
            }),
          });
          await this.enviarSolicitante(ctx, {
            subject: buildEmcaliMailSubject('Documentos en revisión', ctx.codigo),
            title: 'Carta remisoria y comprobante recibidos',
            subtitle: 'NOTIFICACIÓN DE PROCESO',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'Recibimos su <strong>carta remisoria</strong> y <strong>comprobante de pago diseño</strong>. Están en revisión para la asignación del interventor; le notificaremos el resultado.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Carta remisoria y comprobante — En revisión',
              link: this.linkEstadoPortal(),
              linkTexto: 'Consultar estado',
            }),
          });
        }
      }

      const prevGc = String(prevCk?.grandes_clientes_workflow?.estado || '').trim();
      const nextGc = String(nextCk?.grandes_clientes_workflow?.estado || '').trim();
      if (prevGc !== nextGc && nextGc) {
        if (nextGc === 'pendiente_documentos_solicitante') {
          await this.enviarSolicitante(ctx, {
            subject: buildEmcaliMailSubject('Grandes clientes: cargue documentos requeridos', ctx.codigo),
            title: 'Cargue documentos para grandes clientes',
            subtitle: 'NOTIFICACIÓN DE PROCESO',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'La solicitud de <strong>grandes clientes</strong> fue aprobada. Debe cargar en el portal de corrección el <strong>certificado de tradición</strong> y la <strong>declaración de cumplimiento de deudas</strong>.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Grandes clientes — Pendiente documentos del solicitante',
              link: this.linkCorreccionPortal(),
              linkTexto: 'Ir al portal de corrección',
            }),
          });
        } else if (nextGc === 'solicitud_devuelta') {
          await this.enviarSolicitante(ctx, {
            subject: buildEmcaliMailSubject('Grandes clientes: solicitud devuelta', ctx.codigo),
            title: 'Debe corregir la solicitud de grandes clientes',
            subtitle: 'NOTIFICACIÓN DE PROCESO',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'La <strong>solicitud de grandes clientes</strong> fue devuelta. Vuelva a cargar el documento de solicitud en el portal de corrección según las observaciones indicadas.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Grandes clientes — Solicitud devuelta',
              link: this.linkCorreccionPortal(),
              linkTexto: 'Ir al portal de corrección',
            }),
          });
        } else if (nextGc === 'solicitud_recargada_pendiente_revision') {
          const admins = await this.destinatariosAdmin();
          const jefes = await this.destinatariosJefe();
          await this.enviarVarios([...new Set([...admins, ...jefes])], {
            subject: buildEmcaliMailSubject('Grandes clientes: solicitud recargada', ctx.codigo),
            title: 'Solicitud de grandes clientes recargada',
            subtitle: 'NOTIFICACIÓN INTERNA',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'El solicitante volvió a cargar la <strong>solicitud de grandes clientes</strong>. Debe revisarla y registrar la decisión.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Grandes clientes — Pendiente revisión de solicitud',
            }),
          });
        } else if (nextGc === 'documentos_recibidos_pendiente_provisional') {
          const admins = await this.destinatariosAdmin();
          const jefes = await this.destinatariosJefe();
          await this.enviarVarios([...new Set([...admins, ...jefes])], {
            subject: buildEmcaliMailSubject(
              'Grandes clientes: documentos recibidos para aprobación provisional',
              ctx.codigo,
            ),
            title: 'Pendiente aprobación provisional',
            subtitle: 'NOTIFICACIÓN INTERNA',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'El solicitante cargó los documentos de grandes clientes. Debe registrar la <strong>aprobación provisional</strong> y cargar el soporte de validación provisional.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Grandes clientes — Pendiente aprobación provisional',
            }),
          });
        } else if (nextGc === 'aprobado_provisional') {
          await this.enviarSolicitante(ctx, {
            subject: buildEmcaliMailSubject(
              'Grandes clientes: aprobación provisional registrada',
              ctx.codigo,
            ),
            title: 'Aprobación provisional registrada',
            subtitle: 'NOTIFICACIÓN DE PROCESO',
            bodyHtml: buildNotificacionProcesoBody({
              mensaje:
                'Se registró la <strong>aprobación provisional</strong> del proceso de grandes clientes.',
              codigo: ctx.codigo,
              nombre: ctx.nombre,
              accion: 'Grandes clientes — Aprobado provisional',
              link: this.linkEstadoPortal(),
              linkTexto: 'Consultar estado',
            }),
          });
        }
      }
    });
  }

  notificarRedisennoResolucion(
    proyectoId: number,
    decision: 'aprobado' | 'rechazado',
    comentario?: string,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const ok = decision === 'aprobado';
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject(`Rediseño ${ok ? 'autorizado' : 'no autorizado'}`, ctx.codigo),
        title: ok ? 'Rediseño autorizado' : 'Rediseño no autorizado',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: ok
            ? 'El administrador <strong>autorizó el rediseño</strong>. Puede cargar el nuevo plano de diseño en el portal de corrección.'
            : 'El administrador <strong>no autorizó el rediseño</strong> en este momento.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          detalle: comentario,
          accion: `Rediseño — ${ok ? 'Aprobado' : 'Rechazado'}`,
          link: ok ? this.linkCorreccionPortal() : this.linkEstadoPortal(),
          linkTexto: ok ? 'Portal de corrección' : 'Consultar estado',
        }),
      });
    });
  }

  notificarCartaRemisoriaJefe(
    proyectoId: number,
    decision: 'aprobado' | 'rechazado',
    comentario?: string,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const ok = decision === 'aprobado';
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject(
          `Documentos jefe ${ok ? 'aprobados' : 'rechazados'}`,
          ctx.codigo,
        ),
        title: ok ? 'Carta remisoria y comprobante aprobados' : 'Documentos rechazados por el jefe',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: ok
            ? 'Se <strong>aprobó la carta remisoria y el comprobante de pago diseño</strong>. El trámite continúa con la asignación del interventor.'
            : 'Se <strong>rechazó la carta remisoria y/o el comprobante de pago diseño</strong>. Debe revisar las observaciones y volver a cargar ambos documentos por el portal de corrección.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          detalle: comentario,
          accion: `Carta remisoria y comprobante — ${ok ? 'Aprobados' : 'Rechazados'}`,
          link: ok ? this.linkEstadoPortal() : this.linkCorreccionPortal(),
          linkTexto: ok ? 'Consultar estado' : 'Volver a cargar documentos',
        }),
      });
    });
  }

  procesarCambioEjecucionChecklist(
    proyectoId: number,
    prevCk: Record<string, any>,
    nextCk: Record<string, any>,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const prevLen = Array.isArray(prevCk?.ejecucion_workflow?.trazabilidad)
        ? prevCk.ejecucion_workflow.trazabilidad.length
        : 0;
      const nextArr = Array.isArray(nextCk?.ejecucion_workflow?.trazabilidad)
        ? nextCk.ejecucion_workflow.trazabilidad
        : [];
      if (nextArr.length <= prevLen) return;
      const last = nextArr[nextArr.length - 1];
      const decision = String(last?.decision || '').trim();
      const obs = String(last?.observacion || '').trim();
      if (!decision) return;
      const devuelto = decision === 'Devuelto';
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject(
          `Ejecución de obras ${devuelto ? 'devuelta' : 'aprobada'}`,
          ctx.codigo,
        ),
        title: devuelto
          ? 'Ejecución de obras devuelta'
          : 'Ejecución de obras aprobada',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: devuelto
            ? 'La etapa de <strong>ejecución de obras</strong> fue devuelta con observaciones.'
            : 'La etapa de <strong>ejecución de obras</strong> fue aprobada.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          detalle: obs,
          accion: `Ejecución de obras — ${decision}`,
          link: this.linkEstadoPortal(),
          linkTexto: 'Consultar estado',
        }),
      });
    });
  }

  notificarJefePendienteAsignacionDisenador(
    proyectoId: number,
    origen: 'solicitud' | 'factibilidad' = 'factibilidad',
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const jefes = await this.destinatariosJefe();
      const admins = await this.destinatariosAdmin();
      const destinos = [...new Set([...jefes, ...admins])];
      if (!destinos.length) return;
      const mensajeSolicitud =
        'La <strong>solicitud del servicio</strong> fue <strong>aprobada</strong> y el trámite pasó a la etapa de <strong>diseño</strong>. Debe <strong>asignar un diseñador</strong> desde el módulo «Asignación de diseñador» en el menú lateral.';
      const mensajeFactibilidad =
        'La <strong>documentación de la solicitud</strong> fue aprobada. Debe <strong>asignar un diseñador</strong> desde el módulo «Asignación de diseñador» en el menú lateral.';
      await this.enviarVarios(destinos, {
        subject: buildEmcaliMailSubject('Asignar diseñador', ctx.codigo),
        title: 'Proyecto pendiente de asignación de diseñador',
        subtitle: 'NOTIFICACIÓN INTERNA — JEFE DE UNIDAD',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: origen === 'solicitud' ? mensajeSolicitud : mensajeFactibilidad,
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          accion: 'Asignación de diseñador — Pendiente',
          link: this.getFrontBaseUrl()
            ? `${this.getFrontBaseUrl()}/proyectos-asignacion-disenador`
            : undefined,
          linkTexto: 'Ir a asignación de diseñador',
        }),
      });
    });
  }

  notificarDisenadorAsignado(
    proyectoId: number,
    disenadorUsuario: string,
    disenadorNombre: string,
    auto = false,
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const rows = await this.dataSource.query(
        `SELECT correo FROM usuarios WHERE BINARY usuario = BINARY ? LIMIT 1`,
        [disenadorUsuario],
      );
      const correoDis = String(rows?.[0]?.correo || '').trim().toLowerCase();
      const destinos = this.esEmail(correoDis) ? [correoDis] : [];
      if (!destinos.length) return;
      await this.enviarVarios(destinos, {
        subject: buildEmcaliMailSubject('Proyecto asignado para diseño', ctx.codigo),
        title: auto ? 'Proyecto asignado automáticamente' : 'Nuevo proyecto asignado',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: auto
            ? `Se le asignó automáticamente el proyecto <strong>${ctx.codigo}</strong> porque es el único diseñador registrado. Puede iniciar el trabajo en la pestaña <strong>Diseño</strong> del módulo de gestión.`
            : `El jefe de la unidad le asignó el proyecto <strong>${ctx.codigo}</strong>. Inicie el trabajo en la pestaña <strong>Diseño</strong> del módulo de gestión.`,
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          detalle: `Diseñador: ${disenadorNombre} (${disenadorUsuario})`,
          accion: 'Asignación de diseñador',
          etapaFlujoHtml: buildFlujoEtapasBody({
            etapaCompletada: 'Asignación de diseñador',
            etapaSiguiente: FLUJO_ETAPAS.factibilidad.nombre,
            pasoActual: 2,
            totalPasos: TOTAL_PASOS,
          }),
          link: this.linkEstadoPortal(),
          linkTexto: 'Consultar estado del trámite',
        }),
      });
    });
  }

  notificarLiquidacionDisenoEnviada(
    proyectoId: number,
    adjunto: { buffer: Buffer; filename: string; mimeType: string },
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const attachments: CorreoAdjuntoPayload[] = [
        {
          filename: adjunto.filename,
          content: adjunto.buffer.toString('base64'),
          encoding: 'base64',
          contentType: adjunto.mimeType || 'application/pdf',
        },
      ];
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Liquidación de diseño - realice el pago', ctx.codigo),
        title: 'Liquidación de diseño disponible',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje:
            'Adjunto encontrará la <strong>liquidación de diseño</strong> de su proyecto. Realice el pago correspondiente y luego cargue en el portal la <strong>carta remisoria</strong> y el <strong>comprobante de pago diseño</strong>.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          accion: 'Liquidación de diseño — Pendiente de pago',
          link: this.linkCorreccionPortal(),
          linkTexto: 'Ir al portal de corrección',
        }),
        attachments,
      });
    });
  }

  notificarInformeAvanceObraMantenimiento(
    proyectoId: number,
    params: {
      destinatario: string;
      tituloInforme: string;
      buffer: Buffer;
      filename: string;
      mimeType: string;
    },
  ): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      const attachments: CorreoAdjuntoPayload[] = [
        {
          filename: params.filename,
          content: params.buffer.toString('base64'),
          encoding: 'base64',
          contentType: params.mimeType || 'application/pdf',
        },
      ];
      await this.enviarVarios([params.destinatario], {
        subject: buildEmcaliMailSubject('Informe avance de obra', ctx.codigo),
        title: 'Informe de avance de obra — Mantenimiento',
        subtitle: 'NOTIFICACIÓN INTERNA — MANTENIMIENTO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje: `Se cargó el documento <strong>${params.tituloInforme}</strong> en supervisión. El archivo va adjunto para su gestión en <strong>ejecución de obras / mantenimiento</strong>.`,
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          accion: 'Informe avance de obra — Documento recibido',
          link: this.getFrontBaseUrl()
            ? `${this.getFrontBaseUrl()}/proyectos-panel/${proyectoId}`
            : undefined,
          linkTexto: 'Abrir proyecto en gestión',
        }),
        attachments,
      });
    });
  }

  notificarCorreccionRecibida(proyectoId: number): void {
    this.safe(async () => {
      const ctx = await this.cargarProyecto(proyectoId);
      if (!ctx) return;
      await this.enviarSolicitante(ctx, {
        subject: buildEmcaliMailSubject('Correcciones recibidas', ctx.codigo),
        title: 'Correcciones enviadas correctamente',
        subtitle: 'NOTIFICACIÓN DE PROCESO',
        bodyHtml: buildNotificacionProcesoBody({
          mensaje:
            'Recibimos sus <strong>correcciones</strong>. El equipo de proyectos las revisará y le informará el resultado.',
          codigo: ctx.codigo,
          nombre: ctx.nombre,
          accion: 'Corrección de solicitud — Recibida',
          link: this.linkEstadoPortal(),
          linkTexto: 'Consultar estado',
        }),
      });
      const internos = this.emailsDesdeEnv('EMCALI_NOTIFICACIONES_INTERNO_EMAILS');
      if (internos.length) {
        await this.enviarVarios(internos, {
          subject: buildEmcaliMailSubject('Corrección recibida del solicitante', ctx.codigo),
          title: 'Corrección pendiente de validación',
          subtitle: 'NOTIFICACIÓN INTERNA',
          bodyHtml: buildNotificacionProcesoBody({
            mensaje:
              'El solicitante envió <strong>correcciones</strong> a la solicitud. Valide en gestión de proyectos.',
            codigo: ctx.codigo,
            nombre: ctx.nombre,
            accion: 'Corrección — Pendiente de validación',
          }),
        });
      }
    });
  }
}
