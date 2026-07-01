import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CrearProyectoDto } from './dto/crear-proyecto.dto';
import { ProyectosNotificacionesService } from '../mail/proyectos-notificaciones.service';
import { normalizeProyectosRolDb } from './proyectos-roles.catalog';
import {
  EXTENSIONES_GESTION_DOCUMENTAL_PORTAL,
  GESTION_DOCUMENTAL_ITEMS,
  TIPOS_DOC_GESTION_DOCUMENTAL,
} from './gestion-documental.catalog';
import {
  buildTipoInformeAvanceObra,
  esTipoInformeAvanceObra,
  EXTENSIONES_INFORME_AVANCE_OBRA,
} from './informe-avance-obra.catalog';
import { calcularBurdenDesdeEntrada } from './burden-calculo';
import { BURDEN_MEDIDORES_SEED } from './burden-medidores.catalog';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Tipos que solo debe cargar el solicitante (portal público); en gestión queda bloqueado salvo admin. */
const DOCUMENTOS_SOLO_SOLICITANTE_UPLOAD = new Set([
  'factibilidad_plano_diseno',
  'factibilidad_presupuesto_diseno',
  'revision_doc_certificado_libertad',
  'revision_doc_declaracion_cumplimiento_deudas',
  'revision_doc_acta_levantada_terreno',
  'ejecucion_doc_acta_visita',
  'revision_doc_carta_remisoria',
  'revision_doc_comprobante_pago_diseno',
  ...TIPOS_DOC_GESTION_DOCUMENTAL,
]);

@Injectable()
export class ProyectosService implements OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    private readonly notificaciones: ProyectosNotificacionesService,
  ) {}

  private parseChecklistJson(raw: unknown): Record<string, any> {
    if (!raw) return {};
    try {
      return typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw as Record<string, any>) || {};
    } catch {
      return {};
    }
  }

  private parseObservacionesSolicitudEtapa(raw: unknown): {
    revision_observaciones: string;
    editable_fields: string[];
  } {
    if (!raw) return { revision_observaciones: '', editable_fields: [] };
    try {
      const parsed =
        typeof raw === 'string' ? JSON.parse(raw) : (raw as Record<string, unknown>);
      const revision_observaciones = String(
        parsed?.revision_observaciones || '',
      ).trim();
      const editable_fields = Array.isArray(parsed?.editable_fields)
        ? parsed.editable_fields.filter((f: unknown) => typeof f === 'string')
        : [];
      return { revision_observaciones, editable_fields };
    } catch {
      return { revision_observaciones: '', editable_fields: [] };
    }
  }

  private validarDecisionSolicitudServicio(decision: string, observacionesRaw: unknown) {
    if (decision !== 'Devuelto' && decision !== 'Rechazado') return;
    const { revision_observaciones, editable_fields } =
      this.parseObservacionesSolicitudEtapa(observacionesRaw);
    if (!revision_observaciones) {
      throw new BadRequestException(
        'Debe registrar las observaciones de revision antes de devolver o rechazar la solicitud.',
      );
    }
    if (decision === 'Devuelto' && !editable_fields.length) {
      throw new BadRequestException(
        'Al devolver la solicitud debe seleccionar al menos un campo habilitado para correccion del solicitante.',
      );
    }
  }

  async onModuleInit() {
    await this.ensureBurdenHistorialColumn();
    await this.ensureBurdenMedidoresTable();
    if (this.debeAplicarCorreccionEtapasSolicitud()) {
      await this.corregirEtapasSolicitudMarcadasCompletadasSinAprobar();
    }
  }

  private debeAplicarCorreccionEtapasSolicitud(): boolean {
    const raw = String(process.env.BOOTSTRAP_APPLY_DATA_FIXES || 'auto').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'no') return false;
    if (raw === 'true' || raw === '1' || raw === 'force' || raw === 'yes') return true;
    return false;
  }

  /** Proyectos creados antes del fix: solicitud en Completada sin decision Aprobado. */
  private async corregirEtapasSolicitudMarcadasCompletadasSinAprobar() {
    const result = await this.dataSource.query(
      `UPDATE proyectos_creg075_etapas e
       INNER JOIN proyectos_creg075 p ON p.id = e.proyecto_id
       SET e.estado = 'En revision', e.porcentaje = 0
       WHERE e.etapa_key = 'solicitud_servicio'
         AND e.estado = 'Completada'
         AND (p.solicitud_decision IS NULL OR p.solicitud_decision = 'En revision')`,
    );
    const afectados = Number(result?.affectedRows ?? result?.changedRows ?? 0);
    if (afectados > 0) {
      console.log(
        `[ProyectosService] Correccion de etapas solicitud: ${afectados} registro(s) actualizado(s).`,
      );
    }
  }

  private async ensureBurdenHistorialColumn() {
    const rows = await this.dataSource.query(
      `SELECT COUNT(*) AS n
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'proyectos_creg075_puesta_servicio'
         AND COLUMN_NAME = 'burden_historial_json'`,
    );
    if (Number(rows?.[0]?.n || 0) > 0) return;
    await this.dataSource.query(
      `ALTER TABLE proyectos_creg075_puesta_servicio
       ADD COLUMN burden_historial_json LONGTEXT NULL AFTER observacion`,
    );
  }

  private async ensureBurdenMedidoresTable() {
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS burden_medidores_homologados (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre VARCHAR(220) NOT NULL,
        cto_corriente_va DECIMAL(12,6) NOT NULL DEFAULT 0,
        cto_tension_va DECIMAL(12,6) NOT NULL DEFAULT 0,
        activo TINYINT(1) NOT NULL DEFAULT 1,
        orden INT NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_burden_medidor_nombre (nombre)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    const rows = await this.dataSource.query(
      `SELECT COUNT(*) AS n FROM burden_medidores_homologados`,
    );
    if (Number(rows?.[0]?.n || 0) > 0) return;
    let orden = 0;
    for (const m of BURDEN_MEDIDORES_SEED) {
      orden += 1;
      await this.dataSource.query(
        `INSERT INTO burden_medidores_homologados (nombre, cto_corriente_va, cto_tension_va, orden)
         VALUES (?, ?, ?, ?)`,
        [m.nombre, m.cto_corriente_va, m.cto_tension_va, orden],
      );
    }
  }

  private mapBurdenMedidorRow(r: any) {
    return {
      id: String(r.id),
      nombre: String(r.nombre || ''),
      cto_corriente_va: Number(r.cto_corriente_va) || 0,
      cto_tension_va: Number(r.cto_tension_va) || 0,
      activo: Number(r.activo) === 1,
      orden: Number(r.orden) || 0,
    };
  }

  async listarBurdenMedidores(soloActivos = true) {
    await this.ensureBurdenMedidoresTable();
    const sql = soloActivos
      ? `SELECT id, nombre, cto_corriente_va, cto_tension_va, activo, orden
         FROM burden_medidores_homologados WHERE activo = 1 ORDER BY orden ASC, nombre ASC`
      : `SELECT id, nombre, cto_corriente_va, cto_tension_va, activo, orden
         FROM burden_medidores_homologados ORDER BY orden ASC, nombre ASC`;
    const rows = await this.dataSource.query(sql);
    return { medidores: (rows || []).map((r: any) => this.mapBurdenMedidorRow(r)) };
  }

  async crearBurdenMedidor(
    body: { nombre?: string; cto_corriente_va?: number; cto_tension_va?: number },
    jwtUser?: { id_cargo?: number; rol?: string | null },
  ) {
    if (!this.esAdminProyectosJwt(jwtUser)) {
      throw new ForbiddenException('Solo el administrador puede agregar medidores homologados.');
    }
    const nombre = String(body?.nombre || '').trim();
    if (!nombre) throw new BadRequestException('Indique el nombre del medidor.');
    await this.ensureBurdenMedidoresTable();
    const maxOrd = await this.dataSource.query(
      `SELECT COALESCE(MAX(orden), 0) AS m FROM burden_medidores_homologados`,
    );
    const orden = Number(maxOrd?.[0]?.m || 0) + 1;
    await this.dataSource.query(
      `INSERT INTO burden_medidores_homologados (nombre, cto_corriente_va, cto_tension_va, orden)
       VALUES (?, ?, ?, ?)`,
      [
        nombre,
        Number(body?.cto_corriente_va) || 0,
        Number(body?.cto_tension_va) || 0,
        orden,
      ],
    );
    const rows = await this.dataSource.query(
      `SELECT id, nombre, cto_corriente_va, cto_tension_va, activo, orden
       FROM burden_medidores_homologados WHERE nombre = ? LIMIT 1`,
      [nombre],
    );
    return { ok: true, medidor: this.mapBurdenMedidorRow(rows[0]) };
  }

  async actualizarBurdenMedidor(
    id: number,
    body: {
      nombre?: string;
      cto_corriente_va?: number;
      cto_tension_va?: number;
      activo?: boolean;
    },
    jwtUser?: { id_cargo?: number; rol?: string | null },
  ) {
    if (!this.esAdminProyectosJwt(jwtUser)) {
      throw new ForbiddenException('Solo el administrador puede modificar medidores homologados.');
    }
    const rows = await this.dataSource.query(
      `SELECT id FROM burden_medidores_homologados WHERE id = ? LIMIT 1`,
      [id],
    );
    if (!rows?.length) throw new BadRequestException('Medidor no encontrado.');
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body?.nombre !== undefined) {
      sets.push('nombre = ?');
      params.push(String(body.nombre).trim());
    }
    if (body?.cto_corriente_va !== undefined) {
      sets.push('cto_corriente_va = ?');
      params.push(Number(body.cto_corriente_va) || 0);
    }
    if (body?.cto_tension_va !== undefined) {
      sets.push('cto_tension_va = ?');
      params.push(Number(body.cto_tension_va) || 0);
    }
    if (body?.activo !== undefined) {
      sets.push('activo = ?');
      params.push(body.activo ? 1 : 0);
    }
    if (!sets.length) throw new BadRequestException('No hay cambios para guardar.');
    params.push(id);
    await this.dataSource.query(
      `UPDATE burden_medidores_homologados SET ${sets.join(', ')} WHERE id = ?`,
      params,
    );
    const updated = await this.dataSource.query(
      `SELECT id, nombre, cto_corriente_va, cto_tension_va, activo, orden
       FROM burden_medidores_homologados WHERE id = ? LIMIT 1`,
      [id],
    );
    return { ok: true, medidor: this.mapBurdenMedidorRow(updated[0]) };
  }

  async eliminarBurdenMedidor(
    id: number,
    jwtUser?: { id_cargo?: number; rol?: string | null },
  ) {
    if (!this.esAdminProyectosJwt(jwtUser)) {
      throw new ForbiddenException('Solo el administrador puede eliminar medidores homologados.');
    }
    const rows = await this.dataSource.query(
      `SELECT id FROM burden_medidores_homologados WHERE id = ? LIMIT 1`,
      [id],
    );
    if (!rows?.length) throw new BadRequestException('Medidor no encontrado.');
    await this.dataSource.query(`DELETE FROM burden_medidores_homologados WHERE id = ?`, [id]);
    return { ok: true };
  }

  private async calcularBurdenEntrada(entrada: any) {
    const catalogo = (await this.listarBurdenMedidores(false)).medidores;
    const calculado = calcularBurdenDesdeEntrada(entrada, catalogo);
    if (!calculado) {
      const tipo = String(entrada?.tipo || 'tc');
      throw new BadRequestException(
        tipo === 'tt'
          ? 'Revise tensión secundaria y parámetros del transformador de tensión (TT).'
          : 'La corriente secundaria del TC debe ser mayor que cero.',
      );
    }
    return calculado;
  }

  private parseBurdenHistorial(raw: unknown): any[] {
    if (!raw) return [];
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async obtenerBurdenHistorial(proyectoId: number) {
    await this.ensurePuestaServicioRow(proyectoId);
    const rows = await this.dataSource.query(
      `SELECT burden_historial_json FROM proyectos_creg075_puesta_servicio WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    return { historial: this.parseBurdenHistorial(rows?.[0]?.burden_historial_json) };
  }

  private async ensurePuestaServicioRow(proyectoId: number, updatedBy = 'sistema') {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_puesta_servicio WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_puesta_servicio (proyecto_id, proceso_estado, updated_by)
         VALUES (?, 'En revision', ?)`,
        [proyectoId, updatedBy],
      );
    }
  }

  async guardarBurdenCalculo(proyectoId: number, body: any) {
    const entrada = body?.entrada;
    if (!entrada || typeof entrada !== 'object') {
      throw new BadRequestException('Debe enviar la configuración de entrada (entrada).');
    }
    const resultado =
      body?.resultado && typeof body.resultado === 'object'
        ? body.resultado
        : await this.calcularBurdenEntrada(entrada);
    const calculado = await this.calcularBurdenEntrada(entrada);
    if (Math.abs(Number(calculado.burden_total_va) - Number(resultado.burden_total_va)) > 0.001) {
      throw new BadRequestException('Los resultados no coinciden con la fórmula de burden.');
    }

    await this.ensurePuestaServicioRow(proyectoId, body.updated_by || 'sistema');
    const rows = await this.dataSource.query(
      `SELECT burden_historial_json FROM proyectos_creg075_puesta_servicio WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    const historial = this.parseBurdenHistorial(rows?.[0]?.burden_historial_json);
    const registro = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      fecha: new Date().toISOString(),
      usuario: body.updated_by || 'sistema',
      entrada,
      resultado: calculado,
    };
    historial.unshift(registro);
    await this.dataSource.query(
      `UPDATE proyectos_creg075_puesta_servicio SET burden_historial_json = ?, updated_by = ? WHERE proyecto_id = ?`,
      [JSON.stringify(historial), body.updated_by || 'sistema', proyectoId],
    );
    return { ok: true, registro, historial };
  }

  private async ensureCambioRepresentanteTable() {
    await this.dataSource.query(`
      CREATE TABLE IF NOT EXISTS proyectos_cambio_representante_solicitud (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_codigo VARCHAR(40) NOT NULL,
        proyecto_id INT UNSIGNED NULL,
        nombre_solicitante VARCHAR(200) NOT NULL,
        cargo_solicitante VARCHAR(200) NOT NULL,
        cedula_solicitante VARCHAR(32) NOT NULL,
        representante_anterior VARCHAR(200) NOT NULL,
        nuevo_representante VARCHAR(200) NOT NULL,
        cedula_nuevo_representante VARCHAR(32) NOT NULL,
        observaciones TEXT NULL,
        adjuntos_json LONGTEXT NULL,
        estado VARCHAR(32) NOT NULL DEFAULT 'pendiente_admin',
        historial_json LONGTEXT NOT NULL,
        resuelto_at DATETIME NULL,
        resuelto_por VARCHAR(120) NULL,
        comentario_admin TEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY ix_estado (estado),
        KEY ix_proyecto_codigo (proyecto_codigo)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    `);
  }

  private esAdminProyectosJwt(jwtUser?: { id_cargo?: number; rol?: string | null }): boolean {
    if (!jwtUser) return false;
    if (Number(jwtUser.id_cargo) === 1) return true;
    const r = String(jwtUser.rol || '')
      .toLowerCase()
      .trim()
      .normalize('NFD')
      .replace(/\p{M}/gu, '');
    return r.includes('admin') || r === 'administrador';
  }

  private escapePdfText(value: string) {
    return String(value || '')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
  }

  private buildSimplePdf(lines: string[]) {
    const safeLines = lines.slice(0, 120);
    const contentOps = [
      'BT',
      '/F1 10 Tf',
      '50 790 Td',
      ...safeLines.flatMap((line, idx) => (idx === 0 ? [`(${this.escapePdfText(line)}) Tj`] : ['0 -14 Td', `(${this.escapePdfText(line)}) Tj`])),
      'ET',
    ].join('\n');

    const objects = [
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
      '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      `5 0 obj\n<< /Length ${Buffer.byteLength(contentOps, 'utf8')} >>\nstream\n${contentOps}\nendstream\nendobj\n`,
    ];

    let pdf = '%PDF-1.4\n';
    const offsets: number[] = [0];
    objects.forEach((obj) => {
      offsets.push(Buffer.byteLength(pdf, 'utf8'));
      pdf += obj;
    });
    const xrefStart = Buffer.byteLength(pdf, 'utf8');
    pdf += `xref\n0 ${objects.length + 1}\n`;
    pdf += '0000000000 65535 f \n';
    for (let i = 1; i <= objects.length; i += 1) {
      pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
    return Buffer.from(pdf, 'utf8');
  }

  private async generarDocumentoSolicitudCregE1(proyectoId: number) {
    const rows = await this.dataSource.query(
      `SELECT p.codigo, p.nombre, p.solicitante, p.correo_notificacion, p.municipio, p.fecha_radicado,
              e.observaciones
       FROM proyectos_creg075 p
       LEFT JOIN proyectos_creg075_etapas e
         ON e.proyecto_id = p.id AND e.etapa_key = 'solicitud_servicio'
       WHERE p.id = ?
       LIMIT 1`,
      [proyectoId],
    );
    const row = rows?.[0];
    if (!row) throw new BadRequestException('No se pudo generar formato CREG E1: proyecto no encontrado.');

    const { formulario } = this.parseSolicitudPayload(row.observaciones || null);
    const now = new Date();
    const lines = [
      'FORMATO SOLICITUD SERVICIO PUBLICO CREG E1',
      `Fecha generacion: ${now.toISOString()}`,
      '',
      `Codigo proyecto: ${String(row.codigo || '')}`,
      `Nombre proyecto: ${String(row.nombre || '')}`,
      `Solicitante: ${String(formulario?.nombre_solicitante || row.solicitante || '')}`,
      `Documento solicitante: ${String(formulario?.documento_solicitante || '')}`,
      `Tipo proyecto: ${String(formulario?.tipo_proyecto || '')}`,
      `Nivel tension: ${String(formulario?.nivel_tension || '')}`,
      `Municipio: ${String(formulario?.predio_municipio || row.municipio || '')}`,
      `Correo notificacion: ${String(formulario?.correo_notificacion || row.correo_notificacion || '')}`,
      `Fecha radicado: ${String(formulario?.fecha_radicado || row.fecha_radicado || '')}`,
      '',
      'Documento generado automaticamente al aprobar Solicitud del servicio.',
    ];

    const pdfBuffer = this.buildSimplePdf(lines);
    const safeTipo = 'solicitud_formato_creg_e1';
    const uploadsDir = path.join(process.cwd(), 'uploads', 'proyectos', String(proyectoId));
    await fs.mkdir(uploadsDir, { recursive: true });
    const fileName = `${safeTipo}_${Date.now()}.pdf`;
    const fullPath = path.join(uploadsDir, fileName);
    await fs.writeFile(fullPath, pdfBuffer);
    const rutaRelativa = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');

    await this.dataSource.query(
      `INSERT INTO proyectos_creg075_documentos (
        proyecto_id, etapa_key, tipo_documento, nombre_original, nombre_archivo,
        ruta_relativa, mime_type, tamano_bytes, uploaded_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        proyectoId,
        'solicitud_servicio',
        safeTipo,
        'Formato solicitud servicio publico CREG E1.pdf',
        fileName,
        rutaRelativa,
        'application/pdf',
        Number(pdfBuffer.length || 0),
        'sistema',
      ],
    );
  }

  private parseSolicitudPayload(raw: string | null) {
    if (!raw) return { formulario: {}, meta: {} as Record<string, any> };
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.formulario) {
        return { formulario: parsed.formulario || {}, meta: parsed };
      }
      return { formulario: parsed || {}, meta: {} as Record<string, any> };
    } catch {
      return { formulario: {}, meta: {} as Record<string, any> };
    }
  }

  private static readonly TIPOS_DOC_FACTIBILIDAD_SOLICITUD = new Set([
    'solicitud_documento_identidad',
    'solicitud_acreditacion_uso_especial',
  ]);

  /** Plano y presupuesto de diseño: tras gestión documental aprobada y diseñador asignado. */
  private static readonly TIPOS_DOC_DISENO_PORTAL = new Set([
    'factibilidad_plano_diseno',
    'factibilidad_presupuesto_diseno',
  ]);

  private static readonly TIPOS_DOC_GESTION_DOCUMENTAL: Set<string> = new Set(
    TIPOS_DOC_GESTION_DOCUMENTAL,
  );

  /** Grandes clientes: carga del solicitante por portal (certificado, declaración o solicitud devuelta). */
  private static readonly TIPOS_DOC_GRANDES_CLIENTES_PORTAL = new Set([
    'revision_doc_certificado_libertad',
    'revision_doc_declaracion_cumplimiento_deudas',
    'revision_doc_solicitud_grandes_clientes',
  ]);

  /** Liquidación de diseño: carga interna tras aprobar diseño (rol liquidacion_diseno). */
  private static readonly TIPO_DOC_LIQUIDACION_DISENO = 'factibilidad_liquidacion_diseno';

  /** Carta remisoria y comprobante de pago diseño: carga del solicitante tras liquidación enviada. */
  private static readonly TIPOS_DOC_CARTA_REMISORIA_JEFE = [
    'revision_doc_carta_remisoria',
    'revision_doc_comprobante_pago_diseno',
  ] as const;

  private esDocCartaRemisoriaJefePortal(safeTipo: string): boolean {
    return (ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE as readonly string[]).includes(
      safeTipo,
    );
  }

  private cartaRemisoriaJefePermiteCargaPortal(crEst: string): boolean {
    return crEst === 'pendiente_carga_solicitante' || crEst === 'rechazado';
  }

  /** Proyectos anteriores al flujo de liquidación no tienen workflow; se considera cumplido. */
  private liquidacionDisenoCumplida(revCk: Record<string, any>): boolean {
    const lw = revCk?.liquidacion_diseno_workflow || {};
    const st = String(lw?.estado || '').trim();
    if (!st) return true;
    return st === 'enviada';
  }

  private disenoAprobadoDesdeObservaciones(observaciones: string | null | undefined): boolean {
    if (!observaciones || !String(observaciones).trim()) return false;
    try {
      const o = JSON.parse(String(observaciones));
      const diseno = o?.diseno;
      if (String(diseno?.decision || '').trim() === 'Aprobado') return true;
      const traz = Array.isArray(diseno?.trazabilidad) ? diseno.trazabilidad : [];
      const last = traz[traz.length - 1];
      return String(last?.decision || '').trim() === 'Aprobado';
    } catch {
      return false;
    }
  }

  private esLiquidacionDisenoJwt(jwtUser?: { id_cargo?: number; rol?: string | null }): boolean {
    if (this.esAdminProyectosJwt(jwtUser)) return true;
    return normalizeProyectosRolDb(String(jwtUser?.rol || '')) === 'liquidacion_diseno';
  }

  private buildCartaRemisoriaTrasLiquidacion(prev: Record<string, any>): Record<string, any> {
    const st = String(prev?.estado || '').trim();
    if (st === 'pendiente_jefe' || st === 'aprobado' || st === 'pendiente_carga_solicitante') {
      return prev;
    }
    const now = new Date().toISOString();
    const hist = Array.isArray(prev.historial) ? [...prev.historial] : [];
    hist.push({
      fecha: now,
      accion: 'habilitacion_carga',
      detalle:
        'Liquidación de diseño enviada: el solicitante puede cargar la carta remisoria al jefe de la unidad de PMT y el comprobante de pago diseño por el portal público.',
    });
    return {
      ...prev,
      estado: 'pendiente_carga_solicitante',
      habilitado_liquidacion_at: now,
      documentos_requeridos: [...ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE],
      extensiones_carga:
        Array.isArray(prev.extensiones_carga) && prev.extensiones_carga.length
          ? prev.extensiones_carga
          : ['pdf', 'png', 'jpg', 'jpeg'],
      historial: hist,
    };
  }

  private async cartaRemisoriaJefeDocumentosCompletos(
    proyectoId: number,
    cargadosDesde?: string | null,
  ): Promise<boolean> {
    for (const tipo of ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE) {
      const params: unknown[] = [proyectoId, tipo];
      let sql = `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?`;
      if (cargadosDesde) {
        sql += ` AND created_at >= ?`;
        params.push(cargadosDesde);
      }
      sql += ` ORDER BY id DESC LIMIT 1`;
      const docs = await this.dataSource.query(sql, params);
      if (!docs?.length) return false;
    }
    return true;
  }

  private async obtenerUltimosDocumentosCartaRemisoriaJefe(proyectoId: number) {
    const out: Array<{
      tipo: string;
      etiqueta: string;
      id: number;
      nombre_original: string;
      created_at: string | null;
    }> = [];
    for (const tipo of ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE) {
      const rows = await this.dataSource.query(
        `SELECT id, nombre_original, created_at
         FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, tipo],
      );
      if (!rows?.length) continue;
      out.push({
        tipo,
        etiqueta: this.etiquetaDocumentoPublico(tipo),
        id: Number(rows[0].id),
        nombre_original: String(rows[0].nombre_original || tipo),
        created_at: rows[0].created_at != null ? String(rows[0].created_at) : null,
      });
    }
    return out;
  }

  private static readonly RETIE_CANTIDAD_KEYS = [
    'transformadores',
    'medidores',
    'tc',
    'tp',
  ] as const;

  private static readonly RETIE_PREFIJOS: Record<string, string> = {
    transformadores: 'transformador',
    medidores: 'medidor',
    tc: 'tc',
    tp: 'tp',
  };

  private esTipoDocRetie(safeTipo: string): boolean {
    return /^retie_(transformador|medidor|tc|tp)_\d+$/i.test(String(safeTipo || ''));
  }

  private normalizarCantidadesRetie(raw: Record<string, unknown>) {
    const n = (k: string) =>
      Math.max(0, Math.floor(Number(raw?.[k] ?? 0) || 0));
    return {
      transformadores: n('transformadores'),
      medidores: n('medidores'),
      tc: n('tc'),
      tp: n('tp'),
    };
  }

  private buildTiposRetieDesdeCantidades(cantidades: Record<string, number>): string[] {
    const tipos: string[] = [];
    for (const key of ProyectosService.RETIE_CANTIDAD_KEYS) {
      const pref = ProyectosService.RETIE_PREFIJOS[key];
      const count = Math.max(0, Math.floor(Number(cantidades[key] ?? 0) || 0));
      for (let i = 1; i <= count; i++) {
        tipos.push(`retie_${pref}_${i}`);
      }
    }
    return tipos;
  }

  private etiquetaRetieDocumento(tipo: string): string {
    const m = String(tipo).match(/^retie_(transformador|medidor|tc|tp)_(\d+)$/i);
    if (!m) return String(tipo).replace(/_/g, ' ');
    const labels: Record<string, string> = {
      transformador: 'Transformador',
      medidor: 'Medidor',
      tc: 'TC (transformador de corriente)',
      tp: 'TP (transformador de potencial)',
    };
    return `${labels[m[1].toLowerCase()] || m[1]} #${m[2]}`;
  }

  private async listarUsuariosInterventor() {
    const rows = await this.dataSource.query(
      `SELECT u.usuario, u.nombre, u.correo
       FROM usuarios u
       INNER JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
       WHERE LOWER(TRIM(r.rol)) = 'supervisor'
       ORDER BY u.nombre ASC`,
    );
    return (rows || []).map((r: any) => ({
      usuario: String(r.usuario || ''),
      nombre: String(r.nombre || r.usuario || ''),
      correo: String(r.correo || ''),
    }));
  }

  private retiePuedeRecargarPortal(
    tipo: string,
    validaciones: Record<string, any>,
  ): boolean {
    const v = validaciones?.[tipo];
    return String(v?.estado || '') === 'Desaprobado';
  }

  private calcularEstadoRetieWorkflow(rw: Record<string, any>): string {
    const tipos = Array.isArray(rw.tipos_requeridos) ? rw.tipos_requeridos : [];
    const val = rw.validaciones && typeof rw.validaciones === 'object' ? rw.validaciones : {};
    if (!tipos.length) return 'pendiente_cantidades';
    let cargados = 0;
    let aprobados = 0;
    let rechazados = 0;
    for (const t of tipos) {
      const safe = String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase();
      const st = String(val[safe]?.estado || '').trim();
      if (st === 'Aprobado') {
        aprobados++;
        cargados++;
      } else if (st === 'Desaprobado') {
        rechazados++;
      } else if (st === 'Pendiente' || st === 'Cargado') {
        cargados++;
      }
    }
    if (aprobados === tipos.length) return 'completo';
    if (cargados >= tipos.length && rechazados === 0) return 'pendiente_revision';
    if (rechazados > 0) return 'pendiente_carga';
    return 'pendiente_carga';
  }

  private retiePortalPuedeSubirTipo(
    rw: Record<string, any>,
    safeTipo: string,
    docsMap: Map<string, { created_at?: string }>,
  ): boolean {
    const tipos = (Array.isArray(rw.tipos_requeridos) ? rw.tipos_requeridos : []).map((t: string) =>
      String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase(),
    );
    if (!tipos.includes(safeTipo)) return false;
    const val = rw.validaciones && typeof rw.validaciones === 'object' ? rw.validaciones : {};
    if (this.retiePuedeRecargarPortal(safeTipo, val)) return true;
    if (String(val[safeTipo]?.estado || '') === 'Aprobado') return false;
    return !docsMap.has(safeTipo);
  }

  private aplicarValidacionRetieEnChecklist(
    checklist: Record<string, any>,
    tipo: string,
    body: {
      documento_id?: number;
      estado: 'Aprobado' | 'Desaprobado';
      observacion?: string;
    },
  ) {
    const rw = checklist.retie_workflow && typeof checklist.retie_workflow === 'object'
      ? { ...checklist.retie_workflow }
      : {};
    const val = rw.validaciones && typeof rw.validaciones === 'object' ? { ...rw.validaciones } : {};
    const now = new Date().toISOString();
    val[tipo] = {
      documento_id: Number(body.documento_id || 0),
      estado: body.estado,
      observacion: String(body.observacion || '').trim(),
      fecha: now,
      tipo_documento: tipo,
    };
    const hist = Array.isArray(rw.historial) ? [...rw.historial] : [];
    hist.push({
      fecha: now,
      accion: body.estado === 'Aprobado' ? 'retie_doc_aprobado' : 'retie_doc_rechazado',
      tipo_documento: tipo,
      observacion: String(body.observacion || '').trim() || undefined,
    });
    rw.validaciones = val;
    rw.historial = hist;
    rw.estado = this.calcularEstadoRetieWorkflow(rw);
    rw.updated_at = now;
    checklist.retie_workflow = rw;
    checklist[`doc_validation__${tipo}`] = val[tipo];
    checklist[`doc__${tipo}`] = body.estado === 'Aprobado' ? 1 : 0;
    checklist[`doc_obs__${tipo}`] = String(body.observacion || '');
    return checklist;
  }

  private tipoPermitidoCorreccionPublica(safeTipo: string): boolean {
    return (
      ProyectosService.TIPOS_DOC_FACTIBILIDAD_SOLICITUD.has(safeTipo) ||
      ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(safeTipo) ||
      ProyectosService.TIPOS_DOC_GESTION_DOCUMENTAL.has(safeTipo)
    );
  }

  private esTipoGestionDocumental(safeTipo: string): boolean {
    return ProyectosService.TIPOS_DOC_GESTION_DOCUMENTAL.has(safeTipo);
  }

  private static readonly EXTENSIONES_DISENO_PORTAL = [
    'pdf',
    'awd',
    'png',
    'jpg',
    'jpeg',
    'xls',
    'xlsx',
  ];

  private async listarDisenoDocsFaltantes(proyectoId: number): Promise<string[]> {
    const faltantes: string[] = [];
    for (const tipo of ProyectosService.TIPOS_DOC_DISENO_PORTAL) {
      const docs = await this.dataSource.query(
        `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, tipo],
      );
      if (!docs?.length) faltantes.push(tipo);
    }
    return faltantes;
  }

  private puedeRecargarDisenoPortal(
    safeTipo: string,
    disenoObs: Record<string, any>,
  ): boolean {
    const dev = Array.isArray(disenoObs?.documentos_devueltos)
      ? disenoObs.documentos_devueltos
      : [];
    if (safeTipo === 'factibilidad_plano_diseno' && dev.includes('plano')) return true;
    if (safeTipo === 'factibilidad_presupuesto_diseno' && dev.includes('presupuesto')) {
      return true;
    }
    return false;
  }

  private filtrarTiposHabilitadosPortal(
    tipos: string[],
    docsMap: Map<string, { created_at?: string }>,
    factPayload: ReturnType<ProyectosService['parseFactibilidadEtapaPayload']>,
    disenoObs: Record<string, any>,
  ): string[] {
    return tipos.filter((safe) => {
      if (!this.tipoPermitidoCorreccionPublica(safe)) return false;
      if (!docsMap.has(safe)) return true;
      if (ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(safe)) {
        return this.puedeRecargarDisenoPortal(safe, disenoObs);
      }
      if (ProyectosService.TIPOS_DOC_GESTION_DOCUMENTAL.has(safe)) {
        if (!factPayload.gestion_documental_habilitada || factPayload.gestion_documental_aprobada) {
          return false;
        }
        return (
          !docsMap.has(safe) ||
          String(factPayload.doc_validations?.[safe]?.estado || '') === 'Desaprobado'
        );
      }
      return String(factPayload.doc_validations?.[safe]?.estado || '') === 'Desaprobado';
    });
  }

  private async habilitarPortalGestionDocumentalTrasAprobacionSolicitud(proyectoId: number) {
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    const required = [...TIPOS_DOC_GESTION_DOCUMENTAL];
    await this.guardarPayloadFactibilidadEtapa(proyectoId, {
      ...payload,
      gestion_documental_habilitada: true,
      gestion_documental_habilitada_at: new Date().toISOString(),
      gestion_documental_aprobada: false,
      solicitud_aprobada_diseno_portal: false,
      public_upload_enabled: true,
      required_doc_types: required,
      allowed_extensions: [...EXTENSIONES_GESTION_DOCUMENTAL_PORTAL],
    });
    await this.dataSource.query(
      `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
      ['Gestion documental de diseño', proyectoId],
    );
  }

  /** Incorpora tipos nuevos del catálogo en proyectos con gestión documental en curso. */
  private async sincronizarTiposGestionDocumentalPendientes(proyectoId: number) {
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    if (!payload.gestion_documental_habilitada || payload.gestion_documental_aprobada) {
      return payload;
    }
    const actuales = new Set(
      (payload.required_doc_types || []).map((t) =>
        String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase(),
      ),
    );
    const faltanCatalogo = TIPOS_DOC_GESTION_DOCUMENTAL.filter((t) => !actuales.has(t));
    if (!faltanCatalogo.length) return payload;
    const required = [...new Set([...actuales, ...TIPOS_DOC_GESTION_DOCUMENTAL])];
    await this.guardarPayloadFactibilidadEtapa(proyectoId, {
      ...payload,
      required_doc_types: required,
      public_upload_enabled: true,
      allowed_extensions: [...EXTENSIONES_GESTION_DOCUMENTAL_PORTAL],
    });
    return this.leerPayloadFactibilidadEtapa(proyectoId);
  }

  private async habilitarPortalCargaDisenoTrasAprobacionSolicitud(proyectoId: number) {
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    const faltantes = await this.listarDisenoDocsFaltantes(proyectoId);
    const otros = (payload.required_doc_types || []).filter(
      (t) => !ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(String(t).toLowerCase()),
    );
    const required = [
      ...new Set([
        ...otros,
        ...ProyectosService.TIPOS_DOC_DISENO_PORTAL,
        ...faltantes,
      ]),
    ];
    await this.guardarPayloadFactibilidadEtapa(proyectoId, {
      ...payload,
      solicitud_aprobada_diseno_portal: true,
      solicitud_aprobada_diseno_at: new Date().toISOString(),
      public_upload_enabled: required.length > 0,
      required_doc_types: required,
      allowed_extensions: ProyectosService.EXTENSIONES_DISENO_PORTAL,
    });
  }

  private async sincronizarPortalDisenoTrasCarga(proyectoId: number) {
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    const faltantes = await this.listarDisenoDocsFaltantes(proyectoId);
    const otros = (payload.required_doc_types || []).filter(
      (t) => !ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(String(t).toLowerCase()),
    );
    const required = [...new Set([...otros, ...faltantes])];
    const habilitar = required.length > 0;
    await this.guardarPayloadFactibilidadEtapa(proyectoId, {
      ...payload,
      public_upload_enabled: habilitar,
      required_doc_types: required,
      diseno_portal_completo:
        faltantes.length === 0 && Boolean(payload.solicitud_aprobada_diseno_portal),
    });
  }

  /** JSON guardado en observaciones de la etapa factibilidad. */
  private parseFactibilidadEtapaPayload(observaciones: string | null | undefined) {
    const base = {
      public_upload_enabled: false,
      required_doc_types: [] as string[],
      allowed_extensions: ['pdf', 'jpg', 'jpeg', 'png'] as string[],
      doc_validations: {} as Record<string, any>,
      resena: '',
      decision: '',
      solicitud_aprobada_diseno_portal: false,
      gestion_documental_habilitada: false,
      gestion_documental_aprobada: false,
    };
    if (!observaciones || !String(observaciones).trim()) return base;
    try {
      const o = JSON.parse(String(observaciones));
      const docValidations =
        o?.doc_validations && typeof o.doc_validations === 'object'
          ? o.doc_validations
          : {};
      return {
        public_upload_enabled: Boolean(o?.public_upload_enabled),
        required_doc_types: Array.isArray(o?.required_doc_types)
          ? o.required_doc_types.filter((t: any) => typeof t === 'string')
          : [],
        allowed_extensions: Array.isArray(o?.allowed_extensions)
          ? o.allowed_extensions.map((x: any) =>
              String(x || '').toLowerCase().replace(/^\./, ''),
            )
          : base.allowed_extensions,
        doc_validations: docValidations,
        resena: String(o?.resena || ''),
        decision: String(o?.decision || ''),
        solicitud_aprobada_diseno_portal: Boolean(o?.solicitud_aprobada_diseno_portal),
        gestion_documental_habilitada: Boolean(o?.gestion_documental_habilitada),
        gestion_documental_aprobada: Boolean(o?.gestion_documental_aprobada),
      };
    } catch {
      return base;
    }
  }

  private parseFactibilidadPublicPayload(observaciones: string | null | undefined) {
    const p = this.parseFactibilidadEtapaPayload(observaciones);
    return {
      public_upload_enabled: p.public_upload_enabled,
      required_doc_types: p.required_doc_types,
      allowed_extensions: p.allowed_extensions,
    };
  }

  private async leerPayloadFactibilidadEtapa(proyectoId: number) {
    const rows = await this.dataSource.query(
      `SELECT observaciones FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio' LIMIT 1`,
      [proyectoId],
    );
    return this.parseFactibilidadEtapaPayload(rows?.[0]?.observaciones);
  }

  private async guardarPayloadFactibilidadEtapa(
    proyectoId: number,
    payload: Record<string, any>,
  ) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio' LIMIT 1`,
      [proyectoId],
    );
    const json = JSON.stringify(payload);
    if (exists?.length) {
      await this.dataSource.query(
        `UPDATE proyectos_creg075_etapas SET observaciones = ?, updated_by = 'sistema' WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio'`,
        [json, proyectoId],
      );
    } else {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_etapas (
          proyecto_id, etapa_key, etapa_nombre, estado, porcentaje, observaciones, updated_by
        ) VALUES (?, 'factibilidad_servicio', 'Diseno y factibilidad del servicio', 'En revision', 0, ?, 'sistema')`,
        [proyectoId, json],
      );
    }
  }

  private async tipoUsoDesdeSolicitud(proyectoId: number): Promise<string> {
    const rows = await this.dataSource.query(
      `SELECT observaciones FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio' LIMIT 1`,
      [proyectoId],
    );
    const { formulario } = this.parseSolicitudPayload(rows?.[0]?.observaciones);
    return String(formulario?.tipo_uso || '').trim();
  }

  private docsFactibilidadRequeridosPorUso(tipoUso: string): string[] {
    const tipos = ['solicitud_documento_identidad'];
    if (tipoUso === 'Especial') {
      tipos.push('solicitud_acreditacion_uso_especial');
    }
    return tipos;
  }

  private etiquetaDocumentoPublico(tipo: string): string {
    if (this.esTipoDocRetie(tipo)) return this.etiquetaRetieDocumento(tipo);
    const gestion = GESTION_DOCUMENTAL_ITEMS.find((i) => i.tipo === tipo);
    if (gestion) return gestion.label;
    if (esTipoInformeAvanceObra(tipo)) {
      const suf = tipo.replace(/^ejecucion_doc_informe_avance_obra_/, '');
      return suf ? `Informe avance de obra (${suf.replace(/_/g, ' ')})` : 'Informe de avance de obra';
    }
    const m: Record<string, string> = {
      factibilidad_plano_diseno: 'Plano de diseño',
      factibilidad_presupuesto_diseno: 'Presupuesto de diseño',
      factibilidad_liquidacion_diseno: 'Liquidación de diseño',
      factibilidad_oficio_factibilidad: 'Oficio de factibilidad',
      factibilidad_soportes_adicionales: 'Soportes adicionales de factibilidad',
      solicitud_documento_identidad: 'Documento de identidad del solicitante',
      solicitud_acreditacion_uso_especial: 'Documento que acredita uso especial',
      solicitud_formato_creg_e1: 'Formato solicitud de servicio público CREG E1',
      revision_doc_carta_remisoria: 'Carta remisoria al jefe de la unidad de PMT',
      revision_doc_comprobante_pago_diseno: 'Comprobante de pago diseño',
      // retie_* se resuelve con etiquetaRetieDocumento()
      revision_doc_autorizacion_ley_1581: 'Formato Ley 1581 tratamiento de datos',
      revision_doc_cedula_propietario: 'Copia cédula del propietario',
      revision_doc_cedula_matricula_disenador: 'Cédula, matrícula y vigencia del diseñador',
      revision_doc_carta_autorizacion_tramites: 'Carta autorización de trámites de diseño',
      revision_doc_rut: 'RUT empresa o persona a liquidar',
      revision_doc_certificado_libertad: 'Certificado de libertad y tradición',
      revision_doc_solicitud_grandes_clientes: 'Solicitud de grandes clientes',
      revision_doc_declaracion_cumplimiento_deudas: 'Declaración de cumplimiento de deudas',
      revision_doc_validacion_provisional: 'Documento de validación provisional',
      revision_doc_camara_comercio: 'Cámara de comercio',
      revision_doc_licencias_construccion: 'Permisos/licencias de construcción',
      revision_doc_planos: 'Planos',
      revision_doc_memorias_calculo: 'Memorias de cálculo',
      revision_doc_presupuesto: 'Presupuesto',
      revision_doc_autodeclaracion_retie: 'Autodeclaración RETIE del diseñador',
      revision_doc_acta_levantada_terreno: 'Acta levantada en terreno',
    };
    return m[tipo] || tipo.replace(/_/g, ' ');
  }

  private listarDocumentosRechazadosSupervision(checklist: Record<string, any>) {
    const out: Array<{ tipo: string; etiqueta: string; observacion: string }> = [];
    for (const [key, val] of Object.entries(checklist || {})) {
      if (!key.startsWith('doc_validation__')) continue;
      const v = val as Record<string, any>;
      if (String(v?.estado || '') !== 'Desaprobado') continue;
      const suffix = key.replace('doc_validation__', '');
      const tipo = suffix.startsWith('revision_doc_') ? suffix : `revision_doc_${suffix}`;
      out.push({
        tipo,
        etiqueta: this.etiquetaDocumentoPublico(tipo),
        observacion: String(v?.observacion || '').trim(),
      });
    }
    return out;
  }

  private sincronizarSupervisionCorreccionEnChecklist(checklist: Record<string, any>) {
    const rechazados = this.listarDocumentosRechazadosSupervision(checklist);
    if (!rechazados.length) {
      checklist.supervision_correccion = {
        activo: false,
        required_doc_types: [],
        allowed_extensions: ['pdf', 'jpg', 'jpeg', 'png', 'awd'],
      };
      return checklist;
    }
    checklist.supervision_correccion = {
      activo: true,
      required_doc_types: rechazados.map((d) => d.tipo),
      allowed_extensions: ['pdf', 'jpg', 'jpeg', 'png', 'awd'],
      documentos: rechazados,
      actualizado_en: new Date().toISOString(),
    };
    return checklist;
  }

  private etapaKeyDesdeTipoDocumento(safeTipo: string): string {
    if (safeTipo.startsWith('gestion_doc_')) return 'factibilidad_servicio';
    if (safeTipo.startsWith('revision_doc_')) return 'revision_aprobacion';
    if (safeTipo.startsWith('ejecucion_doc_')) return 'ejecucion_obras';
    if (safeTipo.startsWith('factibilidad_')) return 'factibilidad_servicio';
    if (safeTipo.startsWith('solicitud_')) return 'solicitud_servicio';
    return 'revision_aprobacion';
  }

  private async mapDocumentosProyectoPortal(proyectoId: number) {
    const rows = await this.dataSource.query(
      `SELECT tipo_documento, created_at FROM proyectos_creg075_documentos WHERE proyecto_id = ?`,
      [proyectoId],
    );
    const map = new Map<string, { created_at?: string }>();
    for (const r of rows || []) {
      const safe = String(r?.tipo_documento || '')
        .replace(/[^a-z0-9_]/gi, '')
        .toLowerCase();
      if (safe) map.set(safe, { created_at: r?.created_at });
    }
    return map;
  }

  private portalItemDocumento(
    tipo: string,
    docsMap: Map<string, { created_at?: string }>,
    habilitadosSet: Set<string>,
    extensiones: string[],
    validation?: { estado?: string; observacion?: string },
    etapaKey?: string,
  ) {
    const safe = String(tipo || '')
      .replace(/[^a-z0-9_]/gi, '')
      .toLowerCase();
    const row = docsMap.get(safe);
    const cargado = Boolean(row);
    const puede_cargar = habilitadosSet.has(safe);
    const valEst = String(validation?.estado || '').trim();
    const obs = String(validation?.observacion || '').trim();
    let estado = 'no_aplica';
    if (puede_cargar) {
      estado = 'pendiente_carga';
    } else if (valEst === 'Desaprobado') {
      estado = 'rechazado';
    } else if (cargado && valEst === 'Aprobado') {
      estado = 'cargado_aprobado';
    } else if (cargado) {
      estado = 'cargado_en_revision';
    } else {
      estado = 'pendiente';
    }
    return {
      tipo: safe,
      etiqueta: this.etiquetaDocumentoPublico(safe),
      etapa_key: etapaKey || this.etapaKeyDesdeTipoDocumento(safe),
      extensiones,
      estado,
      puede_cargar,
      bloqueado: cargado && !puede_cargar,
      observacion: obs || undefined,
      cargado_at: row?.created_at || null,
    };
  }

  private estadoPasoPortal(
    documentos: Array<{ puede_cargar?: boolean; estado?: string }>,
    forzarActivo = false,
  ): 'completado' | 'activo' | 'en_espera_revision' | 'pendiente' {
    if (forzarActivo) return 'activo';
    if (documentos.some((d) => d.puede_cargar)) return 'activo';
    const relevantes = documentos.filter((d) => d.estado !== 'no_aplica');
    if (!relevantes.length) return 'pendiente';
    if (relevantes.every((d) => d.estado === 'cargado_aprobado')) return 'completado';
    if (
      relevantes.every(
        (d) =>
          d.estado === 'cargado_en_revision' ||
          d.estado === 'cargado_aprobado' ||
          d.estado === 'pendiente',
      ) &&
      !relevantes.some((d) => d.puede_cargar)
    ) {
      return 'en_espera_revision';
    }
    if (relevantes.some((d) => d.estado === 'rechazado' || d.puede_cargar)) return 'activo';
    return 'en_espera_revision';
  }

  private buildPortalTrazabilidadSolicitante(input: {
    solicitudDevuelta: boolean;
    solicitudAprobada: boolean;
    factPayload: ReturnType<ProyectosService['parseFactibilidadEtapaPayload']>;
    revCk: Record<string, any>;
    disenoObs: Record<string, any>;
    docsMap: Map<string, { created_at?: string }>;
    habilitadosSet: Set<string>;
    extsDefault: string[];
  }) {
    const {
      solicitudDevuelta,
      solicitudAprobada,
      factPayload,
      revCk,
      disenoObs,
      docsMap,
      habilitadosSet,
      extsDefault,
    } = input;
    const pasos: Array<Record<string, any>> = [];
    let orden = 0;
    const pushPaso = (p: Record<string, any>) => {
      pasos.push({ ...p, orden: orden++ });
    };

    if (solicitudDevuelta) {
      pushPaso({
        id: 'correccion_datos_solicitud',
        bloque: 'solicitud',
        titulo: 'Corrección de datos de la solicitud',
        descripcion:
          'El revisor devolvió el formulario. Corrija únicamente los campos indicados y envíe los cambios.',
        estado_paso: 'activo',
        documentos: [],
        ayuda:
          'Revise las observaciones del revisor, complete los campos habilitados en esta pestaña y envíe los cambios.',
      });
    }

    if (solicitudAprobada && !solicitudDevuelta) {
      pushPaso({
        id: 'solicitud_aprobada_hito',
        bloque: 'solicitud',
        titulo: 'Solicitud de servicio aprobada',
        descripcion:
          'EMCALI aprobó su solicitud de servicio. Continúe cargando la documentación de gestión documental (conexiones complejas).',
        estado_paso: 'completado',
        documentos: [],
        ayuda: 'Este hito no requiere carga de archivos.',
      });
    }

    const tiposGestion = new Set<string>();
    if (factPayload.gestion_documental_habilitada && !factPayload.gestion_documental_aprobada) {
      for (const t of TIPOS_DOC_GESTION_DOCUMENTAL) {
        tiposGestion.add(t);
      }
      for (const t of factPayload.required_doc_types) {
        const s = String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase();
        if (this.esTipoGestionDocumental(s)) tiposGestion.add(s);
      }
    }
    for (const [k, v] of Object.entries(factPayload.doc_validations || {})) {
      if (
        this.esTipoGestionDocumental(k) &&
        String((v as any)?.estado || '') === 'Desaprobado'
      ) {
        tiposGestion.add(String(k).replace(/[^a-z0-9_]/gi, '').toLowerCase());
      }
    }

    if (tiposGestion.size) {
      const extsGestion = EXTENSIONES_GESTION_DOCUMENTAL_PORTAL;
      const docsGestion = [...tiposGestion].map((t) =>
        this.portalItemDocumento(
          t,
          docsMap,
          habilitadosSet,
          extsGestion,
          factPayload.doc_validations?.[t],
          'factibilidad_servicio',
        ),
      );
      pushPaso({
        id: 'gestion_documental',
        bloque: 'diseno',
        titulo: 'Gestión documental (conexiones complejas)',
        descripcion:
          'Debe cargar los documentos del checklist de conexiones complejas. El plano en AutoCAD se solicitará en el paso de diseño, después de asignar el diseñador.',
        estado_paso: this.estadoPasoPortal(docsGestion),
        documentos: docsGestion,
        observaciones: String(factPayload.resena || '').trim() || undefined,
        ayuda: 'Revise cada ítem del checklist EMCALI. Solo puede subir los formatos indicados.',
      });
    }

    if (factPayload.gestion_documental_aprobada && !solicitudDevuelta) {
      pushPaso({
        id: 'gestion_documental_aprobada_hito',
        bloque: 'diseno',
        titulo: 'Gestión documental aprobada',
        descripcion:
          'EMCALI aprobó la documentación de gestión documental. El trámite continúa con la asignación del diseñador.',
        estado_paso: 'completado',
        documentos: [],
      });
    }

    const tiposFact = new Set<string>();
    if (factPayload.public_upload_enabled) {
      for (const t of factPayload.required_doc_types) {
        const s = String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase();
        if (this.tipoPermitidoCorreccionPublica(s)) tiposFact.add(s);
      }
    }
    for (const [k, v] of Object.entries(factPayload.doc_validations || {})) {
      if (String((v as any)?.estado || '') === 'Desaprobado') {
        tiposFact.add(String(k).replace(/[^a-z0-9_]/gi, '').toLowerCase());
      }
    }

    const tiposFactibilidadSolicitud = [...tiposFact].filter((t) =>
      ProyectosService.TIPOS_DOC_FACTIBILIDAD_SOLICITUD.has(t),
    );
    const tiposDiseno = new Set<string>(
      [...tiposFact].filter((t) => ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(t)),
    );
    if (factPayload.solicitud_aprobada_diseno_portal) {
      for (const t of ProyectosService.TIPOS_DOC_DISENO_PORTAL) {
        tiposDiseno.add(t);
      }
    }

    if (tiposFactibilidadSolicitud.length) {
      const exts = factPayload.allowed_extensions.length
        ? factPayload.allowed_extensions
        : extsDefault;
      const docs = tiposFactibilidadSolicitud.map((t) =>
        this.portalItemDocumento(
          t,
          docsMap,
          habilitadosSet,
          exts,
          factPayload.doc_validations?.[t],
          'solicitud_servicio',
        ),
      );
      pushPaso({
        id: 'factibilidad_documentos',
        bloque: 'factibilidad',
        titulo: 'Documentación de la solicitud (factibilidad)',
        descripcion:
          'Debe corregir o adjuntar los documentos de su solicitud que el revisor indicó (cédula, uso especial, etc.).',
        estado_paso: this.estadoPasoPortal(docs),
        documentos: docs,
        observaciones: String(factPayload.resena || '').trim() || undefined,
        ayuda: 'Solo puede subir los formatos indicados. Los documentos ya enviados quedan bloqueados.',
      });
    }

    if (tiposDiseno.size) {
      const extsDiseno = ProyectosService.EXTENSIONES_DISENO_PORTAL;
      const docsDiseno = [...tiposDiseno].map((t) =>
        this.portalItemDocumento(
          t,
          docsMap,
          habilitadosSet,
          extsDiseno,
          factPayload.doc_validations?.[t],
          'factibilidad_servicio',
        ),
      );
      pushPaso({
        id: 'diseno_documentos',
        bloque: 'diseno',
        titulo: 'Plano y presupuesto de diseño',
        descripcion:
          'Tras la aprobación de su solicitud debe cargar el plano y el presupuesto de diseño autorizados por EMCALI.',
        estado_paso: this.estadoPasoPortal(docsDiseno),
        documentos: docsDiseno,
        observaciones: String(disenoObs?.observacion || '').trim() || undefined,
        ayuda: 'Use la pestaña Diseño. Cada archivo solo se puede enviar una vez hasta nueva indicación del revisor.',
      });
    }

    const lw = revCk?.liquidacion_diseno_workflow || {};
    const lwEst = String(lw?.estado || '').trim();
    if (lwEst) {
      pushPaso({
        id: 'liquidacion_diseno',
        bloque: 'diseno',
        titulo: 'Liquidación de diseño',
        descripcion:
          lwEst === 'pendiente_carga'
            ? 'EMCALI está elaborando la liquidación de diseño. Recibirá un correo con el documento adjunto cuando esté disponible para pago.'
            : 'La liquidación fue enviada a su correo con el archivo adjunto. Realice el pago y luego cargue la carta remisoria y el comprobante de pago diseño en el portal.',
        estado_paso: lwEst === 'pendiente_carga' ? 'en_espera_revision' : 'completado',
        ayuda: 'Revise el archivo adjunto en el correo de notificación.',
      });
    }

    const crj = revCk?.carta_remisoria_jefe || {};
    const crjEst = String(crj?.estado || '').trim();
    if (crjEst && this.liquidacionDisenoCumplida(revCk)) {
      const extCarta = Array.isArray(crj.extensiones_carga)
        ? crj.extensiones_carga.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : extsDefault;
      const activoCrj = crjEst === 'pendiente_carga_solicitante' || crjEst === 'rechazado';
      const habilitadosCarta = new Set(habilitadosSet);
      if (activoCrj) {
        for (const t of ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE) {
          if (crjEst === 'rechazado' || !docsMap.has(t)) {
            habilitadosCarta.add(t);
          }
        }
      }
      const docs = ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE.map((tipo) =>
        this.portalItemDocumento(
          tipo,
          docsMap,
          habilitadosCarta,
          extCarta.length ? extCarta : extsDefault,
          undefined,
          'revision_aprobacion',
        ),
      );
      pushPaso({
        id: 'carta_remisoria',
        bloque: 'revision',
        titulo: 'Carta remisoria y comprobante de pago',
        descripcion:
          crjEst === 'rechazado'
            ? 'Los documentos fueron rechazados. Debe cargar nuevamente la carta remisoria y el comprobante de pago diseño.'
            : 'Debe cargar la carta remisoria al jefe de la unidad de PMT y el comprobante de pago diseño.',
        estado_paso: activoCrj
          ? this.estadoPasoPortal(docs, true)
          : crjEst === 'aprobado' || crjEst === 'pendiente_jefe'
            ? 'en_espera_revision'
            : 'completado',
        documentos: docs,
        ayuda: 'Debe cargar ambos documentos. Una vez completos, se revisarán en el módulo de asignación de interventor.',
      });
    }

    const rw = revCk?.retie_workflow || {};
    const intAsig = revCk?.interventor_asignacion || {};
    const intOk = String(intAsig?.estado || '').trim() === 'asignado';
    if (intOk || String(rw?.estado || '').trim()) {
      const extRetie = ['pdf', 'jpg', 'jpeg', 'png', 'awd'];
      const valRetie =
        rw.validaciones && typeof rw.validaciones === 'object' ? rw.validaciones : {};
      const tiposReq = Array.isArray(rw.tipos_requeridos) ? rw.tipos_requeridos : [];
      const rwEst = this.calcularEstadoRetieWorkflow(rw);
      const habilitadosRetie = new Set<string>();
      if (rwEst === 'pendiente_carga' || rwEst === 'pendiente_revision') {
        for (const t of tiposReq) {
          const safe = String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase();
          if (!docsMap.has(safe) || this.retiePuedeRecargarPortal(safe, valRetie)) {
            habilitadosRetie.add(safe);
          }
        }
      }
      const docsRetie = tiposReq.map((tipoRaw: string) => {
        const safe = String(tipoRaw).replace(/[^a-z0-9_]/gi, '').toLowerCase();
        return this.portalItemDocumento(
          safe,
          docsMap,
          habilitadosRetie,
          extRetie,
          valRetie[safe],
          'revision_aprobacion',
        );
      });
      const activoRetie =
        rwEst === 'pendiente_cantidades' ||
        rwEst === 'pendiente_carga' ||
        docsRetie.some((d) => d.puede_cargar);
      pushPaso({
        id: 'retie_documentos',
        bloque: 'revision',
        titulo: 'Documentación RETIE',
        descripcion:
          rwEst === 'pendiente_cantidades'
            ? 'Indique cuántos transformadores, medidores, TC y TP debe cargar. Luego suba un archivo por cada equipo.'
            : 'Cargue la documentación RETIE de cada transformador, medidor, TC y TP declarados.',
        estado_paso: activoRetie
          ? this.estadoPasoPortal(docsRetie, true)
          : rwEst === 'completo'
            ? 'completado'
            : rwEst === 'pendiente_revision'
              ? 'en_espera_revision'
              : 'pendiente',
        documentos: docsRetie,
        ayuda:
          'Declare las cantidades en el formulario RETIE y cargue un soporte por cada equipo. No hay límite en las cantidades.',
      });
    }

    const gc = revCk?.grandes_clientes_workflow || {};
    const gcEst = String(gc?.estado || 'sin_solicitud').trim();
    if (gcEst && gcEst !== 'sin_solicitud') {
      const extsGc = Array.isArray(gc.allowed_extensions)
        ? gc.allowed_extensions.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : ['pdf', 'jpg', 'jpeg', 'png', 'awd'];

      const docSolicitud = this.portalItemDocumento(
        'revision_doc_solicitud_grandes_clientes',
        docsMap,
        habilitadosSet,
        extsGc,
        undefined,
        'revision_aprobacion',
      );

      if (
        gcEst === 'solicitud_recargada_pendiente_revision' ||
        (docSolicitud.estado !== 'pendiente' &&
          gcEst !== 'pendiente_documentos_solicitante' &&
          gcEst !== 'solicitud_devuelta')
      ) {
        pushPaso({
          id: 'gc_revision_solicitud',
          bloque: 'grandes_clientes',
          titulo: 'Solicitud de grandes clientes',
          descripcion:
            gcEst === 'solicitud_devuelta'
              ? 'Su solicitud fue devuelta; debe corregirla en el paso activo.'
              : 'EMCALI revisa su solicitud de grandes clientes.',
          estado_paso:
            gcEst === 'solicitud_recargada_pendiente_revision'
              ? 'en_espera_revision'
              : gcEst === 'solicitud_devuelta'
                ? 'activo'
                : ['aprobado_provisional', 'documentos_recibidos_pendiente_provisional', 'pendiente_documentos_solicitante'].includes(gcEst)
                  ? 'completado'
                  : 'en_espera_revision',
          documentos: [docSolicitud],
          observaciones: String(gc?.observacion_solicitud || '').trim() || undefined,
          ayuda: 'Este documento lo revisa el equipo interno. Espere la decisión para continuar.',
        });
      }

      if (gcEst === 'solicitud_devuelta') {
        const docs = [
          {
            ...docSolicitud,
            puede_cargar: habilitadosSet.has('revision_doc_solicitud_grandes_clientes'),
            estado: habilitadosSet.has('revision_doc_solicitud_grandes_clientes')
              ? 'pendiente_carga'
              : docSolicitud.estado,
            bloqueado: false,
          },
        ];
        pushPaso({
          id: 'gc_correccion_solicitud',
          bloque: 'grandes_clientes',
          titulo: 'Corrección de solicitud de grandes clientes',
          descripcion: 'Debe volver a cargar la solicitud según las observaciones del revisor.',
          estado_paso: 'activo',
          documentos: docs,
          observaciones: String(gc?.observacion_solicitud || '').trim() || undefined,
          ayuda: 'Adjunte el archivo corregido. No podrá modificar otros documentos en este paso.',
        });
      }

      if (
        gcEst === 'pendiente_documentos_solicitante' ||
        gcEst === 'documentos_recibidos_pendiente_provisional' ||
        gcEst === 'aprobado_provisional'
      ) {
        const tiposGc = [
          'revision_doc_certificado_libertad',
          'revision_doc_declaracion_cumplimiento_deudas',
        ];
        const docsGc = tiposGc.map((t) =>
          this.portalItemDocumento(t, docsMap, habilitadosSet, extsGc, undefined, 'revision_aprobacion'),
        );
        const activoGc = gcEst === 'pendiente_documentos_solicitante';
        pushPaso({
          id: 'gc_documentos_solicitante',
          bloque: 'grandes_clientes',
          titulo: 'Documentos de grandes clientes',
          descripcion:
            'Debe cargar el certificado de tradición y la declaración de cumplimiento de deudas autorizados por EMCALI.',
          estado_paso: activoGc
            ? this.estadoPasoPortal(docsGc)
            : gcEst === 'aprobado_provisional'
              ? 'completado'
              : 'en_espera_revision',
          documentos: docsGc,
          ayuda: 'Cargue cada documento en el orden que prefiera. Los ya enviados quedan bloqueados.',
        });
      }

      if (
        gcEst === 'documentos_recibidos_pendiente_provisional' ||
        gcEst === 'aprobado_provisional'
      ) {
        pushPaso({
          id: 'gc_aprobacion_provisional',
          bloque: 'grandes_clientes',
          titulo: 'Aprobación provisional',
          descripcion:
            gcEst === 'aprobado_provisional'
              ? 'EMCALI registró la aprobación provisional de su trámite de grandes clientes.'
              : 'Sus documentos fueron recibidos. EMCALI registrará la aprobación provisional.',
          estado_paso: gcEst === 'aprobado_provisional' ? 'completado' : 'en_espera_revision',
          documentos: [],
          ayuda: 'No requiere acción suya en este momento. Le notificaremos por correo.',
        });
      }
    }

    const supCorr = revCk?.supervision_correccion || {};
    if (supCorr?.activo) {
      const extsSup = Array.isArray(supCorr.allowed_extensions)
        ? supCorr.allowed_extensions
        : extsDefault;
      const tiposSup = Array.isArray(supCorr.required_doc_types)
        ? supCorr.required_doc_types
        : (supCorr.documentos || []).map((d: any) => d.tipo);
      const docs = (tiposSup || []).map((t: string) => {
        const safe = String(t || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
        const meta = (supCorr.documentos || []).find(
          (d: any) =>
            String(d?.tipo || '').replace(/[^a-z0-9_]/gi, '').toLowerCase() === safe,
        );
        return this.portalItemDocumento(
          safe,
          docsMap,
          habilitadosSet,
          extsSup,
          { observacion: meta?.observacion },
          'revision_aprobacion',
        );
      });
      pushPaso({
        id: 'supervision_correccion',
        bloque: 'supervision',
        titulo: 'Corrección documental de supervisión',
        descripcion: 'Debe volver a cargar los documentos de supervisión que fueron rechazados.',
        estado_paso: this.estadoPasoPortal(docs),
        documentos: docs,
        observaciones: (supCorr.documentos || [])
          .map((d: any) => {
            const etq = String(d?.etiqueta || this.etiquetaDocumentoPublico(d?.tipo || ''));
            const obs = String(d?.observacion || '').trim();
            return obs ? `${etq}: ${obs}` : etq;
          })
          .join('\n'),
        ayuda: 'Revise cada observación y suba solo el documento indicado.',
      });
    }

    const pasoActivo = pasos.find((p) => p.estado_paso === 'activo');
    const pendientesCarga = pasos
      .flatMap((p) => p.documentos || [])
      .filter((d: any) => d.puede_cargar);
    let resumen = 'No hay acciones pendientes. Su trámite está en revisión por EMCALI.';
    if (solicitudDevuelta) {
      resumen = 'Debe corregir los datos del formulario indicados por el revisor.';
    } else if (pendientesCarga.length) {
      resumen = `Debe cargar ${pendientesCarga.length} documento(s) pendiente(s).`;
    } else if (pasoActivo) {
      resumen = String(pasoActivo.descripcion || resumen);
    }

    const pestanas = this.agruparPortalPestanasDesdePasos(pasos);

    return {
      pasos,
      pestanas,
      paso_activo_id: pasoActivo?.id || null,
      pestana_activa_id: pestanas.find((p) => p.estado_pestana === 'activo')?.id || pestanas[0]?.id || null,
      resumen,
      total_pendientes_carga: pendientesCarga.length,
    };
  }

  private agruparPortalPestanasDesdePasos(pasos: Array<Record<string, any>>) {
    const porId = new Map(pasos.map((p) => [String(p.id), p]));
    const defs = [
      {
        id: 'solicitud',
        label: 'Solicitud del servicio',
        subtabs: [
          {
            id: 'revision',
            label: 'Revisión de solicitud',
            pasoIds: ['correccion_datos_solicitud', 'solicitud_aprobada_hito'],
          },
          {
            id: 'factibilidad',
            label: 'Documentación de solicitud',
            pasoIds: ['factibilidad_documentos'],
          },
        ],
      },
      {
        id: 'diseno',
        label: 'Diseño',
        subtabs: [
          {
            id: 'documentos',
            label: 'Plano y presupuesto',
            pasoIds: ['diseno_documentos'],
          },
        ],
      },
      {
        id: 'supervision',
        label: 'Supervisión y aprobación',
        subtabs: [
          {
            id: 'supervision',
            label: 'Revisión de supervisión',
            pasoIds: ['supervision_correccion'],
          },
          {
            id: 'carta',
            label: 'Carta remisoria',
            pasoIds: ['carta_remisoria'],
          },
          {
            id: 'grandes_clientes',
            label: 'Grandes clientes',
            pasoIds: [
              'gc_revision_solicitud',
              'gc_correccion_solicitud',
              'gc_documentos_solicitante',
              'gc_aprobacion_provisional',
            ],
          },
        ],
      },
    ];
    return defs
      .map((pestana) => {
        const subtabs = pestana.subtabs
          .map((st) => ({
            ...st,
            pasos: st.pasoIds.map((id) => porId.get(id)).filter(Boolean),
          }))
          .filter((st) => st.pasos.length > 0);
        const todos = subtabs.flatMap((s) => s.pasos);
        let estado_pestana = 'pendiente';
        if (todos.some((p: any) => p.estado_paso === 'activo')) estado_pestana = 'activo';
        else if (todos.length && todos.every((p: any) => p.estado_paso === 'completado')) {
          estado_pestana = 'completado';
        } else if (todos.some((p: any) => p.estado_paso === 'en_espera_revision')) {
          estado_pestana = 'en_espera_revision';
        }
        return { ...pestana, subtabs, estado_pestana };
      })
      .filter((p) => p.subtabs.length > 0);
  }

  private buildPortalInstruccionModal(input: {
    solicitudDevuelta: boolean;
    observaciones: string;
    editableFields: string[];
    documentosHabilitados: Array<{ tipo: string; etiqueta: string }>;
    trazabilidad: {
      pasos: Array<Record<string, any>>;
      pestanas?: Array<Record<string, any>>;
      resumen?: string;
      paso_activo_id?: string | null;
      pestana_activa_id?: string | null;
    };
  }) {
    const { solicitudDevuelta, observaciones, editableFields, documentosHabilitados, trazabilidad } =
      input;
    if (solicitudDevuelta) {
      return {
        mostrar: true,
        titulo: 'Corrija los datos de su solicitud',
        mensaje:
          observaciones ||
          'El revisor habilitó campos para corrección. Complete la información y envíe los cambios.',
        items: editableFields.map((f) => this.etiquetaDocumentoPublico(f) || f),
        accion: 'corregir_datos' as const,
        paso_id: 'correccion_datos_solicitud',
        documento_tipo: null,
      };
    }
    if (!documentosHabilitados.length) {
      const pasos = trazabilidad.pasos || [];
      if (pasos.length) {
        return {
          mostrar: true,
          titulo: 'Estado de su trámite',
          mensaje: trazabilidad.resumen || 'Consulte el avance de su solicitud a continuación.',
          items: pasos.map((p: any) => `${p.titulo}: ${p.estado_paso}`),
          accion: null,
          paso_id: trazabilidad.paso_activo_id,
          documento_tipo: null,
        };
      }
      return {
        mostrar: false,
        titulo: '',
        mensaje: '',
        items: [] as string[],
        accion: null,
        paso_id: null,
        documento_tipo: null,
      };
    }
    const primero = documentosHabilitados[0];
    let pasoId: string | null = null;
    let pestanaId: string | null = null;
    for (const pest of trazabilidad.pestanas || []) {
      for (const st of pest.subtabs || []) {
        for (const p of st.pasos || []) {
          if ((p.documentos || []).some((d: any) => d.tipo === primero.tipo)) {
            pasoId = String(p.id);
            pestanaId = String(pest.id);
            break;
          }
        }
        if (pasoId) break;
      }
      if (pasoId) break;
    }
    if (!pasoId) {
      for (const p of trazabilidad.pasos || []) {
        if ((p.documentos || []).some((d: any) => d.tipo === primero.tipo)) {
          pasoId = String(p.id);
          break;
        }
      }
    }
    const items = documentosHabilitados.map((d) => d.etiqueta);
    const rechazados = trazabilidad.pasos
      .flatMap((p) => p.documentos || [])
      .filter((d: any) => d.estado === 'rechazado' && d.observacion)
      .map((d: any) => `${d.etiqueta}: ${d.observacion}`);
    return {
      mostrar: true,
      titulo: 'Tiene documentación pendiente por cargar',
      mensaje:
        observaciones ||
        'EMCALI autorizó la carga de los siguientes documentos. Los archivos ya enviados no pueden volver a subirse salvo que el revisor lo indique.',
      items: [...items, ...rechazados.filter((x) => !items.includes(x))],
      accion: 'ir_cargar' as const,
      paso_id: pasoId,
      pestana_id: pestanaId,
      documento_tipo: primero.tipo,
    };
  }

  /** Columnas JSON: el front envía objeto; MySQL espera string JSON. */
  private normalizeJsonDbValue(value: any): any {
    if (value === undefined || value === null) return value;
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return value;
  }

  private async updateSingleRow(
    table: string,
    whereClause: string,
    whereParams: Array<string | number>,
    payload: Record<string, any>,
  ) {
    const entries = Object.entries(payload).filter(([, v]) => v !== undefined);
    if (!entries.length) {
      return { updated: false, message: 'Sin campos para actualizar.' };
    }
    const setClause = entries.map(([k]) => `${k} = ?`).join(', ');
    const values = entries.map(([, v]) => (v === '' ? null : v));
    await this.dataSource.query(
      `UPDATE ${table} SET ${setClause} WHERE ${whereClause}`,
      [...values, ...whereParams],
    );
    return { updated: true };
  }

  async siguienteCodigo() {
    const rows = await this.dataSource.query(
      `SELECT MAX(CAST(SUBSTRING_INDEX(codigo, '-', -1) AS UNSIGNED)) AS max_consecutivo
       FROM proyectos_creg075
       WHERE codigo LIKE 'UPM-%'`,
    );
    const maxConsecutivo = Number(rows?.[0]?.max_consecutivo || 0);
    return { codigo: `UPM-${maxConsecutivo + 1}` };
  }

  async crear(data: CrearProyectoDto) {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      let codigoGenerado = data.codigo || '';
      if (!codigoGenerado) {
        const next = await runner.query(
          `SELECT MAX(CAST(SUBSTRING_INDEX(codigo, '-', -1) AS UNSIGNED)) AS max_consecutivo
           FROM proyectos_creg075
           WHERE codigo LIKE 'UPM-%'`,
        );
        const maxConsecutivo = Number(next?.[0]?.max_consecutivo || 0);
        codigoGenerado = `UPM-${maxConsecutivo + 1}`;
      }

      const existing = await runner.query(
        `SELECT id FROM proyectos_creg075 WHERE codigo = ? LIMIT 1`,
        [codigoGenerado],
      );
      if (existing?.length) {
        throw new BadRequestException('No fue posible generar un codigo unico, intente de nuevo.');
      }

      const result = await runner.query(
        `INSERT INTO proyectos_creg075 (
          codigo, nombre, solicitante, tipo_proyecto, nivel_tension, capacidad_mva,
          municipio, responsable_emcali, correo_notificacion, fecha_radicado,
          estado_global, solicitud_decision, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Solicitud del servicio', 'En revision', ?)`,
        [
          codigoGenerado,
          data.nombre,
          data.solicitante || null,
          data.tipo_proyecto || null,
          data.nivel_tension || null,
          data.capacidad_mva ? Number(data.capacidad_mva) : null,
          data.municipio || null,
          data.responsable_emcali || null,
          data.correo_notificacion,
          data.fecha_radicado || null,
          data.created_by || 'sistema',
        ],
      );

      const proyectoId = result.insertId as number;
      const etapas = [
        { key: 'solicitud_servicio', nombre: 'Solicitud del servicio', estado: 'En revision', pct: 0 },
        { key: 'factibilidad_servicio', nombre: 'Diseno y factibilidad del servicio', estado: 'Pendiente', pct: 0 },
        { key: 'revision_aprobacion', nombre: 'Revision y aprobacion', estado: 'Pendiente', pct: 0 },
        { key: 'ejecucion_obras', nombre: 'Ejecucion de obras', estado: 'Pendiente', pct: 0 },
        { key: 'puesta_servicio', nombre: 'Puesta en servicio', estado: 'Pendiente', pct: 0 },
      ];

      for (const etapa of etapas) {
        await runner.query(
          `INSERT INTO proyectos_creg075_etapas (
            proyecto_id, etapa_key, etapa_nombre, estado, porcentaje, observaciones, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            proyectoId,
            etapa.key,
            etapa.nombre,
            etapa.estado,
            etapa.pct,
            etapa.key === 'solicitud_servicio' ? data.solicitud_resumen_json || null : null,
            data.created_by || 'sistema',
          ],
        );
      }

      await runner.commitTransaction();

      this.notificaciones.notificarCreacion({
        to: data.correo_notificacion,
        codigo: codigoGenerado,
        nombre: data.nombre,
        solicitante: data.solicitante || undefined,
        municipio: data.municipio || undefined,
        tipoProyecto: data.tipo_proyecto || undefined,
      });

      return { id: proyectoId, codigo: codigoGenerado, mensaje: 'Proyecto creado correctamente.' };
    } catch (error) {
      await runner.rollbackTransaction();
      throw error;
    } finally {
      await runner.release();
    }
  }

  async listar() {
    return this.dataSource.query(
      `SELECT id, codigo, nombre, solicitante, tipo_proyecto, nivel_tension, municipio, responsable_emcali,
              correo_notificacion, fecha_radicado, estado_global, solicitud_decision, created_at, updated_at
       FROM proyectos_creg075
       ORDER BY updated_at DESC`,
    );
  }

  async resumenReportes() {
    const [totales] = await this.dataSource.query(
      `SELECT 
        COUNT(*) AS total_proyectos,
        SUM(CASE WHEN solicitud_decision IS NULL OR solicitud_decision = 'En revision' THEN 1 ELSE 0 END) AS en_revision,
        SUM(CASE WHEN solicitud_decision = 'Aprobado' THEN 1 ELSE 0 END) AS aprobados,
        SUM(CASE WHEN solicitud_decision IN ('Desaprobado', 'Rechazada') THEN 1 ELSE 0 END) AS rechazados
       FROM proyectos_creg075`,
    );

    const etapas = await this.dataSource.query(
      `SELECT
        etapa_key,
        MAX(etapa_nombre) AS etapa_nombre,
        COUNT(*) AS total,
        SUM(CASE WHEN estado = 'Completada' THEN 1 ELSE 0 END) AS completadas
       FROM proyectos_creg075_etapas
       GROUP BY etapa_key
       ORDER BY FIELD(etapa_key, 'solicitud_servicio', 'factibilidad_servicio', 'revision_aprobacion', 'ejecucion_obras', 'puesta_servicio')`,
    );

    return {
      indicadores: {
        total_proyectos: Number(totales?.total_proyectos || 0),
        en_revision: Number(totales?.en_revision || 0),
        aprobados: Number(totales?.aprobados || 0),
        rechazados: Number(totales?.rechazados || 0),
      },
      etapas: etapas.map((e: any) => ({
        etapa_key: e.etapa_key,
        etapa_nombre: e.etapa_nombre,
        total: Number(e.total || 0),
        completadas: Number(e.completadas || 0),
        pendientes: Number(e.total || 0) - Number(e.completadas || 0),
      })),
    };
  }

  async tiemposPorProyecto(codigo: string) {
    if (!codigo) {
      throw new BadRequestException('Debe enviar el codigo del proyecto.');
    }

    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo, nombre, created_at, updated_at
       FROM proyectos_creg075
       WHERE BINARY codigo = BINARY ?
       LIMIT 1`,
      [codigo],
    );
    const proyecto = proyectoRows?.[0];
    if (!proyecto) {
      throw new BadRequestException('No existe un proyecto con ese codigo.');
    }

    const etapas = await this.dataSource.query(
      `SELECT
        etapa_key,
        etapa_nombre,
        estado,
        fecha_inicio,
        fecha_fin,
        porcentaje,
        TIMESTAMPDIFF(
          DAY,
          COALESCE(fecha_inicio, ?),
          COALESCE(fecha_fin, NOW())
        ) AS dias_en_etapa
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ?
       ORDER BY FIELD(etapa_key, 'solicitud_servicio', 'factibilidad_servicio', 'revision_aprobacion', 'ejecucion_obras', 'puesta_servicio')`,
      [proyecto.created_at, proyecto.id],
    );

    return {
      proyecto,
      tiempos: etapas.map((e: any) => ({
        etapa_key: e.etapa_key,
        etapa_nombre: e.etapa_nombre,
        estado: e.estado,
        porcentaje: Number(e.porcentaje || 0),
        fecha_inicio: e.fecha_inicio,
        fecha_fin: e.fecha_fin,
        dias_en_etapa: Number(e.dias_en_etapa || 0),
      })),
    };
  }

  async detalle(id: number) {
    const proyectos = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075
       WHERE id = ?
       LIMIT 1`,
      [id],
    );

    const etapas = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ?
       ORDER BY id ASC`,
      [id],
    );

    const documentos = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_documentos
       WHERE proyecto_id = ?
       ORDER BY id DESC`,
      [id],
    );

    const factibilidad = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_factibilidad
       WHERE proyecto_id = ?
       LIMIT 1`,
      [id],
    );

    const revisionAprobacion = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_revision_aprobacion
       WHERE proyecto_id = ?
       LIMIT 1`,
      [id],
    );

    const ejecucionObras = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_ejecucion_obras
       WHERE proyecto_id = ?
       LIMIT 1`,
      [id],
    );

    const puestaServicio = await this.dataSource.query(
      `SELECT *
       FROM proyectos_creg075_puesta_servicio
       WHERE proyecto_id = ?
       LIMIT 1`,
      [id],
    );

    return {
      proyecto: proyectos?.[0] ?? null,
      etapas,
      documentos,
      factibilidad: factibilidad?.[0] ?? null,
      revision_aprobacion: revisionAprobacion?.[0] ?? null,
      ejecucion_obras: ejecucionObras?.[0] ?? null,
      puesta_servicio: puestaServicio?.[0] ?? null,
    };
  }

  async listarPermisosUsuarios(busqueda: string, rol: string) {
    const filtroRol = rol === 'proyectos' ? 'AND BINARY r.rol = BINARY \'proyectos\'' : '';
    const filtroBusqueda = busqueda
      ? 'AND (u.usuario LIKE ? OR u.nombre LIKE ?)'
      : '';
    const params: string[] = [];
    if (busqueda) {
      const q = `%${busqueda}%`;
      params.push(q, q);
    }

    return this.dataSource.query(
      `SELECT u.usuario, u.nombre, u.id_cargo, r.rol,
              p.puede_crear, p.puede_ver_index_completo, p.puede_gestionar, p.puede_editar, p.puede_eliminar
       FROM usuarios u
       LEFT JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
       LEFT JOIN proyectos_permisos_usuarios p ON BINARY p.usuario = BINARY u.usuario
       WHERE 1=1
       ${filtroRol}
       ${filtroBusqueda}
       ORDER BY u.nombre ASC, u.usuario ASC`,
      params,
    );
  }

  async detallePermisosUsuario(usuario: string) {
    const detalle = await this.dataSource.query(
      `SELECT u.usuario, u.nombre, u.id_cargo, r.rol,
              p.puede_crear, p.puede_ver_index_completo, p.puede_gestionar, p.puede_editar, p.puede_eliminar,
              p.permisos_campos_json
       FROM usuarios u
       LEFT JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
       LEFT JOIN proyectos_permisos_usuarios p ON BINARY p.usuario = BINARY u.usuario
       WHERE BINARY u.usuario = BINARY ?
       LIMIT 1`,
      [usuario],
    );
    return detalle?.[0] ?? null;
  }

  async actualizarEtapa(id: number, etapaKey: string, body: any) {
    const resultado = await this.updateSingleRow(
      'proyectos_creg075_etapas',
      'proyecto_id = ? AND etapa_key = ?',
      [id, etapaKey],
      {
        estado: body.estado,
        fecha_inicio: body.fecha_inicio,
        fecha_fin: body.fecha_fin,
        responsable: body.responsable,
        porcentaje: body.porcentaje,
        observaciones: body.observaciones,
        updated_by: body.updated_by || 'sistema',
      },
    );

    if (etapaKey === 'solicitud_servicio' && body.solicitud_decision) {
      const decision = String(body.solicitud_decision);
      this.validarDecisionSolicitudServicio(decision, body.observaciones);
      let estadoGlobal = 'Solicitud del servicio';
      if (decision === 'Aprobado') {
        estadoGlobal = 'Diseno y factibilidad del servicio';
      } else if (decision === 'Devuelto') {
        estadoGlobal = 'Solicitud devuelta';
      } else if (decision === 'Rechazado') {
        estadoGlobal = 'Solicitud rechazada';
      }
      await this.dataSource.query(
        `UPDATE proyectos_creg075
         SET solicitud_decision = ?, estado_global = ?
         WHERE id = ?`,
        [decision, estadoGlobal, id],
      );
      if (decision === 'Aprobado') {
        await this.generarDocumentoSolicitudCregE1(id);
        await this.habilitarPortalGestionDocumentalTrasAprobacionSolicitud(id);
      }
      this.notificaciones.notificarSolicitudDecision(
        id,
        decision,
        body.observaciones ?? null,
      );
    }

    if (etapaKey === 'factibilidad_servicio' && body.observaciones) {
      try {
        const obs =
          typeof body.observaciones === 'string'
            ? JSON.parse(body.observaciones)
            : body.observaciones;
        const decisionDiseno = String(obs?.diseno?.decision || '').trim();
        const obsDiseno = String(obs?.diseno?.observacion || '').trim();
        const esRevisionDiseno =
          String(body.estado || '') === 'En revision' && Number(body.porcentaje) === 40;
        if (
          decisionDiseno === 'Devuelto' &&
          esRevisionDiseno
        ) {
          const docsDev = Array.isArray(obs?.diseno?.documentos_devueltos)
            ? obs.diseno.documentos_devueltos.filter(
                (d: any) => d === 'plano' || d === 'presupuesto',
              )
            : [];
          if (!docsDev.length) {
            throw new BadRequestException(
              'Al devolver el diseño debe indicar si se devuelve el plano, el presupuesto o ambos.',
            );
          }
        }
        const notificarDiseno =
          (decisionDiseno === 'Devuelto' && !!obsDiseno) ||
          (decisionDiseno === 'Aprobado' && esRevisionDiseno);
        if (notificarDiseno) {
          const docsDev = Array.isArray(obs?.diseno?.documentos_devueltos)
            ? obs.diseno.documentos_devueltos.filter(
                (d: any) => d === 'plano' || d === 'presupuesto',
              )
            : [];
          this.notificaciones.notificarDisenoRevision(
            id,
            decisionDiseno,
            obsDiseno || undefined,
            docsDev,
          );
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        /* observaciones no JSON */
      }
    }

    return resultado;
  }

  async actualizarFactibilidad(id: number, body: any) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_factibilidad WHERE proyecto_id = ? LIMIT 1`,
      [id],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_factibilidad (proyecto_id, flujo_estado, tipo_tramite, proceso_estado, updated_by)
         VALUES (?, 'En analisis tecnico', 'conexion', 'En revision', ?)`,
        [id, body.updated_by || 'sistema'],
      );
    }
    const resultado = await this.updateSingleRow('proyectos_creg075_factibilidad', 'proyecto_id = ?', [id], {
      flujo_estado: body.flujo_estado,
      tipo_tramite: body.tipo_tramite,
      numero_upm: body.numero_upm,
      nodo_referencia: body.nodo_referencia,
      nodo_conexion: body.nodo_conexion,
      capacidad_kva: body.capacidad_kva,
      proceso_estado: body.proceso_estado,
      decision: body.decision,
      decision_observacion: body.decision_observacion,
      observaciones: body.observaciones,
      updated_by: body.updated_by || 'sistema',
    });

    const decisionFact = String(body?.decision || '').trim();
    const obsFact = String(
      body?.decision_observacion || body?.observaciones || '',
    ).trim();
    if (decisionFact === 'Devuelto' && !obsFact) {
      throw new BadRequestException(
        'Debe registrar las observaciones generales antes de devolver la documentacion.',
      );
    }
    if (decisionFact === 'Aprobado' || decisionFact === 'Devuelto') {
      await this.validarDecisionFactibilidadDocumental(id, decisionFact);
      if (decisionFact === 'Devuelto') {
        await this.dataSource.query(
          `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
          ['Documentacion de solicitud devuelta', id],
        );
        const payloadEtapa = await this.leerPayloadFactibilidadEtapa(id);
        const docsDevueltos = payloadEtapa.required_doc_types.map((tipo) => ({
          tipo,
          etiqueta: this.etiquetaDocumentoPublico(tipo),
          observacion: String(
            payloadEtapa.doc_validations?.[tipo]?.observacion || '',
          ).trim(),
        }));
        this.notificaciones.notificarFactibilidadDecision(
          id,
          decisionFact,
          obsFact || undefined,
          docsDevueltos,
        );
      } else {
        await this.dataSource.query(
          `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
          ['Documentacion de solicitud aprobada', id],
        );
        this.notificaciones.notificarFactibilidadDecision(id, decisionFact);
      }
    }

    return resultado;
  }

  private async validarDecisionFactibilidadDocumental(
    proyectoId: number,
    decision: string,
  ) {
    const tipoUso = await this.tipoUsoDesdeSolicitud(proyectoId);
    const tiposReq = this.docsFactibilidadRequeridosPorUso(tipoUso);
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);

    for (const tipo of tiposReq) {
      const docs = await this.dataSource.query(
        `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, tipo],
      );
      if (!docs?.length) {
        throw new BadRequestException(
          `Falta el documento obligatorio: ${this.etiquetaDocumentoPublico(tipo)}.`,
        );
      }
      const val = payload.doc_validations?.[tipo];
      const estadoVal = String(val?.estado || '');
      if (decision === 'Aprobado' && estadoVal !== 'Aprobado') {
        throw new BadRequestException(
          `Debe aprobar el documento "${this.etiquetaDocumentoPublico(tipo)}" antes de aprobar factibilidad.`,
        );
      }
    }

    if (decision === 'Devuelto') {
      const desaprobados = tiposReq.filter(
        (t) => String(payload.doc_validations?.[t]?.estado || '') === 'Desaprobado',
      );
      if (!desaprobados.length) {
        throw new BadRequestException(
          'Debe desaprobar al menos un documento (con observacion) para devolver la documentacion.',
        );
      }
      if (!payload.public_upload_enabled || !payload.required_doc_types.length) {
        throw new BadRequestException(
          'No se registraron documentos habilitados para correccion en el portal.',
        );
      }
    }
  }

  private async validarGestionDocumentalCompleta(
    proyectoId: number,
    decision: 'Aprobado' | 'Devuelto',
  ) {
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    if (!payload.gestion_documental_habilitada) {
      throw new BadRequestException('La gestión documental no está habilitada para este proyecto.');
    }
    if (payload.gestion_documental_aprobada && decision === 'Aprobado') {
      throw new BadRequestException('La gestión documental ya fue aprobada.');
    }

    for (const tipo of TIPOS_DOC_GESTION_DOCUMENTAL) {
      const docs = await this.dataSource.query(
        `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, tipo],
      );
      if (!docs?.length) {
        throw new BadRequestException(
          `Falta el documento obligatorio: ${this.etiquetaDocumentoPublico(tipo)}.`,
        );
      }
      const val = payload.doc_validations?.[tipo];
      const estadoVal = String(val?.estado || '');
      if (decision === 'Aprobado' && estadoVal !== 'Aprobado') {
        throw new BadRequestException(
          `Debe aprobar el documento "${this.etiquetaDocumentoPublico(tipo)}" antes de cerrar la gestión documental.`,
        );
      }
    }

    if (decision === 'Devuelto') {
      const desaprobados = TIPOS_DOC_GESTION_DOCUMENTAL.filter(
        (t) => String(payload.doc_validations?.[t]?.estado || '') === 'Desaprobado',
      );
      if (!desaprobados.length) {
        throw new BadRequestException(
          'Debe desaprobar al menos un documento (con observación) para devolver la gestión documental.',
        );
      }
    }
  }

  async resolverGestionDocumental(
    proyectoId: number,
    body: { decision?: 'Aprobado' | 'Devuelto'; observaciones?: string; updated_by?: string },
  ) {
    const decision = String(body?.decision || '').trim() as 'Aprobado' | 'Devuelto';
    if (decision !== 'Aprobado' && decision !== 'Devuelto') {
      throw new BadRequestException('Decision no valida.');
    }
    const obs = String(body?.observaciones || '').trim();
    if (decision === 'Devuelto' && !obs) {
      throw new BadRequestException(
        'Debe registrar observaciones generales al devolver la gestión documental.',
      );
    }

    await this.validarGestionDocumentalCompleta(proyectoId, decision);
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);

    if (decision === 'Devuelto') {
      const desaprobados = TIPOS_DOC_GESTION_DOCUMENTAL.filter(
        (t) => String(payload.doc_validations?.[t]?.estado || '') === 'Desaprobado',
      );
      await this.guardarPayloadFactibilidadEtapa(proyectoId, {
        ...payload,
        gestion_documental_aprobada: false,
        gestion_documental_devuelta_at: new Date().toISOString(),
        public_upload_enabled: true,
        required_doc_types: [...new Set([...desaprobados])],
        allowed_extensions: [...EXTENSIONES_GESTION_DOCUMENTAL_PORTAL],
        resena: obs,
      });
      await this.dataSource.query(
        `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
        ['Gestion documental devuelta', proyectoId],
      );
      const docsDevueltos = desaprobados.map((tipo) => ({
        tipo,
        etiqueta: this.etiquetaDocumentoPublico(tipo),
        observacion: String(payload.doc_validations?.[tipo]?.observacion || '').trim(),
      }));
      this.notificaciones.notificarGestionDocumentalDecision(
        proyectoId,
        'Devuelto',
        obs,
        docsDevueltos,
      );
      return { ok: true, mensaje: 'Gestión documental devuelta al solicitante.' };
    }

    await this.guardarPayloadFactibilidadEtapa(proyectoId, {
      ...payload,
      gestion_documental_aprobada: true,
      gestion_documental_aprobada_at: new Date().toISOString(),
      public_upload_enabled: false,
      required_doc_types: [],
      resena: obs || payload.resena,
    });
    await this.procesarPendienteAsignacionDisenador(proyectoId, { origen: 'solicitud' });
    this.notificaciones.notificarGestionDocumentalDecision(proyectoId, 'Aprobado', obs || undefined);
    return {
      ok: true,
      mensaje:
        'Gestión documental aprobada. El jefe de unidad puede asignar diseñador; luego el solicitante cargará plano y presupuesto.',
    };
  }

  private async listarUsuariosDisenador() {
    const rows = await this.dataSource.query(
      `SELECT u.usuario, u.nombre, u.correo
       FROM usuarios u
       INNER JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
       WHERE LOWER(TRIM(r.rol)) = 'disenador'
       ORDER BY u.nombre ASC`,
    );
    return (rows || []).map((r: any) => ({
      usuario: String(r.usuario || ''),
      nombre: String(r.nombre || r.usuario || ''),
      correo: String(r.correo || ''),
    }));
  }

  private async leerRevisionChecklist(proyectoId: number): Promise<Record<string, any>> {
    const rows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    return this.parseChecklistJson(rows?.[0]?.checklist_json);
  }

  private async guardarRevisionChecklist(proyectoId: number, checklist: Record<string, any>) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_revision_aprobacion (proyecto_id, proceso_estado, checklist_json, updated_by)
         VALUES (?, 'En revision', ?, 'sistema')`,
        [proyectoId, JSON.stringify(checklist)],
      );
      return;
    }
    await this.dataSource.query(
      `UPDATE proyectos_creg075_revision_aprobacion SET checklist_json = ?, updated_by = 'sistema' WHERE proyecto_id = ?`,
      [JSON.stringify(checklist), proyectoId],
    );
  }

  private async procesarPendienteAsignacionDisenador(
    proyectoId: number,
    opts: { origen: 'solicitud' | 'factibilidad' },
  ) {
    const ck = await this.leerRevisionChecklist(proyectoId);
    const prev = ck.disenador_asignacion || {};
    const estadoPrev = String(prev.estado || '').trim();

    if (estadoPrev === 'asignado') {
      if (opts.origen === 'factibilidad') {
        this.notificaciones.notificarFactibilidadDecision(proyectoId, 'Aprobado');
      }
      return;
    }
    if (estadoPrev === 'pendiente') {
      if (opts.origen === 'factibilidad') {
        this.notificaciones.notificarFactibilidadDecision(proyectoId, 'Aprobado');
      }
      return;
    }

    const disenadores = await this.listarUsuariosDisenador();
    const historial = Array.isArray(prev.historial) ? [...prev.historial] : [];
    const detalleEntrada =
      opts.origen === 'solicitud'
        ? 'Solicitud del servicio aprobada — pendiente asignación de diseñador'
        : 'Documentación de solicitud aprobada — pendiente asignación de diseñador';
    historial.push({
      fecha: new Date().toISOString(),
      accion: 'pendiente_asignacion',
      origen: opts.origen,
      detalle: detalleEntrada,
    });

    if (!disenadores.length) {
      await this.dataSource.query(
        `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
        ['Pendiente asignacion de disenador (sin disenadores registrados)', proyectoId],
      );
      ck.disenador_asignacion = {
        estado: 'pendiente',
        origen: opts.origen,
        motivo: 'No hay usuarios con rol disenador en el sistema',
        historial,
      };
      await this.guardarRevisionChecklist(proyectoId, ck);
      if (opts.origen === 'factibilidad') {
        this.notificaciones.notificarFactibilidadDecision(proyectoId, 'Aprobado');
      }
      this.notificaciones.notificarJefePendienteAsignacionDisenador(proyectoId, opts.origen);
      return;
    }

    if (disenadores.length === 1) {
      ck.disenador_asignacion = {
        ...prev,
        origen: opts.origen,
        historial,
      };
      await this.guardarRevisionChecklist(proyectoId, ck);
      await this.asignarDisenadorInterno(
        proyectoId,
        disenadores[0].usuario,
        'sistema',
        true,
      );
      if (opts.origen === 'factibilidad') {
        this.notificaciones.notificarFactibilidadDecision(proyectoId, 'Aprobado');
      }
      return;
    }

    await this.dataSource.query(
      `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
      ['Pendiente asignacion de disenador', proyectoId],
    );
    ck.disenador_asignacion = {
      estado: 'pendiente',
      origen: opts.origen,
      disenador_usuario: null,
      disenador_nombre: null,
      asignado_at: null,
      asignado_por: null,
      auto_asignado: false,
      historial,
    };
    await this.guardarRevisionChecklist(proyectoId, ck);
    if (opts.origen === 'factibilidad') {
      this.notificaciones.notificarFactibilidadDecision(proyectoId, 'Aprobado');
    }
    this.notificaciones.notificarJefePendienteAsignacionDisenador(proyectoId, opts.origen);
  }

  private async asignarDisenadorInterno(
    proyectoId: number,
    disenadorUsuario: string,
    asignadoPor: string,
    auto = false,
  ) {
    const disenadores = await this.listarUsuariosDisenador();
    const match = disenadores.find(
      (d) => String(d.usuario).toLowerCase() === String(disenadorUsuario).toLowerCase(),
    );
    if (!match) {
      throw new BadRequestException('El usuario seleccionado no tiene rol de disenador.');
    }

    const ck = await this.leerRevisionChecklist(proyectoId);
    const prev = ck.disenador_asignacion || {};
    const historial = Array.isArray(prev.historial) ? [...prev.historial] : [];
    historial.push({
      fecha: new Date().toISOString(),
      accion: auto ? 'auto_asignacion' : 'asignacion_jefe',
      disenador_usuario: match.usuario,
      disenador_nombre: match.nombre,
      asignado_por: asignadoPor,
    });

    ck.disenador_asignacion = {
      estado: 'asignado',
      origen: prev.origen || null,
      disenador_usuario: match.usuario,
      disenador_nombre: match.nombre,
      asignado_at: new Date().toISOString(),
      asignado_por: asignadoPor,
      auto_asignado: auto,
      historial,
    };
    await this.guardarRevisionChecklist(proyectoId, ck);

    await this.dataSource.query(
      `UPDATE proyectos_creg075 SET estado_global = ? WHERE id = ?`,
      ['Diseno y factibilidad del servicio', proyectoId],
    );

    await this.habilitarPortalCargaDisenoTrasAprobacionSolicitud(proyectoId);

    this.notificaciones.notificarDisenadorAsignado(proyectoId, match.usuario, match.nombre, auto);
  }

  async listarPendientesAsignacionDisenador() {
    const rows = await this.dataSource.query(
      `SELECT p.id AS proyecto_id, p.codigo, p.nombre, p.municipio, p.estado_global,
              r.checklist_json
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE p.estado_global LIKE '%Pendiente asignacion de disenador%'
       ORDER BY p.updated_at DESC`,
    );
    const disenadores = await this.listarUsuariosDisenador();
    return (rows || []).map((row: any) => {
      let asignacion: Record<string, any> | null = null;
      try {
        const ck = this.parseChecklistJson(row.checklist_json);
        asignacion = ck?.disenador_asignacion || null;
      } catch {
        asignacion = null;
      }
      return {
        proyecto_id: Number(row.proyecto_id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        municipio: row.municipio != null ? String(row.municipio) : null,
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        disenadores_disponibles: disenadores,
        asignacion_actual: asignacion,
      };
    });
  }

  async listarAsignacionDisenadorTrazabilidad() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.municipio, p.estado_global, r.checklist_json,
              r.updated_at AS revision_updated_at
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')
       ORDER BY COALESCE(r.updated_at, p.updated_at) DESC`,
    );
    const out: Array<{
      proyecto_id: number;
      codigo: string;
      nombre: string;
      municipio: string | null;
      estado_global: string | null;
      disenador_asignacion: Record<string, any>;
      revision_updated_at: string | null;
    }> = [];
    for (const row of rows || []) {
      let ck: Record<string, any> = {};
      try {
        const raw = row.checklist_json;
        ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
      } catch {
        continue;
      }
      const da = ck?.disenador_asignacion;
      if (!da || typeof da !== 'object') continue;
      const st = String(da.estado || '').trim();
      const hasHist = Array.isArray(da.historial) && da.historial.length > 0;
      if (!st && !hasHist) continue;
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        municipio: row.municipio != null ? String(row.municipio) : null,
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        disenador_asignacion: da,
        revision_updated_at:
          row.revision_updated_at != null ? String(row.revision_updated_at) : null,
      });
    }
    return out;
  }

  async asignarDisenadorProyecto(
    proyectoId: number,
    body: { disenador_usuario?: string; asignado_por?: string },
  ) {
    const usuario = String(body?.disenador_usuario || '').trim();
    if (!usuario) {
      throw new BadRequestException('Debe indicar el disenador a asignar.');
    }
    const proy = await this.dataSource.query(
      `SELECT id, estado_global FROM proyectos_creg075 WHERE id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!proy?.length) throw new BadRequestException('Proyecto no encontrado.');
    const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
    if (!payload.gestion_documental_aprobada) {
      throw new BadRequestException(
        'Debe aprobar la gestión documental antes de asignar diseñador.',
      );
    }
    const eg = String(proy[0].estado_global || '');
    if (!eg.includes('Pendiente asignacion de disenador')) {
      throw new BadRequestException(
        'El proyecto no esta pendiente de asignacion de disenador.',
      );
    }
    await this.asignarDisenadorInterno(
      proyectoId,
      usuario,
      String(body?.asignado_por || 'jefe'),
      false,
    );
    return {
      ok: true,
      mensaje: `Diseñador ${usuario} asignado. El proyecto continua en etapa de diseño.`,
    };
  }

  async actualizarRevisionAprobacion(id: number, body: any) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [id],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_revision_aprobacion (proyecto_id, proceso_estado, updated_by)
         VALUES (?, 'En revision', ?)`,
        [id, body.updated_by || 'sistema'],
      );
    }

    let prevCk: Record<string, any> = {};
    if (body.checklist_json !== undefined) {
      const prevRows = await this.dataSource.query(
        `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
        [id],
      );
      prevCk = this.parseChecklistJson(prevRows?.[0]?.checklist_json);
    }

    const resultado = await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [id], {
      proceso_estado: body.proceso_estado,
      observaciones: body.observaciones,
      checklist_json:
        body.checklist_json !== undefined
          ? this.normalizeJsonDbValue(body.checklist_json)
          : undefined,
      updated_by: body.updated_by || 'sistema',
    });

    if (body.checklist_json !== undefined) {
      const nextCk =
        typeof body.checklist_json === 'string'
          ? this.parseChecklistJson(body.checklist_json)
          : (body.checklist_json as Record<string, any>) || {};
      this.notificaciones.procesarCambioRevisionChecklist(id, prevCk, nextCk);
    }

    return resultado;
  }

  async listarRedisennoPendientes() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.estado_global, r.checklist_json
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')`,
    );
    const out: Array<{
      proyecto_id: number;
      codigo: string;
      nombre: string;
      estado_global: string | null;
      motivo: string;
      solicitado_at: string | null;
      solicitado_por: string | null;
    }> = [];
    for (const row of rows || []) {
      let ck: Record<string, any> = {};
      try {
        const raw = row.checklist_json;
        ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
      } catch {
        continue;
      }
      const rw = ck?.redisenno_workflow;
      if (!rw || String(rw?.estado || '').trim() !== 'pendiente_admin') continue;
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        motivo: String(rw.motivo || ''),
        solicitado_at: rw.solicitado_at != null ? String(rw.solicitado_at) : null,
        solicitado_por: rw.solicitado_por != null ? String(rw.solicitado_por) : null,
      });
    }
    return out;
  }

  async listarRedisennoTrazabilidad() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.estado_global, r.checklist_json, r.updated_at AS revision_updated_at
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')
       ORDER BY COALESCE(r.updated_at, p.updated_at) DESC`,
    );
    const out: Array<{
      proyecto_id: number;
      codigo: string;
      nombre: string;
      estado_global: string | null;
      redisenno_workflow: Record<string, any>;
      revision_updated_at: string | null;
    }> = [];
    for (const row of rows || []) {
      let ck: Record<string, any> = {};
      try {
        const raw = row.checklist_json;
        ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
      } catch {
        continue;
      }
      const rw = ck?.redisenno_workflow;
      if (!rw || typeof rw !== 'object') continue;
      const st = String(rw?.estado || '').trim();
      const hasHist = Array.isArray(rw.historial) && rw.historial.length > 0;
      const tieneSolicitud = rw.solicitado_at != null || String(rw.motivo || '').trim() !== '';
      const tieneResolucion = rw.resuelto_at != null;
      if (st === 'ninguno' && !hasHist && !tieneSolicitud && !tieneResolucion) continue;
      if (!st && !hasHist && !tieneSolicitud && !tieneResolucion) continue;
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        redisenno_workflow: rw,
        revision_updated_at: row.revision_updated_at != null ? String(row.revision_updated_at) : null,
      });
    }
    return out;
  }

  async resolverRedisenno(
    proyectoId: number,
    body: { decision?: string; comentario_admin?: string; updated_by?: string },
  ) {
    const decision = String(body?.decision || '').toLowerCase().trim();
    if (decision !== 'aprobado' && decision !== 'rechazado') {
      throw new BadRequestException('Decision invalida: use aprobado o rechazado.');
    }
    const rows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!rows?.length) {
      throw new BadRequestException('No hay registro de revision y aprobacion para este proyecto.');
    }
    let ck: Record<string, any> = {};
    try {
      const raw = rows[0].checklist_json;
      ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
    } catch {
      ck = {};
    }
    const prev = ck?.redisenno_workflow || {};
    if (String(prev?.estado || '').trim() !== 'pendiente_admin') {
      throw new BadRequestException('No hay solicitud de rediseño pendiente de administrador.');
    }
    const now = new Date().toISOString();
    const hist = Array.isArray(prev.historial) ? [...prev.historial] : [];
    hist.push({
      fecha: now,
      accion: 'resolucion_admin',
      decision,
      usuario: String(body?.updated_by || 'admin').trim() || 'admin',
      comentario: String(body?.comentario_admin || '').trim() || null,
    });
    const redisenno_workflow = {
      ...prev,
      estado: decision === 'aprobado' ? 'aprobado' : 'rechazado',
      resuelto_at: now,
      comentario_admin: String(body?.comentario_admin || '').trim() || null,
      resuelto_por: String(body?.updated_by || 'admin').trim() || 'admin',
      historial: hist,
    };
    const next = { ...ck, redisenno_workflow };
    const resultado = await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(next),
      updated_by: body.updated_by || 'admin',
    });
    this.notificaciones.notificarRedisennoResolucion(
      proyectoId,
      decision as 'aprobado' | 'rechazado',
      String(body?.comentario_admin || '').trim() || undefined,
    );
    return resultado;
  }

  async listarCartaRemisoriaPendientesJefe() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.estado_global, r.checklist_json
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')`,
    );
    const out: Array<{
      proyecto_id: number;
      codigo: string;
      nombre: string;
      estado_global: string | null;
      documento_cargado_at: string | null;
      documentos: Array<{
        tipo: string;
        etiqueta: string;
        id: number;
        nombre_original: string;
        created_at: string | null;
      }>;
    }> = [];
    for (const row of rows || []) {
      let ck: Record<string, any> = {};
      try {
        const raw = row.checklist_json;
        ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
      } catch {
        continue;
      }
      const cr = ck?.carta_remisoria_jefe;
      if (!cr || String(cr?.estado || '').trim() !== 'pendiente_jefe') continue;
      const documentos = await this.obtenerUltimosDocumentosCartaRemisoriaJefe(Number(row.id));
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        documento_cargado_at: cr.documento_cargado_at != null ? String(cr.documento_cargado_at) : null,
        documentos,
      });
    }
    return out;
  }

  async listarCartaRemisoriaTrazabilidadJefe() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.estado_global, r.checklist_json, r.updated_at AS revision_updated_at
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')
       ORDER BY COALESCE(r.updated_at, p.updated_at) DESC`,
    );
    const out: Array<{
      proyecto_id: number;
      codigo: string;
      nombre: string;
      estado_global: string | null;
      carta_remisoria_jefe: Record<string, any>;
      documentos: Array<{
        tipo: string;
        etiqueta: string;
        id: number;
        nombre_original: string;
        created_at: string | null;
      }>;
      revision_updated_at: string | null;
    }> = [];
    for (const row of rows || []) {
      let ck: Record<string, any> = {};
      try {
        const raw = row.checklist_json;
        ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
      } catch {
        continue;
      }
      const cr = ck?.carta_remisoria_jefe;
      if (!cr || typeof cr !== 'object') continue;
      const estado = String(cr?.estado || '').trim();
      const hasHist = Array.isArray(cr.historial) && cr.historial.length > 0;
      if (!estado && !hasHist) continue;
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        carta_remisoria_jefe: cr,
        documentos: await this.obtenerUltimosDocumentosCartaRemisoriaJefe(Number(row.id)),
        revision_updated_at: row.revision_updated_at != null ? String(row.revision_updated_at) : null,
      });
    }
    return out;
  }

  async resolverCartaRemisoriaJefe(
    proyectoId: number,
    body: { decision?: string; comentario_jefe?: string; updated_by?: string },
  ) {
    const decision = String(body?.decision || '').toLowerCase().trim();
    if (decision !== 'aprobado' && decision !== 'rechazado') {
      throw new BadRequestException('Decision invalida: use aprobado o rechazado.');
    }
    const rows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!rows?.length) {
      throw new BadRequestException('No hay registro de revision y aprobacion para este proyecto.');
    }
    let ck: Record<string, any> = {};
    try {
      const raw = rows[0].checklist_json;
      ck = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
    } catch {
      ck = {};
    }
    const prev = ck?.carta_remisoria_jefe || {};
    if (String(prev?.estado || '').trim() !== 'pendiente_jefe') {
      throw new BadRequestException('No hay carta remisoria pendiente de aprobacion del jefe de proyectos.');
    }
    const now = new Date().toISOString();
    const hist = Array.isArray(prev.historial) ? [...prev.historial] : [];
    hist.push({
      fecha: now,
      accion: 'resolucion_jefe',
      decision,
      usuario: String(body?.updated_by || 'jefe').trim() || 'jefe',
      comentario: String(body?.comentario_jefe || '').trim() || null,
    });
    const carta_remisoria_jefe = {
      ...prev,
      estado: decision === 'aprobado' ? 'aprobado' : 'rechazado',
      resuelto_jefe_at: now,
      comentario_jefe: String(body?.comentario_jefe || '').trim() || null,
      resuelto_jefe_por: String(body?.updated_by || 'jefe').trim() || 'jefe',
      historial: hist,
      ...(decision === 'rechazado'
        ? {
            recarga_requerida_desde: now,
            carta_cargada_at: null,
            comprobante_pago_cargado_at: null,
            documento_cargado_at: null,
          }
        : {}),
    };
    const next: Record<string, any> = { ...ck, carta_remisoria_jefe };
    if (decision === 'aprobado') {
      const prevInt = ck?.interventor_asignacion || {};
      const histInt = Array.isArray(prevInt.historial) ? [...prevInt.historial] : [];
      histInt.push({
        fecha: now,
        accion: 'carta_aprobada_pendiente_interventor',
        detalle: 'Carta y comprobante aprobados — pendiente asignación de interventor',
      });
      next.interventor_asignacion = {
        ...prevInt,
        estado: 'pendiente',
        interventor_usuario: null,
        interventor_nombre: null,
        asignado_at: null,
        asignado_por: null,
        historial: histInt,
      };
    }
    const resultado = await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(next),
      updated_by: body.updated_by || 'jefe',
    });
    this.notificaciones.notificarCartaRemisoriaJefe(
      proyectoId,
      decision as 'aprobado' | 'rechazado',
      String(body?.comentario_jefe || '').trim() || undefined,
    );
    return resultado;
  }

  async listarInterventorPendientesAsignacion() {
    const rows = await this.dataSource.query(
      `SELECT p.id AS proyecto_id, p.codigo, p.nombre, p.municipio, p.estado_global, r.checklist_json
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')`,
    );
    const interventores = await this.listarUsuariosInterventor();
    const out: Array<Record<string, any>> = [];
    for (const row of rows || []) {
      const ck = this.parseChecklistJson(row.checklist_json);
      const cr = ck?.carta_remisoria_jefe || {};
      const ia = ck?.interventor_asignacion || {};
      if (String(cr?.estado || '') !== 'aprobado') continue;
      if (String(ia?.estado || '') === 'asignado') continue;
      out.push({
        proyecto_id: Number(row.proyecto_id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        municipio: row.municipio != null ? String(row.municipio) : null,
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        interventores_disponibles: interventores,
        asignacion_actual: ia,
      });
    }
    return out;
  }

  async asignarInterventorProyecto(
    proyectoId: number,
    body: { interventor_usuario?: string; asignado_por?: string },
  ) {
    const usuario = String(body?.interventor_usuario || '').trim();
    if (!usuario) {
      throw new BadRequestException('Debe indicar el interventor a asignar.');
    }
    const interventores = await this.listarUsuariosInterventor();
    const match = interventores.find(
      (d) => String(d.usuario).toLowerCase() === usuario.toLowerCase(),
    );
    if (!match) {
      throw new BadRequestException('El usuario seleccionado no tiene rol de supervisor (interventor).');
    }
    const rows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!rows?.length) throw new BadRequestException('Proyecto sin revisión.');
    const ck = this.parseChecklistJson(rows[0].checklist_json);
    const cr = ck?.carta_remisoria_jefe || {};
    if (String(cr?.estado || '') !== 'aprobado') {
      throw new BadRequestException('La carta remisoria debe estar aprobada antes de asignar interventor.');
    }
    const prev = ck?.interventor_asignacion || {};
    const hist = Array.isArray(prev.historial) ? [...prev.historial] : [];
    const now = new Date().toISOString();
    hist.push({
      fecha: now,
      accion: 'asignacion_interventor',
      interventor_usuario: match.usuario,
      interventor_nombre: match.nombre,
      asignado_por: String(body?.asignado_por || 'jefe'),
    });
    ck.interventor_asignacion = {
      estado: 'asignado',
      interventor_usuario: match.usuario,
      interventor_nombre: match.nombre,
      asignado_at: now,
      asignado_por: String(body?.asignado_por || 'jefe'),
      historial: hist,
    };
    ck.retie_workflow = {
      estado: 'pendiente_cantidades',
      cantidades: { transformadores: 0, medidores: 0, tc: 0, tp: 0 },
      tipos_requeridos: [],
      validaciones: {},
      historial: [
        {
          fecha: now,
          accion: 'habilitacion_retie',
          detalle: `Interventor ${match.nombre} asignado — el solicitante debe declarar equipos RETIE`,
        },
      ],
    };
    await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(ck),
      updated_by: body?.asignado_por || 'jefe',
    });
    return {
      ok: true,
      mensaje: `Interventor ${match.nombre} asignado. Se habilitó la carga RETIE en el portal del solicitante.`,
    };
  }

  async declararCantidadesRetiePublico(
    proyectoId: number,
    body: { codigo?: string; documento?: string; cantidades?: Record<string, number> },
  ) {
    const codigo = String(body?.codigo || '').trim();
    const documento = String(body?.documento || '').trim();
    if (!codigo || !documento) {
      throw new BadRequestException('Debe enviar codigo y documento.');
    }
    await this.validarAccesoCorreccionProyecto(proyectoId, codigo, documento);
    const rows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    const ck = this.parseChecklistJson(rows?.[0]?.checklist_json);
    const ia = ck?.interventor_asignacion || {};
    if (String(ia?.estado || '') !== 'asignado') {
      throw new BadRequestException('Aún no hay interventor asignado para este proyecto.');
    }
    const cantidades = this.normalizarCantidadesRetie(body?.cantidades || {});
    const total =
      cantidades.transformadores +
      cantidades.medidores +
      cantidades.tc +
      cantidades.tp;
    if (total <= 0) {
      throw new BadRequestException(
        'Indique al menos un equipo (transformador, medidor, TC o TP).',
      );
    }
    const tipos = this.buildTiposRetieDesdeCantidades(cantidades);
    const prevRw = ck?.retie_workflow || {};
    const hist = Array.isArray(prevRw.historial) ? [...prevRw.historial] : [];
    const now = new Date().toISOString();
    hist.push({
      fecha: now,
      accion: 'cantidades_declaradas',
      cantidades,
      total_equipos: total,
    });
    ck.retie_workflow = {
      ...prevRw,
      estado: 'pendiente_carga',
      cantidades,
      cantidades_declaradas_at: now,
      tipos_requeridos: tipos,
      validaciones: prevRw.validaciones || {},
      historial: hist,
    };
    await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(ck),
      updated_by: 'portal',
    });
    return {
      ok: true,
      mensaje: `Se habilitaron ${tipos.length} cargas de documentación RETIE.`,
      tipos_requeridos: tipos,
    };
  }

  async listarInterventorTrazabilidadAsignacion() {
    const rows = await this.dataSource.query(
      `SELECT p.id, p.codigo, p.nombre, p.municipio, p.estado_global, r.checklist_json,
              r.updated_at AS revision_updated_at
       FROM proyectos_creg075 p
       INNER JOIN proyectos_creg075_revision_aprobacion r ON r.proyecto_id = p.id
       WHERE r.checklist_json IS NOT NULL AND TRIM(COALESCE(r.checklist_json, '')) NOT IN ('', '{}')
       ORDER BY COALESCE(r.updated_at, p.updated_at) DESC`,
    );
    const out: Array<Record<string, any>> = [];
    for (const row of rows || []) {
      const ck = this.parseChecklistJson(row.checklist_json);
      const ia = ck?.interventor_asignacion;
      if (!ia || typeof ia !== 'object') continue;
      const st = String(ia.estado || '').trim();
      const hasHist = Array.isArray(ia.historial) && ia.historial.length > 0;
      if (!st && !hasHist) continue;
      out.push({
        proyecto_id: Number(row.id),
        codigo: String(row.codigo || ''),
        nombre: String(row.nombre || ''),
        municipio: row.municipio != null ? String(row.municipio) : null,
        estado_global: row.estado_global != null ? String(row.estado_global) : null,
        interventor_asignacion: ia,
        retie_workflow: ck?.retie_workflow || null,
        revision_updated_at: row.revision_updated_at != null ? String(row.revision_updated_at) : null,
      });
    }
    return out;
  }

  private async validarAccesoCorreccionProyecto(
    proyectoId: number,
    codigo: string,
    documento: string,
  ) {
    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo FROM proyectos_creg075 WHERE id = ? AND BINARY codigo = BINARY ? LIMIT 1`,
      [proyectoId, codigo],
    );
    if (!proyectoRows?.length) throw new BadRequestException('Proyecto no valido.');
    const etapaSolRows = await this.dataSource.query(
      `SELECT observaciones FROM proyectos_creg075_etapas WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio' LIMIT 1`,
      [proyectoId],
    );
    const { formulario } = this.parseSolicitudPayload(etapaSolRows?.[0]?.observaciones || null);
    const docStored = String(formulario?.documento_solicitante || '').trim();
    if (!docStored || docStored !== documento) {
      throw new BadRequestException('El documento no coincide con la solicitud.');
    }
  }

  async actualizarEjecucionObras(id: number, body: any) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_ejecucion_obras WHERE proyecto_id = ? LIMIT 1`,
      [id],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_ejecucion_obras (proyecto_id, proceso_estado, updated_by)
         VALUES (?, 'En revision', ?)`,
        [id, body.updated_by || 'sistema'],
      );
    }

    let prevCk: Record<string, any> = {};
    if (body.checklist_json !== undefined) {
      const prevRows = await this.dataSource.query(
        `SELECT checklist_json FROM proyectos_creg075_ejecucion_obras WHERE proyecto_id = ? LIMIT 1`,
        [id],
      );
      prevCk = this.parseChecklistJson(prevRows?.[0]?.checklist_json);
    }

    const resultado = await this.updateSingleRow('proyectos_creg075_ejecucion_obras', 'proyecto_id = ?', [id], {
      proceso_estado: body.proceso_estado,
      observaciones: body.observaciones,
      checklist_json:
        body.checklist_json !== undefined
          ? this.normalizeJsonDbValue(body.checklist_json)
          : undefined,
      updated_by: body.updated_by || 'sistema',
    });

    if (body.checklist_json !== undefined) {
      const nextCk =
        typeof body.checklist_json === 'string'
          ? this.parseChecklistJson(body.checklist_json)
          : (body.checklist_json as Record<string, any>) || {};
      this.notificaciones.procesarCambioEjecucionChecklist(id, prevCk, nextCk);
    }

    return resultado;
  }

  async actualizarPuestaServicio(id: number, body: any) {
    const exists = await this.dataSource.query(
      `SELECT id FROM proyectos_creg075_puesta_servicio WHERE proyecto_id = ? LIMIT 1`,
      [id],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO proyectos_creg075_puesta_servicio (proyecto_id, proceso_estado, updated_by)
         VALUES (?, 'En revision', ?)`,
        [id, body.updated_by || 'sistema'],
      );
    }
    return this.updateSingleRow('proyectos_creg075_puesta_servicio', 'proyecto_id = ?', [id], {
      tipo_solicitud: body.tipo_solicitud,
      nombre: body.nombre,
      fecha_maniobra: body.fecha_maniobra,
      fecha_fin_estimada: body.fecha_fin_estimada,
      fecha_recepcion_correo: body.fecha_recepcion_correo,
      fecha_recepcion_fisica: body.fecha_recepcion_fisica,
      fecha_maniobra_comite: body.fecha_maniobra_comite,
      maniobra_final_fecha: body.maniobra_final_fecha,
      maniobra_solicitada_proyectos: body.maniobra_solicitada_proyectos,
      dias_entrega_fisica_vs_comite: body.dias_entrega_fisica_vs_comite,
      fecha_instalacion_macromedicion: body.fecha_instalacion_macromedicion,
      macromedicion: body.macromedicion,
      link_carpeta: body.link_carpeta,
      contrato_macromedicion: body.contrato_macromedicion,
      revision_documentos: body.revision_documentos,
      visita_previa: body.visita_previa,
      aviso_macromedicion: body.aviso_macromedicion,
      nuevos_servicios: body.nuevos_servicios,
      devolucion: body.devolucion,
      correccion: body.correccion,
      maniobra_ejecucion: body.maniobra_ejecucion,
      entrega_equipos_contratista: body.entrega_equipos_contratista,
      cuadrilla: body.cuadrilla,
      instalacion: body.instalacion,
      enviar_soportes: body.enviar_soportes,
      seguimiento: body.seguimiento,
      medidor_legalizado: body.medidor_legalizado,
      facturado: body.facturado,
      estado: body.estado,
      alerta: body.alerta,
      observacion: body.observacion,
      avance_porcentaje: body.avance_porcentaje,
      proceso_estado: body.proceso_estado,
      updated_by: body.updated_by || 'sistema',
    });
  }

  async subirDocumentoRevision(
    proyectoId: number,
    tipoDocumento: string,
    archivo?: any,
    etapaHint?: string,
    jwtUser?: { id_cargo?: number; rol?: string | null },
    esCargaPortalPublico = false,
  ) {
    if (!tipoDocumento) {
      throw new BadRequestException('Debe enviar tipo de documento.');
    }
    if (!archivo) {
      throw new BadRequestException('Debe adjuntar un archivo.');
    }
    const safeTipo = String(tipoDocumento).replace(/[^a-z0-9_]/gi, '').toLowerCase();
    if (DOCUMENTOS_SOLO_SOLICITANTE_UPLOAD.has(safeTipo) && !esCargaPortalPublico && !this.esAdminProyectosJwt(jwtUser)) {
      throw new ForbiddenException(
        'Este documento solo puede cargarlo el solicitante por el portal publico. Un administrador de proyectos puede subirlo desde gestion si es necesario.',
      );
    }
    const etapaKey =
      etapaHint ||
      (safeTipo.startsWith('revision_doc_')
        ? 'revision_aprobacion'
        : safeTipo.startsWith('ejecucion_doc_')
          ? 'ejecucion_obras'
          : safeTipo.startsWith('factibilidad_')
            ? 'factibilidad_servicio'
            : safeTipo.startsWith('solicitud_')
              ? 'solicitud_servicio'
              : 'revision_aprobacion');
    const uploadsDir = path.join(process.cwd(), 'uploads', 'proyectos', String(proyectoId));
    await fs.mkdir(uploadsDir, { recursive: true });
    const ext = path.extname(archivo.originalname || '') || '.bin';
    const fileName = `${safeTipo}_${Date.now()}${ext}`;
    const fullPath = path.join(uploadsDir, fileName);
    await fs.writeFile(fullPath, archivo.buffer);
    const rutaRelativa = path
      .relative(process.cwd(), fullPath)
      .replace(/\\/g, '/');

    await this.dataSource.query(
      `INSERT INTO proyectos_creg075_documentos (
          proyecto_id, etapa_key, tipo_documento, nombre_original, nombre_archivo,
          ruta_relativa, mime_type, tamano_bytes, uploaded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        proyectoId,
        etapaKey,
        safeTipo,
        archivo.originalname || fileName,
        fileName,
        rutaRelativa,
        archivo.mimetype || 'application/octet-stream',
        Number(archivo.size || 0),
        'sistema',
      ],
    );

    return { uploaded: true, tipo_documento: safeTipo, etapa_key: etapaKey };
  }

  async subirLiquidacionDiseno(
    proyectoId: number,
    archivo?: any,
    jwtUser?: { id_cargo?: number; rol?: string | null; usuario?: string },
  ) {
    if (!this.esLiquidacionDisenoJwt(jwtUser)) {
      throw new ForbiddenException(
        'Solo el rol de liquidación de diseño o un administrador puede cargar la liquidación.',
      );
    }
    if (!archivo) {
      throw new BadRequestException('Debe adjuntar el archivo de liquidación.');
    }

    const etapaRows = await this.dataSource.query(
      `SELECT observaciones FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio' LIMIT 1`,
      [proyectoId],
    );
    if (!this.disenoAprobadoDesdeObservaciones(etapaRows?.[0]?.observaciones)) {
      throw new BadRequestException(
        'El diseño del proyecto debe estar aprobado antes de cargar la liquidación.',
      );
    }

    const revRows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    if (!revRows?.length) {
      throw new BadRequestException('No hay registro de revisión para este proyecto.');
    }
    let prevCk: Record<string, any> = {};
    try {
      const raw = revRows[0].checklist_json;
      prevCk = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
    } catch {
      prevCk = {};
    }
    const prevLw = prevCk?.liquidacion_diseno_workflow || {};
    const lwEst = String(prevLw?.estado || '').trim();
    if (lwEst === 'enviada' && !this.esAdminProyectosJwt(jwtUser)) {
      throw new BadRequestException('La liquidación ya fue enviada al solicitante.');
    }
    if (lwEst && lwEst !== 'pendiente_carga' && lwEst !== 'enviada') {
      throw new BadRequestException('El flujo de liquidación no está habilitado para este proyecto.');
    }
    if (!lwEst && !this.esAdminProyectosJwt(jwtUser)) {
      throw new BadRequestException(
        'Este proyecto no tiene pendiente la carga de liquidación de diseño.',
      );
    }

    const upload = await this.subirDocumentoRevision(
      proyectoId,
      ProyectosService.TIPO_DOC_LIQUIDACION_DISENO,
      archivo,
      'factibilidad_servicio',
      jwtUser,
      false,
    );

    const docRows = await this.dataSource.query(
      `SELECT id, nombre_original, ruta_relativa, mime_type
       FROM proyectos_creg075_documentos
       WHERE proyecto_id = ? AND tipo_documento = ?
       ORDER BY id DESC LIMIT 1`,
      [proyectoId, ProyectosService.TIPO_DOC_LIQUIDACION_DISENO],
    );
    const docRow = docRows?.[0];
    const now = new Date().toISOString();
    const histLw = Array.isArray(prevLw.historial) ? [...prevLw.historial] : [];
    histLw.push({
      fecha: now,
      accion: 'liquidacion_enviada',
      detalle: 'Liquidación cargada y notificada al solicitante por correo.',
      usuario: String(jwtUser?.usuario || 'liquidacion_diseno').trim() || 'liquidacion_diseno',
      documento_id: docRow?.id != null ? Number(docRow.id) : null,
    });
    const liquidacion_diseno_workflow = {
      ...prevLw,
      estado: 'enviada',
      documento_id: docRow?.id != null ? Number(docRow.id) : null,
      nombre_original: docRow?.nombre_original != null ? String(docRow.nombre_original) : null,
      enviada_at: now,
      enviada_por: String(jwtUser?.usuario || 'liquidacion_diseno').trim() || 'liquidacion_diseno',
      historial: histLw,
    };
    const prevCarta = prevCk?.carta_remisoria_jefe || {};
    const carta_remisoria_jefe = this.buildCartaRemisoriaTrasLiquidacion(prevCarta);
    const nextCk = { ...prevCk, liquidacion_diseno_workflow, carta_remisoria_jefe };

    await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(nextCk),
      updated_by: String(jwtUser?.usuario || 'liquidacion_diseno').trim() || 'liquidacion_diseno',
    });

    if (docRow?.ruta_relativa) {
      try {
        const fullPath = path.join(process.cwd(), String(docRow.ruta_relativa));
        const buffer = await fs.readFile(fullPath);
        this.notificaciones.notificarLiquidacionDisenoEnviada(proyectoId, {
          buffer,
          filename: String(docRow.nombre_original || path.basename(fullPath)),
          mimeType: String(docRow.mime_type || archivo.mimetype || 'application/pdf'),
        });
      } catch {
        this.notificaciones.notificarLiquidacionDisenoEnviada(proyectoId, {
          buffer: Buffer.from(archivo.buffer),
          filename: String(archivo.originalname || 'liquidacion_diseno.pdf'),
          mimeType: String(archivo.mimetype || 'application/pdf'),
        });
      }
    }

    this.notificaciones.procesarCambioRevisionChecklist(proyectoId, prevCk, nextCk);

    return { ...upload, liquidacion_diseno_workflow, carta_remisoria_jefe };
  }

  private esEmailValido(email: string): boolean {
    const e = String(email || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  }

  private puedeGestionarInformeAvanceObra(jwtUser?: {
    id_cargo?: number;
    rol?: string | null;
  }): boolean {
    if (this.esAdminProyectosJwt(jwtUser)) return true;
    const rol = normalizeProyectosRolDb(String(jwtUser?.rol || ''));
    return rol === 'supervisor' || rol === 'jefe';
  }

  async guardarConfigInformeAvanceObra(
    proyectoId: number,
    body: { correo_mantenimiento_default?: string },
    jwtUser?: { id_cargo?: number; rol?: string | null; usuario?: string },
  ) {
    if (!this.puedeGestionarInformeAvanceObra(jwtUser)) {
      throw new ForbiddenException(
        'No tiene permiso para configurar informes de avance de obra.',
      );
    }
    const correo = String(body?.correo_mantenimiento_default || '').trim().toLowerCase();
    if (!this.esEmailValido(correo)) {
      throw new BadRequestException('Debe indicar un correo válido del responsable de mantenimiento.');
    }
    const prevCk = await this.leerRevisionChecklist(proyectoId);
    const prevWf = prevCk?.informe_avance_obra_workflow || {};
    const now = new Date().toISOString();
    const hist = Array.isArray(prevWf.historial) ? [...prevWf.historial] : [];
    hist.push({
      fecha: now,
      accion: 'config_correo_default',
      detalle: `Correo mantenimiento: ${correo}`,
      usuario: String(jwtUser?.usuario || 'sistema').trim() || 'sistema',
    });
    const informe_avance_obra_workflow = {
      ...prevWf,
      correo_mantenimiento_default: correo,
      historial: hist,
    };
    const nextCk = { ...prevCk, informe_avance_obra_workflow };
    await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(nextCk),
      updated_by: String(jwtUser?.usuario || 'sistema').trim() || 'sistema',
    });
    return { ok: true, informe_avance_obra_workflow };
  }

  async subirInformeAvanceObra(
    proyectoId: number,
    archivo: any,
    body: {
      titulo?: string;
      usar_correo_default?: string | boolean;
      correo_destino?: string;
      fila_id?: string;
    },
    jwtUser?: { id_cargo?: number; rol?: string | null; usuario?: string },
  ) {
    if (!this.puedeGestionarInformeAvanceObra(jwtUser)) {
      throw new ForbiddenException('No tiene permiso para cargar informes de avance de obra.');
    }
    if (!archivo) {
      throw new BadRequestException('Debe adjuntar el archivo del informe.');
    }
    const titulo = String(body?.titulo || '').trim() || 'Informe de avance de obra';
    const usarDefault =
      body?.usar_correo_default === true ||
      String(body?.usar_correo_default || '').toLowerCase() === 'true' ||
      String(body?.usar_correo_default || '') === '1';

    const prevCk = await this.leerRevisionChecklist(proyectoId);
    const prevWf = prevCk?.informe_avance_obra_workflow || {};
    const correoDefault = String(prevWf.correo_mantenimiento_default || '').trim().toLowerCase();
    const correoDestinoRaw = String(body?.correo_destino || '').trim().toLowerCase();
    const correoDestino = usarDefault ? correoDefault : correoDestinoRaw;

    if (!this.esEmailValido(correoDestino)) {
      throw new BadRequestException(
        usarDefault
          ? 'Configure primero el correo del responsable de mantenimiento.'
          : 'Debe indicar un correo válido para este informe.',
      );
    }

    const ext = path.extname(archivo.originalname || '').replace(/^\./, '').toLowerCase();
    if (!ext || !EXTENSIONES_INFORME_AVANCE_OBRA.includes(ext)) {
      throw new BadRequestException(
        `Formato no permitido. Use: ${EXTENSIONES_INFORME_AVANCE_OBRA.join(', ')}`,
      );
    }

    const filaId =
      String(body?.fila_id || '')
        .replace(/[^a-z0-9_]/gi, '')
        .toLowerCase()
        .slice(0, 48) || `inf${Date.now()}`;
    const tipoDocumento = buildTipoInformeAvanceObra(filaId);

    const upload = await this.subirDocumentoRevision(
      proyectoId,
      tipoDocumento,
      archivo,
      'ejecucion_obras',
      jwtUser,
      false,
    );

    const docRows = await this.dataSource.query(
      `SELECT id, nombre_original, ruta_relativa, mime_type
       FROM proyectos_creg075_documentos
       WHERE proyecto_id = ? AND tipo_documento = ?
       ORDER BY id DESC LIMIT 1`,
      [proyectoId, tipoDocumento],
    );
    const docRow = docRows?.[0];
    const now = new Date().toISOString();
    const informes = Array.isArray(prevWf.informes) ? [...prevWf.informes] : [];
    informes.push({
      id: filaId,
      titulo,
      tipo_documento: tipoDocumento,
      documento_id: docRow?.id != null ? Number(docRow.id) : null,
      usar_correo_default: usarDefault,
      correo_destino: correoDestino,
      correo_enviado_at: now,
      cargado_at: now,
      cargado_por: String(jwtUser?.usuario || 'sistema').trim() || 'sistema',
    });
    const hist = Array.isArray(prevWf.historial) ? [...prevWf.historial] : [];
    hist.push({
      fecha: now,
      accion: 'informe_cargado',
      detalle: `${titulo} — notificado a ${correoDestino}`,
      usuario: String(jwtUser?.usuario || 'sistema').trim() || 'sistema',
      documento_id: docRow?.id != null ? Number(docRow.id) : null,
    });
    const informe_avance_obra_workflow = {
      ...prevWf,
      correo_mantenimiento_default: correoDefault || prevWf.correo_mantenimiento_default,
      informes,
      historial: hist,
    };
    const nextCk = { ...prevCk, informe_avance_obra_workflow };
    await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
      checklist_json: JSON.stringify(nextCk),
      updated_by: String(jwtUser?.usuario || 'sistema').trim() || 'sistema',
    });

    if (docRow?.ruta_relativa) {
      try {
        const fullPath = path.join(process.cwd(), String(docRow.ruta_relativa));
        const buffer = await fs.readFile(fullPath);
        this.notificaciones.notificarInformeAvanceObraMantenimiento(proyectoId, {
          destinatario: correoDestino,
          tituloInforme: titulo,
          buffer,
          filename: String(docRow.nombre_original || path.basename(fullPath)),
          mimeType: String(docRow.mime_type || archivo.mimetype || 'application/pdf'),
        });
      } catch {
        this.notificaciones.notificarInformeAvanceObraMantenimiento(proyectoId, {
          destinatario: correoDestino,
          tituloInforme: titulo,
          buffer: Buffer.from(archivo.buffer),
          filename: String(archivo.originalname || 'informe_avance_obra.pdf'),
          mimeType: String(archivo.mimetype || 'application/pdf'),
        });
      }
    }

    return { ...upload, informe_avance_obra_workflow, correo_destino: correoDestino };
  }

  async validarDocumentoRevision(
    proyectoId: number,
    body: {
      tipo_documento?: string;
      documento_id?: number;
      estado?: 'Aprobado' | 'Desaprobado';
      observacion?: string;
    },
  ) {
    const tipo = String(body?.tipo_documento || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
    if (!tipo) throw new BadRequestException('Debe enviar tipo_documento.');
    if (body?.estado !== 'Aprobado' && body?.estado !== 'Desaprobado') {
      throw new BadRequestException('Estado de validacion no valido.');
    }
    if (
      body.estado === 'Desaprobado' &&
      !String(body?.observacion || '').trim()
    ) {
      throw new BadRequestException(
        'Debe indicar la observacion al desaprobar un documento.',
      );
    }

    if (this.esTipoDocRetie(tipo)) {
      const rows = await this.dataSource.query(
        `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
        [proyectoId],
      );
      if (!rows?.length) throw new BadRequestException('Proyecto sin revision.');
      let checklist = this.parseChecklistJson(rows[0].checklist_json);
      const rw = checklist?.retie_workflow || {};
      const tiposReq = (Array.isArray(rw.tipos_requeridos) ? rw.tipos_requeridos : []).map((t: string) =>
        String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase(),
      );
      if (!tiposReq.includes(tipo)) {
        throw new BadRequestException('Este documento RETIE no pertenece al proyecto.');
      }
      checklist = this.aplicarValidacionRetieEnChecklist(checklist, tipo, {
        documento_id: body.documento_id,
        estado: body.estado,
        observacion: body.observacion,
      });
      await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
        checklist_json: JSON.stringify(checklist),
        updated_by: 'sistema',
      });
      if (body.estado === 'Desaprobado') {
        this.notificaciones.notificarSupervisionDocumentoRechazado(
          proyectoId,
          this.etiquetaRetieDocumento(tipo),
          String(body.observacion || '').trim(),
        );
      }
      return { updated: true, ambito: 'retie' };
    }

    if (ProyectosService.TIPOS_DOC_FACTIBILIDAD_SOLICITUD.has(tipo)) {
      const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
      payload.doc_validations = payload.doc_validations || {};
      payload.doc_validations[tipo] = {
        documento_id: Number(body.documento_id || 0),
        estado: body.estado,
        observacion: String(body.observacion || '').trim(),
        fecha: new Date().toISOString(),
        tipo_documento: tipo,
      };
      await this.guardarPayloadFactibilidadEtapa(proyectoId, payload);
      return { updated: true, ambito: 'factibilidad' };
    }

    if (this.esTipoGestionDocumental(tipo)) {
      const payload = await this.leerPayloadFactibilidadEtapa(proyectoId);
      if (!payload.gestion_documental_habilitada || payload.gestion_documental_aprobada) {
        throw new BadRequestException(
          'La gestión documental no admite validaciones en el estado actual.',
        );
      }
      payload.doc_validations = payload.doc_validations || {};
      payload.doc_validations[tipo] = {
        documento_id: Number(body.documento_id || 0),
        estado: body.estado,
        observacion: String(body.observacion || '').trim(),
        fecha: new Date().toISOString(),
        tipo_documento: tipo,
      };
      await this.guardarPayloadFactibilidadEtapa(proyectoId, payload);
      return { updated: true, ambito: 'gestion_documental' };
    }

    const isEjecucion = tipo.startsWith('ejecucion_doc_');
    const tableName = isEjecucion
      ? 'proyectos_creg075_ejecucion_obras'
      : 'proyectos_creg075_revision_aprobacion';
    const suffix = tipo.startsWith('revision_doc_')
      ? tipo.replace('revision_doc_', '')
      : tipo.startsWith('ejecucion_doc_')
        ? tipo.replace('ejecucion_doc_', '')
        : tipo;

    const exists = await this.dataSource.query(
      `SELECT id, checklist_json
       FROM ${tableName}
       WHERE proyecto_id = ?
       LIMIT 1`,
      [proyectoId],
    );
    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO ${tableName} (proyecto_id, proceso_estado, updated_by)
         VALUES (?, 'En revision', 'sistema')`,
        [proyectoId],
      );
    }

    const row = await this.dataSource.query(
      `SELECT checklist_json
       FROM ${tableName}
       WHERE proyecto_id = ?
       LIMIT 1`,
      [proyectoId],
    );
    let checklist: Record<string, any> = {};
    try {
      checklist = row?.[0]?.checklist_json ? JSON.parse(row[0].checklist_json) : {};
    } catch {
      checklist = {};
    }

    checklist[`doc__${suffix}`] = body.estado === 'Aprobado' ? 1 : 0;
    checklist[`doc_obs__${suffix}`] = String(body.observacion || '');
    checklist[`doc_validation__${suffix}`] = {
      documento_id: Number(body.documento_id || 0),
      estado: body.estado,
      observacion: String(body.observacion || ''),
      fecha: new Date().toISOString(),
      tipo_documento: tipo,
    };

    if (tipo.startsWith('revision_doc_') && !isEjecucion) {
      this.sincronizarSupervisionCorreccionEnChecklist(checklist);
    }

    await this.dataSource.query(
      `UPDATE ${tableName}
       SET checklist_json = ?, updated_by = 'sistema'
       WHERE proyecto_id = ?`,
      [JSON.stringify(checklist), proyectoId],
    );

    if (
      body.estado === 'Desaprobado' &&
      tipo.startsWith('revision_doc_') &&
      !isEjecucion
    ) {
      this.notificaciones.notificarSupervisionDocumentoRechazado(
        proyectoId,
        this.etiquetaDocumentoPublico(tipo),
        String(body.observacion || '').trim(),
      );
    }

    return { updated: true };
  }

  async verDocumentoArchivo(docId: number) {
    const docs = await this.dataSource.query(
      `SELECT id, nombre_original, ruta_relativa, mime_type
       FROM proyectos_creg075_documentos
       WHERE id = ?
       LIMIT 1`,
      [docId],
    );
    const doc = docs?.[0];
    if (!doc?.ruta_relativa) {
      throw new BadRequestException('Documento no encontrado.');
    }
    const fullPath = path.join(process.cwd(), String(doc.ruta_relativa));
    const content = await fs.readFile(fullPath);
    return {
      fileName: String(doc.nombre_original || 'documento.pdf'),
      mimeType: String(doc.mime_type || 'application/octet-stream'),
      contentBase64: content.toString('base64'),
    };
  }

  async accesoCorreccionSolicitud(codigo: string, documento: string) {
    if (!codigo || !documento) {
      throw new BadRequestException('Debe enviar codigo del proyecto y numero de documento.');
    }

    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo, nombre, solicitud_decision, estado_global
       FROM proyectos_creg075
       WHERE BINARY codigo = BINARY ?
       LIMIT 1`,
      [codigo],
    );
    const proyecto = proyectoRows?.[0];
    if (!proyecto) {
      throw new BadRequestException('No existe solicitud con ese codigo.');
    }

    const etapaRows = await this.dataSource.query(
      `SELECT observaciones
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio'
       LIMIT 1`,
      [proyecto.id],
    );
    const { formulario, meta } = this.parseSolicitudPayload(etapaRows?.[0]?.observaciones || null);
    const docStored = String(formulario?.documento_solicitante || '').trim();
    if (!docStored || docStored !== String(documento).trim()) {
      throw new BadRequestException('El documento no coincide con la solicitud.');
    }

    const editableFields = Array.isArray(meta?.editable_fields)
      ? meta.editable_fields.filter((f: any) => typeof f === 'string')
      : [];
    const solicitudDevuelta =
      proyecto.solicitud_decision === 'Devuelto' && editableFields.length > 0;

    const etapaFactRows = await this.dataSource.query(
      `SELECT observaciones
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio'
       LIMIT 1`,
      [proyecto.id],
    );
    let factPayload = this.parseFactibilidadEtapaPayload(
      etapaFactRows?.[0]?.observaciones,
    );
    const docsMap = await this.mapDocumentosProyectoPortal(proyecto.id);
    let disenoObsAcceso: Record<string, any> = {};
    try {
      const rawObsA = etapaFactRows?.[0]?.observaciones;
      const oA =
        typeof rawObsA === 'string' && rawObsA.trim().startsWith('{')
          ? JSON.parse(rawObsA)
          : {};
      disenoObsAcceso = oA?.diseno && typeof oA.diseno === 'object' ? oA.diseno : {};
    } catch {
      disenoObsAcceso = {};
    }
    const solicitudAprobada =
      String(proyecto.solicitud_decision || '').trim() === 'Aprobado';
    if (solicitudAprobada && !factPayload.gestion_documental_habilitada) {
      await this.habilitarPortalGestionDocumentalTrasAprobacionSolicitud(proyecto.id);
      factPayload = await this.leerPayloadFactibilidadEtapa(proyecto.id);
    }
    if (factPayload.gestion_documental_habilitada && !factPayload.gestion_documental_aprobada) {
      factPayload = await this.sincronizarTiposGestionDocumentalPendientes(proyecto.id);
    }
    if (solicitudAprobada && factPayload.gestion_documental_aprobada) {
      const faltantesDiseno = await this.listarDisenoDocsFaltantes(proyecto.id);
      if (
        faltantesDiseno.length &&
        (!factPayload.solicitud_aprobada_diseno_portal || !factPayload.public_upload_enabled)
      ) {
        await this.habilitarPortalCargaDisenoTrasAprobacionSolicitud(proyecto.id);
        factPayload = await this.leerPayloadFactibilidadEtapa(proyecto.id);
      }
    }
    const exts =
      factPayload.allowed_extensions.length > 0
        ? factPayload.allowed_extensions
        : ['pdf', 'png', 'jpg', 'jpeg'];
    const extsDiseno = ProyectosService.EXTENSIONES_DISENO_PORTAL;
    let tiposPortalReq = [...(factPayload.required_doc_types || [])];
    if (
      factPayload.solicitud_aprobada_diseno_portal &&
      factPayload.public_upload_enabled
    ) {
      tiposPortalReq = [
        ...new Set([
          ...tiposPortalReq,
          ...ProyectosService.TIPOS_DOC_DISENO_PORTAL,
        ]),
      ];
    }
    const tiposFiltrados = this.filtrarTiposHabilitadosPortal(
      tiposPortalReq.map((t) => String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase()),
      docsMap,
      factPayload,
      disenoObsAcceso,
    );
    let documentos_habilitados =
      factPayload.public_upload_enabled && tiposFiltrados.length
        ? tiposFiltrados.map((safe: string) => ({
            tipo: safe,
            etiqueta: this.etiquetaDocumentoPublico(safe),
            etapa_key: ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(safe)
              ? 'factibilidad_servicio'
              : 'solicitud_servicio',
            extensiones: ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(safe)
              ? extsDiseno
              : exts,
          }))
        : [];

    const revCkRows = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyecto.id],
    );
    let revCkAcceso: Record<string, any> = {};
    try {
      const rawA = revCkRows?.[0]?.checklist_json;
      revCkAcceso = typeof rawA === 'string' ? JSON.parse(rawA || '{}') : rawA || {};
    } catch {
      revCkAcceso = {};
    }
    const crjAcceso = revCkAcceso?.carta_remisoria_jefe || {};
    const crjEst = String(crjAcceso?.estado || '').trim();
    if (
      this.liquidacionDisenoCumplida(revCkAcceso) &&
      this.cartaRemisoriaJefePermiteCargaPortal(crjEst)
    ) {
      const extCarta = Array.isArray(crjAcceso.extensiones_carga)
        ? crjAcceso.extensiones_carga.map((x: any) => String(x || '').toLowerCase().replace(/^\./, ''))
        : ['pdf', 'jpg', 'jpeg', 'png'];
      const existentes = new Set(documentos_habilitados.map((d: { tipo: string }) => d.tipo));
      for (const tipo of ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE) {
        if (existentes.has(tipo)) continue;
        documentos_habilitados.push({
          tipo,
          etiqueta: this.etiquetaDocumentoPublico(tipo),
          etapa_key: 'revision_aprobacion',
          extensiones: extCarta.length ? extCarta : ['pdf', 'jpg', 'jpeg', 'png'],
        });
        existentes.add(tipo);
      }
    }

    const supCorr = revCkAcceso?.supervision_correccion || {};
    if (supCorr?.activo && Array.isArray(supCorr.required_doc_types)) {
      const extsSup = Array.isArray(supCorr.allowed_extensions)
        ? supCorr.allowed_extensions.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : ['pdf', 'jpg', 'jpeg', 'png', 'awd'];
      const existentes = new Set(documentos_habilitados.map((d: { tipo: string }) => d.tipo));
      for (const tipoRaw of supCorr.required_doc_types) {
        const safe = String(tipoRaw || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
        if (!safe.startsWith('revision_doc_') || existentes.has(safe)) continue;
        documentos_habilitados.push({
          tipo: safe,
          etiqueta: this.etiquetaDocumentoPublico(safe),
          etapa_key: 'revision_aprobacion',
          extensiones: extsSup.length ? extsSup : ['pdf', 'jpg', 'jpeg', 'png', 'awd'],
        });
        existentes.add(safe);
      }
    }

    const gc = revCkAcceso?.grandes_clientes_workflow || {};
    const gcEstadoAcceso = String(gc?.estado || '').trim();
    const gcPortalActivo =
      gcEstadoAcceso === 'pendiente_documentos_solicitante' ||
      gcEstadoAcceso === 'solicitud_devuelta';
    if (gcPortalActivo && Array.isArray(gc.required_doc_types) && gc.required_doc_types.length) {
      const extsGc = Array.isArray(gc.allowed_extensions)
        ? gc.allowed_extensions.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : ['pdf', 'jpg', 'jpeg', 'png', 'awd'];
      const gcDisponibles = new Set(docsMap.keys());
      const existentes = new Set(documentos_habilitados.map((d: { tipo: string }) => d.tipo));
      for (const tipoRaw of gc.required_doc_types) {
        const safe = String(tipoRaw || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
        const permitirReemplazoSolicitud =
          gcEstadoAcceso === 'solicitud_devuelta' &&
          safe === 'revision_doc_solicitud_grandes_clientes';
        if (
          !ProyectosService.TIPOS_DOC_GRANDES_CLIENTES_PORTAL.has(safe) ||
          existentes.has(safe) ||
          (gcDisponibles.has(safe) && !permitirReemplazoSolicitud)
        ) {
          continue;
        }
        documentos_habilitados.push({
          tipo: safe,
          etiqueta: this.etiquetaDocumentoPublico(safe),
          etapa_key: 'revision_aprobacion',
          extensiones: extsGc.length ? extsGc : ['pdf', 'jpg', 'jpeg', 'png', 'awd'],
        });
        existentes.add(safe);
      }
    }

    const iaAcc = revCkAcceso?.interventor_asignacion || {};
    const rwAcc = revCkAcceso?.retie_workflow || {};
    const intAsignadoAcc = String(iaAcc?.estado || '').trim() === 'asignado';
    const rwEstAcc = intAsignadoAcc ? this.calcularEstadoRetieWorkflow(rwAcc) : '';
    if (intAsignadoAcc && (rwEstAcc === 'pendiente_carga' || rwEstAcc === 'pendiente_revision')) {
      const extRetie = ['pdf', 'jpg', 'jpeg', 'png', 'awd'];
      const valRetieAcc =
        rwAcc.validaciones && typeof rwAcc.validaciones === 'object' ? rwAcc.validaciones : {};
      const tiposRetie = Array.isArray(rwAcc.tipos_requeridos) ? rwAcc.tipos_requeridos : [];
      const existentesRetie = new Set(documentos_habilitados.map((d: { tipo: string }) => d.tipo));
      for (const tipoRaw of tiposRetie) {
        const safe = String(tipoRaw || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
        if (!this.retiePortalPuedeSubirTipo(rwAcc, safe, docsMap)) continue;
        if (existentesRetie.has(safe)) continue;
        documentos_habilitados.push({
          tipo: safe,
          etiqueta: this.etiquetaDocumentoPublico(safe),
          etapa_key: 'revision_aprobacion',
          extensiones: extRetie,
        });
        existentesRetie.add(safe);
      }
    }

    let obsDisenoPortal = '';
    try {
      const rawObs = etapaFactRows?.[0]?.observaciones;
      const o =
        typeof rawObs === 'string' && rawObs.trim().startsWith('{')
          ? JSON.parse(rawObs)
          : {};
      const obsD = String(o?.diseno?.observacion || '').trim();
      const dev = Array.isArray(o?.diseno?.documentos_devueltos)
        ? o.diseno.documentos_devueltos.filter((d: string) => d === 'plano' || d === 'presupuesto')
        : [];
      if (obsD) obsDisenoPortal = obsD;
      if (dev.length) {
        const etq = dev.map((d: string) => (d === 'plano' ? 'plano' : 'presupuesto')).join(' y ');
        obsDisenoPortal = [obsDisenoPortal, `Debe volver a cargar: ${etq}.`].filter(Boolean).join(' ');
      }
    } catch {
      obsDisenoPortal = '';
    }

    let obsSupervisionPortal = '';
    const supDocs = Array.isArray(supCorr?.documentos) ? supCorr.documentos : [];
    if (supCorr?.activo && supDocs.length) {
      obsSupervisionPortal = supDocs
        .map((d: any) => {
          const etq = String(d?.etiqueta || this.etiquetaDocumentoPublico(d?.tipo || ''));
          const obs = String(d?.observacion || '').trim();
          return obs ? `${etq}: ${obs}` : etq;
        })
        .join('\n');
    }

    const obsFactibilidad = String(factPayload.resena || '').trim();
    const obsDocsFact = Object.entries(factPayload.doc_validations || {})
      .filter(([, v]: [string, any]) => String(v?.estado || '') === 'Desaprobado')
      .map(([k, v]: [string, any]) => {
        const etq = this.etiquetaDocumentoPublico(k);
        const obs = String(v?.observacion || '').trim();
        return obs ? `${etq}: ${obs}` : etq;
      })
      .join('\n');
    let obsGcPortal = '';
    if (gcPortalActivo) {
      const obsSol = String(gc?.observacion_solicitud || '').trim();
      if (obsSol) {
        obsGcPortal =
          gcEstadoAcceso === 'solicitud_devuelta'
            ? `Grandes clientes — solicitud devuelta: ${obsSol}`
            : obsSol;
      }
    }

    const observacionesCombinadas = [
      obsFactibilidad,
      obsDocsFact,
      obsDisenoPortal,
      obsSupervisionPortal,
      obsGcPortal,
    ]
      .filter(Boolean)
      .join('\n\n');

    const campos = solicitudDevuelta
      ? editableFields.reduce((acc: Record<string, any>, key: string) => {
          acc[key] = formulario?.[key] ?? '';
          return acc;
        }, {})
      : {};

    const habilitadosSet = new Set<string>(
      documentos_habilitados.map((d: { tipo: string }) => d.tipo),
    );
    let disenoObs: Record<string, any> = {};
    try {
      const rawObs = etapaFactRows?.[0]?.observaciones;
      const o =
        typeof rawObs === 'string' && rawObs.trim().startsWith('{')
          ? JSON.parse(rawObs)
          : {};
      disenoObs = o?.diseno && typeof o.diseno === 'object' ? o.diseno : {};
    } catch {
      disenoObs = {};
    }
    const trazabilidad = this.buildPortalTrazabilidadSolicitante({
      solicitudDevuelta,
      solicitudAprobada,
      factPayload,
      revCk: revCkAcceso,
      disenoObs,
      docsMap,
      habilitadosSet,
      extsDefault: exts,
    });
    const instruccion_modal = this.buildPortalInstruccionModal({
      solicitudDevuelta,
      observaciones: solicitudDevuelta
        ? String(meta?.revision_observaciones || '')
        : observacionesCombinadas,
      editableFields,
      documentosHabilitados: documentos_habilitados,
      trazabilidad,
    });
    const tieneAccionPendiente =
      solicitudDevuelta ||
      documentos_habilitados.length > 0 ||
      (intAsignadoAcc && rwEstAcc === 'pendiente_cantidades');

    const retiePortal = intAsignadoAcc
      ? {
          activo: true,
          pendiente_cantidades: rwEstAcc === 'pendiente_cantidades',
          estado: rwEstAcc || 'pendiente_cantidades',
          cantidades: rwAcc.cantidades || {
            transformadores: 0,
            medidores: 0,
            tc: 0,
            tp: 0,
          },
          tipos_requeridos: Array.isArray(rwAcc.tipos_requeridos) ? rwAcc.tipos_requeridos : [],
          interventor_nombre: iaAcc.interventor_nombre || iaAcc.interventor_usuario || null,
        }
      : null;

    return {
      proyecto: {
        id: proyecto.id,
        codigo: proyecto.codigo,
        nombre: proyecto.nombre,
        estado_global: proyecto.estado_global,
      },
      editable_fields: solicitudDevuelta ? editableFields : [],
      campos,
      observaciones: solicitudDevuelta
        ? String(meta?.revision_observaciones || '')
        : observacionesCombinadas,
      puede_corregir_campos: solicitudDevuelta,
      puede_subir_documentos: documentos_habilitados.length > 0,
      tiene_accion_pendiente: tieneAccionPendiente,
      situacion_portal: tieneAccionPendiente
        ? trazabilidad.resumen
        : trazabilidad.resumen,
      trazabilidad,
      instruccion_modal,
      documentos_habilitados,
      retie_portal: retiePortal,
      motivo_correccion: documentos_habilitados.length
        ? documentos_habilitados.some((d: { tipo: string }) =>
            ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(d.tipo),
          )
          ? 'documentos_diseno'
          : documentos_habilitados.some((d: { tipo: string }) =>
                ProyectosService.TIPOS_DOC_GRANDES_CLIENTES_PORTAL.has(d.tipo),
              )
            ? 'documentos_grandes_clientes'
            : documentos_habilitados.some((d: { tipo: string }) => /^retie_/.test(d.tipo))
              ? 'documentos_retie'
              : documentos_habilitados.some((d: { tipo: string }) =>
                    String(d.tipo).startsWith('revision_doc_'),
                  )
                ? 'documentos_supervision'
                : 'documentos_factibilidad'
        : solicitudDevuelta
          ? 'solicitud_datos'
          : null,
    };
  }

  async subirDocumentoCorreccionPublica(
    proyectoId: number,
    tipoDocumentoRaw: string,
    archivo: any,
    codigo?: string,
    documento?: string,
    etapaKeyHint?: string,
  ) {
    const codigoS = String(codigo || '').trim();
    const documentoS = String(documento || '').trim();
    if (!codigoS || !documentoS) {
      throw new BadRequestException('Debe enviar codigo y documento.');
    }
    if (!archivo) {
      throw new BadRequestException('Debe adjuntar un archivo.');
    }

    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo
       FROM proyectos_creg075
       WHERE id = ? AND BINARY codigo = BINARY ?
       LIMIT 1`,
      [proyectoId, codigoS],
    );
    if (!proyectoRows?.length) {
      throw new BadRequestException('Proyecto no valido.');
    }

    const etapaSolRows = await this.dataSource.query(
      `SELECT observaciones
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio'
       LIMIT 1`,
      [proyectoId],
    );
    const { formulario } = this.parseSolicitudPayload(etapaSolRows?.[0]?.observaciones || null);
    const docStored = String(formulario?.documento_solicitante || '').trim();
    if (!docStored || docStored !== documentoS) {
      throw new BadRequestException('El documento no coincide con la solicitud.');
    }

    const safeTipo = String(tipoDocumentoRaw || '').replace(/[^a-z0-9_]/gi, '').toLowerCase();
    if (!safeTipo) {
      throw new BadRequestException('Tipo de documento no valido.');
    }

    let factPayloadPub = await this.leerPayloadFactibilidadEtapa(proyectoId);
    if (factPayloadPub.gestion_documental_habilitada && !factPayloadPub.gestion_documental_aprobada) {
      factPayloadPub = await this.sincronizarTiposGestionDocumentalPendientes(proyectoId);
    }
    const pub = {
      public_upload_enabled: factPayloadPub.public_upload_enabled,
      required_doc_types: factPayloadPub.required_doc_types,
      allowed_extensions: factPayloadPub.allowed_extensions,
    };
    const esDocFactibilidadSolicitud =
      ProyectosService.TIPOS_DOC_FACTIBILIDAD_SOLICITUD.has(safeTipo);
    const esDocDisenoPortal = ProyectosService.TIPOS_DOC_DISENO_PORTAL.has(safeTipo);
    const esDocGestionDocumental = this.esTipoGestionDocumental(safeTipo);

    const revRowsPub = await this.dataSource.query(
      `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
      [proyectoId],
    );
    let revCkPub: Record<string, any> = {};
    try {
      const rawP = revRowsPub?.[0]?.checklist_json;
      revCkPub = typeof rawP === 'string' ? JSON.parse(rawP || '{}') : rawP || {};
    } catch {
      revCkPub = {};
    }
    const crPub = revCkPub?.carta_remisoria_jefe || {};
    const crEstPub = String(crPub?.estado || '').trim();
    const cartaJefePuedeSubir =
      this.esDocCartaRemisoriaJefePortal(safeTipo) &&
      this.liquidacionDisenoCumplida(revCkPub) &&
      this.cartaRemisoriaJefePermiteCargaPortal(crEstPub);
    const gcPub = revCkPub?.grandes_clientes_workflow || {};
    const gcEstadoPub = String(gcPub?.estado || '').trim();
    const gcPuedeSubirSolicitante =
      (gcEstadoPub === 'pendiente_documentos_solicitante' ||
        gcEstadoPub === 'solicitud_devuelta') &&
      Array.isArray(gcPub.required_doc_types) &&
      gcPub.required_doc_types
        .map((t: string) => String(t || '').replace(/[^a-z0-9_]/gi, '').toLowerCase())
        .includes(safeTipo) &&
      ProyectosService.TIPOS_DOC_GRANDES_CLIENTES_PORTAL.has(safeTipo);
    const supCorrPub = revCkPub?.supervision_correccion || {};
    const supervisionPuedeSubir =
      safeTipo.startsWith('revision_doc_') &&
      !this.esDocCartaRemisoriaJefePortal(safeTipo) &&
      Boolean(supCorrPub?.activo) &&
      (supCorrPub.required_doc_types || [])
        .map((t: string) => String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase())
        .includes(safeTipo);
    const rwPub = revCkPub?.retie_workflow || {};
    const docsMapPub = await this.mapDocumentosProyectoPortal(proyectoId);
    const retiePuedeSubir =
      this.esTipoDocRetie(safeTipo) &&
      String(revCkPub?.interventor_asignacion?.estado || '') === 'asignado' &&
      this.retiePortalPuedeSubirTipo(rwPub, safeTipo, docsMapPub);

    let allowed = false;
    let allowedExts: string[] = [];
    if (pub.public_upload_enabled && (esDocFactibilidadSolicitud || esDocDisenoPortal || esDocGestionDocumental)) {
      const payloadFull = await this.leerPayloadFactibilidadEtapa(proyectoId);
      let disenoDev: Record<string, any> = {};
      try {
        const rowsObs = await this.dataSource.query(
          `SELECT observaciones FROM proyectos_creg075_etapas
           WHERE proyecto_id = ? AND etapa_key = 'factibilidad_servicio' LIMIT 1`,
          [proyectoId],
        );
        const o =
          typeof rowsObs?.[0]?.observaciones === 'string' &&
          rowsObs[0].observaciones.trim().startsWith('{')
            ? JSON.parse(rowsObs[0].observaciones)
            : {};
        disenoDev = o?.diseno && typeof o.diseno === 'object' ? o.diseno : {};
      } catch {
        disenoDev = {};
      }
      const reqList = this.filtrarTiposHabilitadosPortal(
        (payloadFull.required_doc_types || []).map((t: string) =>
          String(t).replace(/[^a-z0-9_]/gi, '').toLowerCase(),
        ),
        await this.mapDocumentosProyectoPortal(proyectoId),
        payloadFull,
        disenoDev,
      );
      if (reqList.includes(safeTipo)) {
        allowed = true;
        allowedExts = esDocDisenoPortal
          ? ProyectosService.EXTENSIONES_DISENO_PORTAL
          : esDocGestionDocumental
            ? [...EXTENSIONES_GESTION_DOCUMENTAL_PORTAL]
            : pub.allowed_extensions.length > 0
              ? pub.allowed_extensions
              : ['pdf', 'png', 'jpg', 'jpeg', 'awd'];
      }
    }
    if (!allowed && cartaJefePuedeSubir) {
      allowed = true;
      allowedExts = Array.isArray(crPub.extensiones_carga)
        ? crPub.extensiones_carga.map((x: any) => String(x || '').toLowerCase().replace(/^\./, ''))
        : ['pdf', 'png', 'jpg', 'jpeg'];
    }
    if (!allowed && gcPuedeSubirSolicitante) {
      allowed = true;
      allowedExts = Array.isArray(gcPub.allowed_extensions)
        ? gcPub.allowed_extensions.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : ['pdf', 'png', 'jpg', 'jpeg', 'awd'];
    }
    if (!allowed && supervisionPuedeSubir) {
      allowed = true;
      allowedExts = Array.isArray(supCorrPub.allowed_extensions)
        ? supCorrPub.allowed_extensions.map((x: any) =>
            String(x || '').toLowerCase().replace(/^\./, ''),
          )
        : ['pdf', 'png', 'jpg', 'jpeg', 'awd'];
    }
    if (!allowed && retiePuedeSubir) {
      allowed = true;
      allowedExts = ['pdf', 'png', 'jpg', 'jpeg', 'awd'];
    }
    if (!allowed) {
      throw new BadRequestException(
        'Este tipo de documento no esta habilitado para carga por el solicitante en este momento.',
      );
    }

    const extFile = path.extname(archivo.originalname || '').replace(/^\./, '').toLowerCase();
    if (!extFile || !allowedExts.includes(extFile)) {
      throw new BadRequestException(`Extension no permitida. Use: ${allowedExts.join(', ')}`);
    }

    const etapaKey = (etapaKeyHint || '').trim() || this.etapaKeyDesdeTipoDocumento(safeTipo);
    const out = await this.subirDocumentoRevision(proyectoId, safeTipo, archivo, etapaKey, undefined, true);

    if ((esDocFactibilidadSolicitud || esDocGestionDocumental) && pub.public_upload_enabled) {
      const payloadFact = await this.leerPayloadFactibilidadEtapa(proyectoId);
      payloadFact.doc_validations = payloadFact.doc_validations || {};
      payloadFact.doc_validations[safeTipo] = {
        estado: 'Pendiente',
        observacion: '',
        documento_id: 0,
        fecha: new Date().toISOString(),
        tipo_documento: safeTipo,
      };
      await this.guardarPayloadFactibilidadEtapa(proyectoId, payloadFact);
      this.notificaciones.notificarCorreccionRecibida(proyectoId);
    }
    if (esDocDisenoPortal && pub.public_upload_enabled) {
      await this.sincronizarPortalDisenoTrasCarga(proyectoId);
      this.notificaciones.notificarCorreccionRecibida(proyectoId);
    }

    if (supervisionPuedeSubir) {
      const docRows = await this.dataSource.query(
        `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, safeTipo],
      );
      const docId = Number(docRows?.[0]?.id || 0);
      const payloadRev = await this.dataSource.query(
        `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
        [proyectoId],
      );
      let ckSup = this.parseChecklistJson(payloadRev?.[0]?.checklist_json);
      const suffix = safeTipo.replace('revision_doc_', '');
      ckSup[`doc_validation__${suffix}`] = {
        documento_id: docId,
        estado: 'Pendiente',
        observacion: '',
        fecha: new Date().toISOString(),
        tipo_documento: safeTipo,
      };
      this.sincronizarSupervisionCorreccionEnChecklist(ckSup);
      await this.dataSource.query(
        `UPDATE proyectos_creg075_revision_aprobacion SET checklist_json = ?, updated_by = 'portal' WHERE proyecto_id = ?`,
        [JSON.stringify(ckSup), proyectoId],
      );
      this.notificaciones.notificarCorreccionRecibida(proyectoId);
    }

    if (gcPuedeSubirSolicitante) {
      const payloadRev = await this.dataSource.query(
        `SELECT checklist_json FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ? LIMIT 1`,
        [proyectoId],
      );
      const ckGc = this.parseChecklistJson(payloadRev?.[0]?.checklist_json);
      const gcWf = ckGc.grandes_clientes_workflow || {};
      const gcEstadoCk = String(gcWf?.estado || '').trim();
      let nextGcEstado = gcEstadoCk;
      if (
        gcEstadoCk === 'solicitud_devuelta' &&
        safeTipo === 'revision_doc_solicitud_grandes_clientes'
      ) {
        nextGcEstado = 'solicitud_recargada_pendiente_revision';
        ckGc.grandes_clientes_workflow = {
          ...gcWf,
          estado: nextGcEstado,
          required_doc_types: [],
          updated_at: new Date().toISOString(),
        };
      } else {
        const req = Array.isArray(gcWf.required_doc_types)
          ? gcWf.required_doc_types.map((t: any) =>
              String(t || '').replace(/[^a-z0-9_]/gi, '').toLowerCase(),
            )
          : [];
        const rowsDocs = await this.dataSource.query(
          `SELECT tipo_documento FROM proyectos_creg075_documentos WHERE proyecto_id = ?`,
          [proyectoId],
        );
        const disponibles = new Set(
          (rowsDocs || []).map((r: any) =>
            String(r?.tipo_documento || '').replace(/[^a-z0-9_]/gi, '').toLowerCase(),
          ),
        );
        const faltantes = req.filter((t: string) => !disponibles.has(t));
        nextGcEstado = faltantes.length
          ? 'pendiente_documentos_solicitante'
          : 'documentos_recibidos_pendiente_provisional';
        ckGc.grandes_clientes_workflow = {
          ...gcWf,
          estado: nextGcEstado,
          updated_at: new Date().toISOString(),
        };
      }
      await this.dataSource.query(
        `UPDATE proyectos_creg075_revision_aprobacion SET checklist_json = ?, updated_by = 'portal' WHERE proyecto_id = ?`,
        [JSON.stringify(ckGc), proyectoId],
      );
      if (nextGcEstado !== gcEstadoPub) {
        const nextCkGc = { ...revCkPub, grandes_clientes_workflow: ckGc.grandes_clientes_workflow };
        this.notificaciones.procesarCambioRevisionChecklist(proyectoId, revCkPub, nextCkGc);
      } else {
        this.notificaciones.notificarCorreccionRecibida(proyectoId);
      }
    }

    if (cartaJefePuedeSubir) {
      const nowCarta = new Date().toISOString();
      const hist = Array.isArray(crPub.historial) ? [...crPub.historial] : [];
      const detalleCarta =
        safeTipo === 'revision_doc_carta_remisoria'
          ? 'Carta remisoria cargada por portal publico'
          : 'Comprobante de pago diseño cargado por portal publico';
      hist.push({
        fecha: nowCarta,
        accion: 'documento_cargado_solicitante',
        detalle: detalleCarta,
        tipo_documento: safeTipo,
      });
      const desdeRecarga =
        crEstPub === 'rechazado'
          ? String(crPub.recarga_requerida_desde || crPub.resuelto_jefe_at || '').trim() || null
          : null;
      const completos = await this.cartaRemisoriaJefeDocumentosCompletos(proyectoId, desdeRecarga);
      const nextCr: Record<string, any> = {
        ...crPub,
        estado: completos ? 'pendiente_jefe' : 'pendiente_carga_solicitante',
        historial: hist,
        documentos_requeridos: [...ProyectosService.TIPOS_DOC_CARTA_REMISORIA_JEFE],
      };
      if (safeTipo === 'revision_doc_carta_remisoria') {
        nextCr.carta_cargada_at = nowCarta;
      } else if (safeTipo === 'revision_doc_comprobante_pago_diseno') {
        nextCr.comprobante_pago_cargado_at = nowCarta;
      }
      if (completos) {
        nextCr.documento_cargado_at = nowCarta;
      }
      const nextCk = { ...revCkPub, carta_remisoria_jefe: nextCr };
      await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
        checklist_json: JSON.stringify(nextCk),
        updated_by: 'solicitante',
      });
      this.notificaciones.procesarCambioRevisionChecklist(proyectoId, revCkPub, nextCk);
    }

    if (retiePuedeSubir) {
      const docRows = await this.dataSource.query(
        `SELECT id FROM proyectos_creg075_documentos
         WHERE proyecto_id = ? AND tipo_documento = ?
         ORDER BY id DESC LIMIT 1`,
        [proyectoId, safeTipo],
      );
      const docId = Number(docRows?.[0]?.id || 0);
      const nowRetie = new Date().toISOString();
      let ckRetie = this.parseChecklistJson(revCkPub);
      const rwPrev = ckRetie.retie_workflow || {};
      const valPrev =
        rwPrev.validaciones && typeof rwPrev.validaciones === 'object' ? { ...rwPrev.validaciones } : {};
      valPrev[safeTipo] = {
        documento_id: docId,
        estado: 'Pendiente',
        observacion: '',
        fecha: nowRetie,
        tipo_documento: safeTipo,
      };
      const histRetie = Array.isArray(rwPrev.historial) ? [...rwPrev.historial] : [];
      histRetie.push({
        fecha: nowRetie,
        accion: 'retie_doc_cargado',
        tipo_documento: safeTipo,
      });
      ckRetie.retie_workflow = {
        ...rwPrev,
        validaciones: valPrev,
        historial: histRetie,
        estado: this.calcularEstadoRetieWorkflow({
          ...rwPrev,
          validaciones: valPrev,
        }),
        updated_at: nowRetie,
      };
      ckRetie[`doc_validation__${safeTipo}`] = valPrev[safeTipo];
      await this.updateSingleRow('proyectos_creg075_revision_aprobacion', 'proyecto_id = ?', [proyectoId], {
        checklist_json: JSON.stringify(ckRetie),
        updated_by: 'portal',
      });
      this.notificaciones.notificarCorreccionRecibida(proyectoId);
    }

    return out;
  }

  async actualizarCorreccionSolicitud(
    id: number,
    body: { codigo?: string; documento?: string; campos?: Record<string, any> },
  ) {
    const codigo = String(body?.codigo || '').trim();
    const documento = String(body?.documento || '').trim();
    const campos = body?.campos || {};
    if (!codigo || !documento) {
      throw new BadRequestException('Debe enviar codigo y documento.');
    }

    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo, solicitud_decision
       FROM proyectos_creg075
       WHERE id = ? AND BINARY codigo = BINARY ?
       LIMIT 1`,
      [id, codigo],
    );
    const proyecto = proyectoRows?.[0];
    if (!proyecto) {
      throw new BadRequestException('Solicitud no valida para correccion.');
    }
    if (proyecto.solicitud_decision !== 'Devuelto') {
      throw new BadRequestException('La solicitud no esta habilitada para correccion.');
    }

    const etapaRows = await this.dataSource.query(
      `SELECT observaciones
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio'
       LIMIT 1`,
      [id],
    );
    const { formulario, meta } = this.parseSolicitudPayload(etapaRows?.[0]?.observaciones || null);
    const docStored = String(formulario?.documento_solicitante || '').trim();
    if (!docStored || docStored !== documento) {
      throw new BadRequestException('El documento no coincide con la solicitud.');
    }

    const editableFields = Array.isArray(meta?.editable_fields)
      ? meta.editable_fields.filter((f: any) => typeof f === 'string')
      : [];
    if (!editableFields.length) {
      throw new BadRequestException('No hay campos habilitados para correccion.');
    }

    const invalidKeys = Object.keys(campos).filter((k) => !editableFields.includes(k));
    if (invalidKeys.length) {
      throw new BadRequestException(`Campos no permitidos para correccion: ${invalidKeys.join(', ')}`);
    }

    const formularioActualizado = { ...formulario, ...campos };
    const metaActualizada = {
      ...meta,
      formulario: formularioActualizado,
      correction_submitted_at: new Date().toISOString(),
      correction_status: 'Pendiente de validacion',
    };

    await this.dataSource.query(
      `UPDATE proyectos_creg075_etapas
       SET observaciones = ?, estado = 'En revision', porcentaje = 80, updated_by = ?
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio'`,
      [JSON.stringify(metaActualizada), 'solicitante', id],
    );

    await this.dataSource.query(
      `UPDATE proyectos_creg075
       SET solicitud_decision = 'En revision', estado_global = 'Solicitud del servicio'
       WHERE id = ?`,
      [id],
    );

    const mapToProyecto: Record<string, string> = {
      nombre: 'nombre',
      nombre_solicitante: 'solicitante',
      tipo_proyecto: 'tipo_proyecto',
      nivel_tension: 'nivel_tension',
      predio_municipio: 'municipio',
      responsable_emcali: 'responsable_emcali',
      correo_notificacion: 'correo_notificacion',
      fecha_radicado: 'fecha_radicado',
    };
    const directPayload: Record<string, any> = {};
    for (const [k, column] of Object.entries(mapToProyecto)) {
      if (Object.prototype.hasOwnProperty.call(campos, k)) {
        directPayload[column] = (campos as any)[k];
      }
    }
    if (Object.keys(directPayload).length) {
      await this.updateSingleRow('proyectos_creg075', 'id = ?', [id], directPayload);
    }

    this.notificaciones.notificarCorreccionRecibida(id);

    return { updated: true, message: 'Correcciones enviadas correctamente.' };
  }

  async estadoPublicoProyecto(codigo: string) {
    if (!codigo) {
      throw new BadRequestException('Debe enviar el codigo del proyecto.');
    }

    const proyectoRows = await this.dataSource.query(
      `SELECT id, codigo, nombre, estado_global, solicitud_decision, created_at, updated_at
       FROM proyectos_creg075
       WHERE BINARY codigo = BINARY ?
       LIMIT 1`,
      [codigo],
    );
    const proyecto = proyectoRows?.[0];
    if (!proyecto) {
      throw new BadRequestException('No existe un proyecto con ese codigo.');
    }

    const etapasRows = await this.dataSource.query(
      `SELECT etapa_key, etapa_nombre, estado, porcentaje, fecha_inicio, fecha_fin, updated_at
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ?
       ORDER BY FIELD(etapa_key, 'solicitud_servicio', 'factibilidad_servicio', 'revision_aprobacion', 'ejecucion_obras', 'puesta_servicio')`,
      [proyecto.id],
    );

    const etapas = (etapasRows || []).map((row: any, index: number) => ({
      orden: index + 1,
      etapa_key: String(row.etapa_key || ''),
      etapa_nombre: String(row.etapa_nombre || ''),
      estado: String(row.estado || 'Pendiente'),
      porcentaje: Number(row.porcentaje || 0),
      fecha_inicio: row.fecha_inicio || null,
      fecha_fin: row.fecha_fin || null,
      updated_at: row.updated_at || null,
    }));

    const solicitudAprobada =
      String(proyecto.solicitud_decision || '').trim().toLowerCase() === 'aprobado';
    const etapaActual =
      etapas.find(
        (e: any) =>
          e.etapa_key === 'solicitud_servicio' &&
          !solicitudAprobada &&
          (e.estado === 'En revision' || Number(e.porcentaje || 0) < 100),
      ) ||
      etapas.find((e: any) => e.estado === 'En revision' || e.estado === 'En ejecucion') ||
      etapas.find((e: any) => Number(e.porcentaje || 0) < 100) ||
      etapas[etapas.length - 1] ||
      null;

    const avanceGeneral = etapas.length
      ? Math.round(
          etapas.reduce((acc: number, etapa: any) => acc + Number(etapa.porcentaje || 0), 0) /
            etapas.length,
        )
      : 0;

    return {
      proyecto: {
        id: proyecto.id,
        codigo: proyecto.codigo,
        nombre: proyecto.nombre,
        estado_global: proyecto.estado_global,
        solicitud_decision: proyecto.solicitud_decision,
        created_at: proyecto.created_at,
        updated_at: proyecto.updated_at,
      },
      etapa_actual: etapaActual,
      avance_general: avanceGeneral,
      etapas,
    };
  }

  private parseAdjuntosCambioRep(raw: string | null): any[] {
    if (!raw || !String(raw).trim()) return [];
    try {
      const v = JSON.parse(String(raw));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  private parseHistorialCambioRep(raw: string | null): any[] {
    if (!raw || !String(raw).trim()) return [];
    try {
      const v = JSON.parse(String(raw));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  async crearCambioRepresentantePublico(body: {
    proyecto_codigo: string;
    nombre_solicitante: string;
    cargo_solicitante: string;
    cedula_solicitante: string;
    representante_anterior: string;
    nuevo_representante: string;
    cedula_nuevo_representante: string;
    observaciones?: string;
  }) {
    const proyecto_codigo = String(body?.proyecto_codigo || '').trim();
    if (!proyecto_codigo) throw new BadRequestException('Debe indicar el codigo del proyecto.');
    const dup = await this.dataSource.query(
      `SELECT id FROM proyectos_cambio_representante_solicitud
       WHERE BINARY proyecto_codigo = BINARY ? AND estado = 'pendiente_admin' LIMIT 1`,
      [proyecto_codigo],
    );
    if (dup?.length) {
      throw new BadRequestException(
        'Ya existe una solicitud de cambio de representante pendiente para ese codigo de proyecto.',
      );
    }
    const pr = await this.dataSource.query(
      `SELECT id, codigo, solicitante FROM proyectos_creg075 WHERE BINARY codigo = BINARY ? LIMIT 1`,
      [proyecto_codigo],
    );
    if (!pr?.length) {
      throw new BadRequestException('No existe un proyecto registrado con ese codigo.');
    }
    const proyecto_id = Number(pr[0].id);
    const now = new Date().toISOString();
    const historial = [
      {
        fecha: now,
        accion: 'solicitud_publica',
        detalle: 'Radicacion de solicitud de cambio de representante (portal publico).',
      },
    ];
    const res = await this.dataSource.query(
      `INSERT INTO proyectos_cambio_representante_solicitud (
        proyecto_codigo, proyecto_id, nombre_solicitante, cargo_solicitante, cedula_solicitante,
        representante_anterior, nuevo_representante, cedula_nuevo_representante, observaciones,
        adjuntos_json, estado, historial_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'pendiente_admin', ?)`,
      [
        proyecto_codigo,
        proyecto_id,
        String(body.nombre_solicitante || '').trim(),
        String(body.cargo_solicitante || '').trim(),
        String(body.cedula_solicitante || '').trim().replace(/\s/g, ''),
        String(body.representante_anterior || '').trim(),
        String(body.nuevo_representante || '').trim(),
        String(body.cedula_nuevo_representante || '').trim().replace(/\s/g, ''),
        String(body.observaciones || '').trim() || null,
        JSON.stringify(historial),
      ],
    );
    const solicitudId = Number(res.insertId);
    return {
      solicitud_id: solicitudId,
      proyecto_codigo,
      proyecto_id,
      solicitante_actual: pr[0].solicitante != null ? String(pr[0].solicitante) : null,
      message:
        'Solicitud registrada. Puede adjuntar hasta 5 documentos (PDF o imagen). Conserve el codigo del proyecto y su cedula para cargar archivos.',
    };
  }

  async subirAdjuntoCambioRepresentantePublico(
    solicitudId: number,
    archivo: any,
    body: { proyecto_codigo?: string; cedula_solicitante?: string; etiqueta?: string },
  ) {
    if (!archivo?.buffer) throw new BadRequestException('Debe adjuntar un archivo.');
    const proyecto_codigo = String(body?.proyecto_codigo || '').trim();
    const cedula_solicitante = String(body?.cedula_solicitante || '')
      .trim()
      .replace(/\s/g, '');
    if (!proyecto_codigo || !cedula_solicitante) {
      throw new BadRequestException('Debe enviar proyecto_codigo y cedula_solicitante para validar la solicitud.');
    }
    const rows = await this.dataSource.query(
      `SELECT id, proyecto_codigo, cedula_solicitante, estado, adjuntos_json
       FROM proyectos_cambio_representante_solicitud WHERE id = ? LIMIT 1`,
      [solicitudId],
    );
    const row = rows?.[0];
    if (!row) throw new BadRequestException('Solicitud no encontrada.');
    if (String(row.estado || '').trim() !== 'pendiente_admin') {
      throw new BadRequestException('Esta solicitud ya no admite adjuntos.');
    }
    if (String(row.proyecto_codigo || '').trim() !== proyecto_codigo) {
      throw new ForbiddenException('Los datos no coinciden con la solicitud.');
    }
    if (String(row.cedula_solicitante || '').replace(/\s/g, '') !== cedula_solicitante) {
      throw new ForbiddenException('La cedula del solicitante no coincide con la solicitud.');
    }
    const adjuntos = this.parseAdjuntosCambioRep(row.adjuntos_json);
    if (adjuntos.length >= 5) throw new BadRequestException('Ya cargo el maximo de 5 documentos adjuntos.');
    const ext = path.extname(archivo.originalname || '').toLowerCase() || '.bin';
    const allowed = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp']);
    if (!allowed.has(ext)) {
      throw new BadRequestException('Formato no permitido. Use PDF, PNG, JPG, JPEG o WEBP.');
    }
    const maxBytes = 15 * 1024 * 1024;
    if (archivo.size && Number(archivo.size) > maxBytes) {
      throw new BadRequestException('El archivo supera el tamano maximo permitido (15 MB).');
    }
    const uploadsDir = path.join(process.cwd(), 'uploads', 'cambio-representante', String(solicitudId));
    await fs.mkdir(uploadsDir, { recursive: true });
    const safeName = `adj_${Date.now()}${ext}`;
    const fullPath = path.join(uploadsDir, safeName);
    await fs.writeFile(fullPath, archivo.buffer);
    const rutaRelativa = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
    adjuntos.push({
      etiqueta: String(body?.etiqueta || 'otro').trim().slice(0, 120) || 'otro',
      nombre_original: String(archivo.originalname || safeName).slice(0, 255),
      ruta_relativa: rutaRelativa,
      mime_type: String(archivo.mimetype || 'application/octet-stream').slice(0, 120),
      tamano_bytes: Number(archivo.size || archivo.buffer?.length || 0),
      uploaded_at: new Date().toISOString(),
    });
    await this.dataSource.query(
      `UPDATE proyectos_cambio_representante_solicitud SET adjuntos_json = ? WHERE id = ?`,
      [JSON.stringify(adjuntos), solicitudId],
    );
    return { ok: true, adjuntos_count: adjuntos.length };
  }

  async listarCambioRepresentantePendientes() {
    const rows = await this.dataSource.query(
      `SELECT s.id AS solicitud_id, s.proyecto_codigo, s.proyecto_id, s.nombre_solicitante, s.cargo_solicitante,
              s.cedula_solicitante, s.representante_anterior, s.nuevo_representante, s.cedula_nuevo_representante,
              s.observaciones, s.adjuntos_json, s.created_at, p.nombre AS proyecto_nombre, p.solicitante AS solicitante_actual
       FROM proyectos_cambio_representante_solicitud s
       LEFT JOIN proyectos_creg075 p ON p.id = s.proyecto_id
       WHERE s.estado = 'pendiente_admin'
       ORDER BY s.created_at DESC`,
    );
    return (rows || []).map((r: any) => ({
      solicitud_id: Number(r.solicitud_id),
      proyecto_codigo: String(r.proyecto_codigo || ''),
      proyecto_id: r.proyecto_id != null ? Number(r.proyecto_id) : null,
      proyecto_nombre: r.proyecto_nombre != null ? String(r.proyecto_nombre) : null,
      solicitante_actual: r.solicitante_actual != null ? String(r.solicitante_actual) : null,
      nombre_solicitante: String(r.nombre_solicitante || ''),
      cargo_solicitante: String(r.cargo_solicitante || ''),
      cedula_solicitante: String(r.cedula_solicitante || ''),
      representante_anterior: String(r.representante_anterior || ''),
      nuevo_representante: String(r.nuevo_representante || ''),
      cedula_nuevo_representante: String(r.cedula_nuevo_representante || ''),
      observaciones: r.observaciones != null ? String(r.observaciones) : null,
      adjuntos_count: this.parseAdjuntosCambioRep(r.adjuntos_json).length,
      created_at: r.created_at != null ? String(r.created_at) : null,
    }));
  }

  async listarCambioRepresentanteTrazabilidad() {
    const rows = await this.dataSource.query(
      `SELECT s.*, p.nombre AS proyecto_nombre
       FROM proyectos_cambio_representante_solicitud s
       LEFT JOIN proyectos_creg075 p ON p.id = s.proyecto_id
       ORDER BY s.updated_at DESC, s.id DESC`,
    );
    return (rows || []).map((r: any) => ({
      solicitud_id: Number(r.id),
      proyecto_codigo: String(r.proyecto_codigo || ''),
      proyecto_id: r.proyecto_id != null ? Number(r.proyecto_id) : null,
      proyecto_nombre: r.proyecto_nombre != null ? String(r.proyecto_nombre) : null,
      estado: String(r.estado || ''),
      nombre_solicitante: String(r.nombre_solicitante || ''),
      cargo_solicitante: String(r.cargo_solicitante || ''),
      cedula_solicitante: String(r.cedula_solicitante || ''),
      representante_anterior: String(r.representante_anterior || ''),
      nuevo_representante: String(r.nuevo_representante || ''),
      cedula_nuevo_representante: String(r.cedula_nuevo_representante || ''),
      observaciones: r.observaciones != null ? String(r.observaciones) : null,
      adjuntos: this.parseAdjuntosCambioRep(r.adjuntos_json),
      historial: this.parseHistorialCambioRep(r.historial_json),
      resuelto_at: r.resuelto_at != null ? String(r.resuelto_at) : null,
      resuelto_por: r.resuelto_por != null ? String(r.resuelto_por) : null,
      comentario_admin: r.comentario_admin != null ? String(r.comentario_admin) : null,
      created_at: r.created_at != null ? String(r.created_at) : null,
      updated_at: r.updated_at != null ? String(r.updated_at) : null,
    }));
  }

  async resolverCambioRepresentante(
    solicitudId: number,
    body: { decision?: string; comentario_admin?: string; updated_by?: string },
  ) {
    const decision = String(body?.decision || '')
      .toLowerCase()
      .trim();
    if (decision !== 'aprobado' && decision !== 'rechazado') {
      throw new BadRequestException('Decision invalida: use aprobado o rechazado.');
    }
    const rows = await this.dataSource.query(
      `SELECT * FROM proyectos_cambio_representante_solicitud WHERE id = ? LIMIT 1`,
      [solicitudId],
    );
    const row = rows?.[0];
    if (!row) throw new BadRequestException('Solicitud no encontrada.');
    if (String(row.estado || '').trim() !== 'pendiente_admin') {
      throw new BadRequestException('La solicitud no esta pendiente de administrador.');
    }
    const now = new Date().toISOString();
    const hist = this.parseHistorialCambioRep(row.historial_json);
    hist.push({
      fecha: now,
      accion: 'resolucion_admin',
      decision,
      usuario: String(body?.updated_by || 'admin').trim() || 'admin',
      comentario: String(body?.comentario_admin || '').trim() || null,
    });
    const comentario_admin = String(body?.comentario_admin || '').trim() || null;
    const resuelto_por = String(body?.updated_by || 'admin').trim() || 'admin';
    if (decision === 'aprobado') {
      const nuevo = String(row.nuevo_representante || '').trim();
      if (!nuevo) throw new BadRequestException('No hay nombre de nuevo representante en la solicitud.');
      await this.dataSource.query(
        `UPDATE proyectos_creg075 SET solicitante = ?, updated_at = NOW() WHERE id = ? LIMIT 1`,
        [nuevo, Number(row.proyecto_id)],
      );
    }
    await this.dataSource.query(
      `UPDATE proyectos_cambio_representante_solicitud SET
        estado = ?, resuelto_at = ?, resuelto_por = ?, comentario_admin = ?, historial_json = ?, updated_at = NOW()
       WHERE id = ?`,
      [decision === 'aprobado' ? 'aprobado' : 'rechazado', now, resuelto_por, comentario_admin, JSON.stringify(hist), solicitudId],
    );
    return { ok: true, estado: decision === 'aprobado' ? 'aprobado' : 'rechazado' };
  }

  async verAdjuntoCambioRepresentante(solicitudId: number, index: number) {
    const rows = await this.dataSource.query(
      `SELECT adjuntos_json FROM proyectos_cambio_representante_solicitud WHERE id = ? LIMIT 1`,
      [solicitudId],
    );
    const adj = this.parseAdjuntosCambioRep(rows?.[0]?.adjuntos_json);
    if (index < 0 || index >= adj.length) throw new BadRequestException('Adjunto no encontrado.');
    const item = adj[index];
    const rel = String(item?.ruta_relativa || '');
    if (!rel) throw new BadRequestException('Ruta de adjunto invalida.');
    const fullPath = path.join(process.cwd(), rel);
    const content = await fs.readFile(fullPath);
    return {
      fileName: String(item.nombre_original || 'adjunto'),
      mimeType: String(item.mime_type || 'application/octet-stream'),
      contentBase64: content.toString('base64'),
    };
  }
}
