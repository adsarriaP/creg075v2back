/**
 * Migración piloto CREG075 (plataforma vieja) → proyectos_creg075 (plataforma nueva).
 *
 * PREREQUISITOS
 * Opción A — desde el archivo SQL (recomendado, sin restaurar MySQL):
 *   Tener creg075_backup.sql en el repo o indicar LEGACY_SQL_PATH / --sql=ruta
 * Opción B — desde BD legacy restaurada:
 *   mysql -u root -p creg075_legacy < ruta/creg075_backup.sql
 * La BD destino (DB_*) debe tener el esquema de proyectos (arrancar el back una vez).
 *
 * USO
 *   node scripts/migrate-creg075-pilot.js --from-sql       # lee el .sql directamente (default si existe el archivo)
 *   node scripts/migrate-creg075-pilot.js --from-database  # usa MySQL creg075_legacy
 *   node scripts/migrate-creg075-pilot.js --dry-run
 *   node scripts/migrate-creg075-pilot.js --limit=10
 *   node scripts/migrate-creg075-pilot.js --verify
 *   node scripts/migrate-creg075-pilot.js --sql=ruta/al/backup.sql
 *
 * VARIABLES (.env)
 *   DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME  → BD destino (nueva)
 *   LEGACY_DB_HOST, LEGACY_DB_PORT, LEGACY_DB_USERNAME, LEGACY_DB_PASSWORD, LEGACY_DB_NAME
 *     (por defecto reutiliza host/user/pass de DB_* y nombre creg075_legacy)
 */

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { loadActiveRequestsFromSqlDump } = require('./parse-creg075-sql-dump');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const VERIFY_ONLY = args.includes('--verify');
const FROM_DATABASE = args.includes('--from-database');
const FROM_SQL = args.includes('--from-sql') || !FROM_DATABASE;
const limitArg = args.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Math.max(1, Number(limitArg.split('=')[1]) || 50) : 50;
const sqlArg = args.find((a) => a.startsWith('--sql='));
const DEFAULT_SQL_PATH = path.join(
  __dirname,
  '..',
  '..',
  'creg075_backup.sql',
  'creg075_backup.sql',
);
const SQL_PATH = sqlArg
  ? sqlArg.slice('--sql='.length)
  : env('LEGACY_SQL_PATH', DEFAULT_SQL_PATH);

const ETAPAS_NUEVAS = [
  { key: 'solicitud_servicio', nombre: 'Solicitud del servicio' },
  { key: 'factibilidad_servicio', nombre: 'Diseno y factibilidad del servicio' },
  { key: 'revision_aprobacion', nombre: 'Revision y aprobacion' },
  { key: 'ejecucion_obras', nombre: 'Ejecucion de obras' },
  { key: 'puesta_servicio', nombre: 'Puesta en servicio' },
];

/** Índice de avance según etapa vieja (stage). */
const LEGACY_STAGE_INDEX = {
  'solicitud-servicio': 0,
  'factibilidad-servicio': 1,
  'pendiente-disenos': 1,
  'aprobacion-disenos': 2,
  'ejecucion-obras': 3,
  'puesta-en-servicio': 4,
  'pendiente-solicitud-supervision': 4,
  'pendiente-asignacion-supervision': 4,
  finalizado: 5,
  anulado: -1,
};

const LEGACY_STAGE_ESTADO_GLOBAL = {
  'solicitud-servicio': 'Solicitud del servicio',
  'factibilidad-servicio': 'Diseno y factibilidad del servicio',
  'pendiente-disenos': 'Diseno y factibilidad del servicio',
  'aprobacion-disenos': 'Revision y aprobacion',
  'ejecucion-obras': 'Ejecucion de obras',
  'puesta-en-servicio': 'Puesta en servicio',
  'pendiente-solicitud-supervision': 'Puesta en servicio',
  'pendiente-asignacion-supervision': 'Puesta en servicio',
  finalizado: 'Finalizado',
};

function env(name, fallback = '') {
  const v = process.env[name];
  return v != null && String(v).trim() !== '' ? String(v).trim() : fallback;
}

function targetDbConfig() {
  return {
    host: env('DB_HOST', '127.0.0.1'),
    port: Number(env('DB_PORT', '3306')),
    user: env('DB_USERNAME'),
    password: env('DB_PASSWORD'),
    database: env('DB_NAME'),
    multipleStatements: false,
  };
}

function legacyDbConfig() {
  return {
    host: env('LEGACY_DB_HOST', env('DB_HOST', '127.0.0.1')),
    port: Number(env('LEGACY_DB_PORT', env('DB_PORT', '3306'))),
    user: env('LEGACY_DB_USERNAME', env('DB_USERNAME')),
    password: env('LEGACY_DB_PASSWORD', env('DB_PASSWORD')),
    database: env('LEGACY_DB_NAME', 'creg075_legacy'),
    multipleStatements: false,
  };
}

function mapDocumentType(cc) {
  const t = String(cc || '').toUpperCase();
  if (t === 'CC') return 'Cedula de ciudadania';
  if (t === 'CE') return 'Cedula de extranjeria';
  if (t === 'NIT') return 'NIT';
  return 'Cedula de ciudadania';
}

function mapJuridicType(j) {
  const m = {
    Estatal: 'Estatal',
    Privada: 'Privada',
    SinAnimoDeLucro: 'Sin animo de lucro',
    Mixta: 'Mixta',
    Ninguno: 'Privada',
  };
  return m[j] || 'Privada';
}

function mapNivelTension(sd) {
  const raw = String(sd.tension_requested || sd.tension_requiere || '').toLowerCase();
  if (raw.includes('115') || raw.includes('57')) return 'Nivel 3';
  if (raw.includes('34.5') || raw.includes('30')) return 'Nivel 3';
  if (raw.includes('13.2') || raw.includes('1kv')) return 'Nivel 2';
  return raw.includes('34') ? 'Nivel 3' : 'Nivel 2';
}

function comunaLabel(n) {
  const num = Number(n);
  return Number.isFinite(num) && num > 0 ? `Comuna ${num}` : '';
}

function formatAddress(addr) {
  if (!addr || !addr.id) return { texto: '', parts: {} };
  const parts = {
    tipo_via: addr.street_type || 'Avenida',
    via_principal: addr.road_1 || '',
    bis: addr.road_1_direction === 'Bis' ? 'Bis' : 'Ninguna',
    numero_via_secundaria: addr.road_2 || '',
    orientacion: ['Norte', 'Oeste', 'Sur', 'Este'].includes(addr.road_2_direction)
      ? addr.road_2_direction
      : 'Oeste',
    numero_predio: addr.street_number || '',
    numero_interior: '',
    direccion_predio: addr.description || '',
  };
  const texto = [
    parts.tipo_via,
    parts.via_principal,
    parts.bis !== 'Ninguna' ? parts.bis : '',
    parts.numero_via_secundaria,
    parts.orientacion,
    parts.numero_predio,
    parts.direccion_predio,
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { texto, parts };
}

function toDateOnly(d) {
  if (!d) return null;
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10);
}

function parseNum(value) {
  const n = Number(String(value || '').replace(/[^\d.,-]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function mapSolicitudDecision(row) {
  const status = String(row.status || '');
  const stageIdx = LEGACY_STAGE_INDEX[row.stage] ?? 0;
  if (status === 'rechazado') return 'Rechazada';
  if (status === 'anulado') return 'Rechazada';
  if (stageIdx > 0 && (status === 'aprobado' || status === 'en proceso')) return 'Aprobado';
  if (status === 'aprobado') return 'Aprobado';
  return 'En revision';
}

function buildFormulario(row, codigo) {
  const ai = row;
  const sub = {
    name: row.sub_name,
    email: row.sub_email,
    celphone_number: row.sub_cel,
    phone: row.sub_phone,
    municipality: row.sub_municipality,
    department: row.sub_department,
    commune: row.sub_commune,
    person_type: row.sub_person_type,
    juridic_type: row.sub_juridic_type,
    document_type: row.sub_document_type,
    document_number: row.sub_document_number,
  };
  const predAddr = formatAddress({
    id: row.pred_addr_id,
    street_type: row.pred_street_type,
    road_1: row.pred_road_1,
    road_1_direction: row.pred_road_1_direction,
    road_2: row.pred_road_2,
    road_2_direction: row.pred_road_2_direction,
    street_number: row.pred_street_number,
    description: row.pred_description,
  });
  const solAddr = formatAddress({
    id: row.sol_addr_id,
    street_type: row.sol_street_type,
    road_1: row.sol_road_1,
    road_1_direction: row.sol_road_1_direction,
    road_2: row.sol_road_2,
    road_2_direction: row.sol_road_2_direction,
    street_number: row.sol_street_number,
    description: row.sol_description,
  });

  const solicitanteNombre = row.ai_name || sub.name || row.proyect_name;
  const correo = row.ai_email || sub.email || 'sin-correo@migracion.local';
  const cel = row.ai_celphone_number || sub.celphone_number || '';
  const fijo = row.ai_phone || sub.phone || '';

  return {
    codigo,
    nombre: row.proyect_name,
    tipo_proyecto: row.requested_service_desc || row.conection_type || 'Proyecto Nuevo',
    nivel_tension: mapNivelTension(row),
    fecha_estimada_operacion: row.fecha_operacion ? String(row.fecha_operacion).slice(0, 10) : '',
    numero_usuarios: String(row.numbe_users ?? '0'),
    carga_total_solicitada_kva: String(row.capacity_kva_solicited || '').replace(/[^\d.,]/g, '') || '',
    tipo_subestacion: row.substation_type || 'Exterior',
    nodo_referencia: row.nodo_reference || row.nodo || '',
    nombre_solicitante: solicitanteNombre,
    tipo_documento: mapDocumentType(row.ai_document_type || sub.document_type),
    documento_solicitante: row.ai_document_number || sub.document_number || '',
    tipo_persona: row.ai_person_type || sub.person_type || 'Natural',
    tipo_persona_juridica: mapJuridicType(row.ai_juridic_type || sub.juridic_type),
    tipo_via: predAddr.parts.tipo_via || solAddr.parts.tipo_via,
    via_principal: predAddr.parts.via_principal || solAddr.parts.via_principal,
    bis: predAddr.parts.bis || 'Ninguna',
    numero_via_secundaria: predAddr.parts.numero_via_secundaria,
    orientacion: predAddr.parts.orientacion,
    numero_predio: row.predio_number || predAddr.parts.numero_predio,
    numero_interior: predAddr.parts.numero_interior,
    correo_notificacion: correo,
    confirmar_email: correo,
    telefono_solicitante: cel,
    confirmar_celular: cel,
    telefono_fijo: fijo,
    autoriza_notificacion: row.ai_mail_notifications_auth ? 'Si' : 'No',
    es_propietario: row.solicitant_same_subscriptor ? 'Si' : 'No',
    zona: row.zone_type || 'Urbana',
    solicitante_municipio: row.ai_municipality || sub.municipality || '',
    solicitante_departamento: row.ai_department || sub.department || 'Valle Del Cauca',
    solicitante_comuna: comunaLabel(row.ai_commune || sub.commune),
    predio_municipio: row.ei_municipality || '',
    predio_departamento: row.ei_department || 'Valle Del Cauca',
    predio_comuna: comunaLabel(row.ei_commune),
    direccion_predio: predAddr.texto || row.ei_indications || '',
    latitud: String(row.latitud || ''),
    longitud: String(row.longitud || ''),
    altura: String(row.height || ''),
    magna_este: '',
    magna_norte: '',
    tipo_uso: row.type_use || 'Comercial',
    estrato: row.socio_economic ? String(row.socio_economic) : '',
    red_cercana: row.close_electric_red ? 'Si' : 'No',
    distancia_red: String(row.red_distance || ''),
    nodo_mas_cercano: row.nodo || '',
    nodo_adicional: row.nodo_reference_1 || '',
    observaciones: row.observactions || '',
    responsable_emcali: row.oficina_radicacion || '',
    fecha_radicado: toDateOnly(row.created_date) || '',
  };
}

function buildSolicitudObservaciones(row, codigo, solicitudDecision) {
  const formulario = buildFormulario(row, codigo);
  const stageIdx = LEGACY_STAGE_INDEX[row.stage] ?? 0;
  const decision =
    solicitudDecision === 'Aprobado'
      ? 'Aprobado'
      : solicitudDecision === 'Rechazada'
        ? 'Rechazada'
        : 'En revision';
  return JSON.stringify({
    formulario,
    revision_observaciones: row.observactions || '',
    editable_fields: [],
    decision: stageIdx > 0 && decision === 'En revision' ? 'Aprobado' : decision,
    fecha_revision: row.edited_date ? new Date(row.edited_date).toISOString() : null,
    legacy_migration: true,
    legacy_request_id: row.id,
    legacy_stage: row.stage,
    legacy_status: row.status,
  });
}

function buildFactibilidadObservaciones(row) {
  const stageIdx = LEGACY_STAGE_INDEX[row.stage] ?? 0;
  const enFactibilidad = stageIdx === 1;
  return JSON.stringify({
    legacy_migration: true,
    legacy_stage: row.stage,
    public_upload_enabled: enFactibilidad && row.status === 'en proceso',
    required_doc_types: enFactibilidad ? ['factibilidad_plano_diseno', 'factibilidad_presupuesto_diseno'] : [],
    allowed_extensions: ['pdf', 'awd', 'png', 'jpg', 'jpeg', 'xls', 'xlsx'],
    doc_validations: {},
    resena: '',
    decision: stageIdx > 1 ? 'Aprobado' : '',
  });
}

function etapaEstado(etapaIndex, currentIndex, row) {
  if (etapaIndex < currentIndex) return { estado: 'Completada', porcentaje: 100 };
  if (etapaIndex > currentIndex) return { estado: 'Pendiente', porcentaje: 0 };
  if (String(row.status) === 'rechazado') return { estado: 'Rechazada', porcentaje: 0 };
  if (etapaIndex === 0 && mapSolicitudDecision(row) === 'Aprobado') {
    return { estado: 'Completada', porcentaje: 100 };
  }
  if (etapaIndex === 1 && currentIndex >= 1) {
    return { estado: row.stage === 'pendiente-disenos' ? 'Pendiente' : 'En revision', porcentaje: 40 };
  }
  return { estado: 'En revision', porcentaje: Math.min(90, 20 + etapaIndex * 15) };
}

const SELECT_ACTIVE_REQUESTS = `
  SELECT
    r.id, r.proyect_name, r.conection_type, r.observactions, r.stage, r.status,
    r.created_date, r.edited_date, r.medio_solicitud, r.oficina_radicacion,
    r.fecha_operacion, r.vigencia,
    rs.description AS requested_service_desc,
    sd.nodo, sd.numbe_users, sd.nodo_reference, sd.nodo_reference_1, sd.nodo_reference_2,
    sd.capacity_kva_solicited, sd.substation_type, sd.tension_requiere, sd.tension_requested,
    ai.name AS ai_name, ai.person_type AS ai_person_type, ai.juridic_type AS ai_juridic_type,
    ai.document_type AS ai_document_type, ai.document_number AS ai_document_number,
    ai.municipality AS ai_municipality, ai.department AS ai_department, ai.commune AS ai_commune,
    ai.celphone_number AS ai_celphone_number, ai.phone AS ai_phone, ai.email AS ai_email,
    ai.mail_notifications_auth AS ai_mail_notifications_auth,
    ai.solicitant_same_subscriptor,
    sub.name AS sub_name, sub.person_type AS sub_person_type, sub.juridic_type AS sub_juridic_type,
    sub.document_type AS sub_document_type, sub.document_number AS sub_document_number,
    sub.municipality AS sub_municipality, sub.department AS sub_department, sub.commune AS sub_commune,
    sub.celphone_number AS sub_cel, sub.phone AS sub_phone, sub.email AS sub_email,
    ei.zone_type, ei.predio_number, ei.latitud, ei.longitud, ei.height, ei.indications AS ei_indications,
    ei.municipality AS ei_municipality, ei.department AS ei_department, ei.commune AS ei_commune,
    tuea.type_use, tuea.socio_economic,
    elec.close_electric_red, elec.red_distance,
    pred.id AS pred_addr_id, pred.street_type AS pred_street_type, pred.road_1 AS pred_road_1,
    pred.road_1_direction AS pred_road_1_direction, pred.road_2 AS pred_road_2,
    pred.road_2_direction AS pred_road_2_direction, pred.street_number AS pred_street_number,
    pred.description AS pred_description,
    sol.id AS sol_addr_id, sol.street_type AS sol_street_type, sol.road_1 AS sol_road_1,
    sol.road_1_direction AS sol_road_1_direction, sol.road_2 AS sol_road_2,
    sol.road_2_direction AS sol_road_2_direction, sol.street_number AS sol_street_number,
    sol.description AS sol_description
  FROM request r
  INNER JOIN service_detail sd ON sd.id = r.id_service_detail
  INNER JOIN requested_service rs ON rs.id = sd.id_requested_service
  INNER JOIN applicant_info ai ON ai.id = r.id_applicant_info
  INNER JOIN subscriptor_info sub ON sub.id = r.id_subscriptor_info
  INNER JOIN estate_info ei ON ei.id = r.id_estate_info
  INNER JOIN types_use_economic_activity tuea ON tuea.id = r.id_types_use_economic_activity
  INNER JOIN electric_infrastructure elec ON elec.id = r.id_electric_infrastructure
  LEFT JOIN address pred ON pred.id = ei.id_address
  LEFT JOIN address sol ON sol.id = ai.id_address
  WHERE r.status NOT IN ('anulado', 'finalizado')
    AND r.stage NOT IN ('finalizado', 'anulado')
  ORDER BY r.edited_date DESC
  LIMIT ?
`;

async function ensureLegacyMapTable(conn) {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS proyectos_legacy_map (
      legacy_request_id INT UNSIGNED NOT NULL,
      proyecto_id INT UNSIGNED NOT NULL,
      codigo VARCHAR(40) NOT NULL,
      legacy_stage VARCHAR(80) NULL,
      legacy_status VARCHAR(40) NULL,
      migrated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (legacy_request_id),
      UNIQUE KEY ux_proyecto (proyecto_id),
      UNIQUE KEY ux_codigo (codigo)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

async function alreadyMigrated(conn, legacyId) {
  const [rows] = await conn.query(
    `SELECT proyecto_id, codigo FROM proyectos_legacy_map WHERE legacy_request_id = ? LIMIT 1`,
    [legacyId],
  );
  return rows[0] || null;
}

async function migrateOne(targetConn, row, log) {
  const existing = await alreadyMigrated(targetConn, row.id);
  if (existing) {
    log.push({ legacy_id: row.id, status: 'skip', codigo: existing.codigo, reason: 'ya migrado' });
    return existing;
  }

  const codigo = `UPM-MIG-${row.id}`;
  const solicitudDecision = mapSolicitudDecision(row);
  const estadoGlobal = LEGACY_STAGE_ESTADO_GLOBAL[row.stage] || 'Solicitud del servicio';
  const currentIdx = Math.max(0, LEGACY_STAGE_INDEX[row.stage] ?? 0);
  const formulario = buildFormulario(row, codigo);
  const kva = parseNum(row.capacity_kva_solicited);
  const capacidadMva = kva != null ? Number((kva / 1000).toFixed(4)) : null;
  const solicitante = formulario.nombre_solicitante;
  const correo = formulario.correo_notificacion;
  const municipio = formulario.predio_municipio || formulario.solicitante_municipio || null;
  const fechaRadicado = formulario.fecha_radicado || toDateOnly(row.created_date);

  if (DRY_RUN) {
    log.push({
      legacy_id: row.id,
      status: 'dry-run',
      codigo,
      stage: row.stage,
      estado_global: estadoGlobal,
      solicitud_decision: solicitudDecision,
      municipio,
      correo,
    });
    return { codigo, dryRun: true };
  }

  const runner = targetConn;
  await runner.beginTransaction();
  try {
    const [ins] = await runner.query(
      `INSERT INTO proyectos_creg075 (
        codigo, nombre, solicitante, tipo_proyecto, nivel_tension, capacidad_mva,
        municipio, responsable_emcali, correo_notificacion, fecha_radicado,
        estado_global, solicitud_decision, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'migracion-creg075', ?, ?)`,
      [
        codigo,
        row.proyect_name,
        solicitante,
        formulario.tipo_proyecto,
        formulario.nivel_tension,
        capacidadMva,
        municipio,
        formulario.responsable_emcali || null,
        correo,
        fechaRadicado,
        estadoGlobal,
        solicitudDecision,
        row.created_date,
        row.edited_date,
      ],
    );
    const proyectoId = ins.insertId;
    const solicitudObs = buildSolicitudObservaciones(row, codigo, solicitudDecision);

    for (let i = 0; i < ETAPAS_NUEVAS.length; i++) {
      const etapa = ETAPAS_NUEVAS[i];
      const { estado, porcentaje } = etapaEstado(i, currentIdx, row);
      let observaciones = null;
      if (etapa.key === 'solicitud_servicio') observaciones = solicitudObs;
      if (etapa.key === 'factibilidad_servicio' && currentIdx >= 1) {
        observaciones = buildFactibilidadObservaciones(row);
      }
      await runner.query(
        `INSERT INTO proyectos_creg075_etapas (
          proyecto_id, etapa_key, etapa_nombre, estado, porcentaje, observaciones, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, 'migracion-creg075')`,
        [proyectoId, etapa.key, etapa.nombre, estado, porcentaje, observaciones],
      );
    }

    if (currentIdx >= 1) {
      await runner.query(
        `INSERT INTO proyectos_creg075_factibilidad (
          proyecto_id, flujo_estado, tipo_tramite, numero_upm, nodo_referencia, nodo_conexion,
          capacidad_kva, proceso_estado, decision, observaciones, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'migracion-creg075')`,
        [
          proyectoId,
          currentIdx >= 2 ? 'Aprobado documental' : 'En analisis tecnico',
          'conexion',
          codigo,
          formulario.nodo_referencia || null,
          row.nodo || null,
          kva,
          currentIdx >= 2 ? 'Aprobado' : 'En revision',
          currentIdx >= 2 ? 'Aprobado' : null,
          JSON.stringify({
            legacy_migration: true,
            legacy_stage: row.stage,
            medio_solicitud: row.medio_solicitud,
            oficina_radicacion: row.oficina_radicacion,
          }),
        ],
      );
    }

    if (currentIdx >= 2) {
      await runner.query(
        `INSERT INTO proyectos_creg075_revision_aprobacion (
          proyecto_id, proceso_estado, observaciones, checklist_json, updated_by
        ) VALUES (?, ?, ?, ?, 'migracion-creg075')`,
        [
          proyectoId,
          currentIdx >= 3 ? 'Aprobado' : 'En revision',
          JSON.stringify({ legacy_migration: true, legacy_stage: row.stage }),
          JSON.stringify({
            legacy_migration: true,
            disenador_asignacion: null,
            nota: 'Migrado desde CREG075; revisar asignación de diseñador manualmente si aplica.',
          }),
        ],
      );
    }

    await runner.query(
      `INSERT INTO proyectos_legacy_map (legacy_request_id, proyecto_id, codigo, legacy_stage, legacy_status)
       VALUES (?, ?, ?, ?, ?)`,
      [row.id, proyectoId, codigo, row.stage, row.status],
    );

    await runner.commit();
    log.push({
      legacy_id: row.id,
      status: 'ok',
      proyecto_id: proyectoId,
      codigo,
      stage: row.stage,
      estado_global: estadoGlobal,
    });
    return { proyecto_id: proyectoId, codigo };
  } catch (err) {
    await runner.rollback();
    log.push({ legacy_id: row.id, status: 'error', codigo, error: err.message });
    return null;
  }
}

async function verifyStructure(targetConn) {
  const [mapped] = await targetConn.query(
    `SELECT m.legacy_request_id, m.codigo, m.legacy_stage, m.legacy_status,
            p.id, p.nombre, p.estado_global, p.solicitud_decision, p.municipio
     FROM proyectos_legacy_map m
     INNER JOIN proyectos_creg075 p ON p.id = m.proyecto_id
     ORDER BY m.migrated_at DESC
     LIMIT ?`,
    [LIMIT],
  );

  if (!mapped.length) {
    console.log('No hay proyectos migrados en proyectos_legacy_map.');
    return;
  }

  console.log(`\n=== Verificación estructura (${mapped.length} proyectos) ===\n`);

  for (const p of mapped) {
    const [etapas] = await targetConn.query(
      `SELECT etapa_key, estado, porcentaje,
              CASE WHEN observaciones IS NULL THEN 0
                   WHEN JSON_VALID(observaciones) THEN 1 ELSE 0 END AS json_ok,
              CHAR_LENGTH(observaciones) AS obs_len
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ?
       ORDER BY FIELD(etapa_key, 'solicitud_servicio', 'factibilidad_servicio', 'revision_aprobacion', 'ejecucion_obras', 'puesta_servicio')`,
      [p.id],
    );
    const [fact] = await targetConn.query(
      `SELECT COUNT(*) AS n FROM proyectos_creg075_factibilidad WHERE proyecto_id = ?`,
      [p.id],
    );
    const [rev] = await targetConn.query(
      `SELECT COUNT(*) AS n FROM proyectos_creg075_revision_aprobacion WHERE proyecto_id = ?`,
      [p.id],
    );
    const [solJson] = await targetConn.query(
      `SELECT JSON_EXTRACT(observaciones, '$.formulario.nombre') AS nombre_form,
              JSON_EXTRACT(observaciones, '$.formulario.correo_notificacion') AS correo_form,
              JSON_EXTRACT(observaciones, '$.legacy_request_id') AS legacy_ref
       FROM proyectos_creg075_etapas
       WHERE proyecto_id = ? AND etapa_key = 'solicitud_servicio' LIMIT 1`,
      [p.id],
    );

    const etapasResumen = etapas
      .map((e) => `${e.etapa_key}:${e.estado}(${e.porcentaje}%) json=${e.json_ok}`)
      .join(' | ');

    console.log(`${p.codigo} [legacy #${p.legacy_request_id} stage=${p.legacy_stage}]`);
    console.log(`  proyecto: ${p.nombre} | ${p.estado_global} | decision=${p.solicitud_decision}`);
    console.log(`  etapas (${etapas.length}/5): ${etapasResumen}`);
    console.log(
      `  factibilidad=${fact[0].n} revision=${rev[0].n} | form.nombre=${solJson[0]?.nombre_form} correo=${solJson[0]?.correo_form}`,
    );
    console.log('');
  }
}

async function loadActiveRequests(limit) {
  if (FROM_SQL) {
    if (!fs.existsSync(SQL_PATH)) {
      console.error(`No se encontró el dump SQL: ${SQL_PATH}`);
      console.error('Use --sql=ruta o LEGACY_SQL_PATH en .env, o restaure con --from-database.');
      process.exit(1);
    }
    console.log(`Fuente: archivo SQL (${SQL_PATH})`);
    console.log('(Lectura por streaming; puede tardar varios minutos en ~12 GB)\n');
    return loadActiveRequestsFromSqlDump(SQL_PATH, limit);
  }

  const legacyCfg = legacyDbConfig();
  let legacyConn;
  try {
    legacyConn = await mysql.createConnection(legacyCfg);
    const [ping] = await legacyConn.query('SELECT COUNT(*) AS n FROM request');
    console.log(`Fuente: BD legacy "${legacyCfg.database}" (${ping[0].n} solicitudes).\n`);
  } catch (err) {
    console.error(
      `No se pudo conectar a la BD legacy (${legacyCfg.database}@${legacyCfg.host}).\n` +
        `Use --from-sql para leer el archivo directamente.\nError: ${err.message}\n`,
    );
    process.exit(1);
  }

  const [rows] = await legacyConn.query(SELECT_ACTIVE_REQUESTS, [limit]);
  await legacyConn.end();
  return rows;
}

async function main() {
  const targetCfg = targetDbConfig();
  if (!targetCfg.user || !targetCfg.database) {
    console.error('Faltan DB_USERNAME / DB_NAME en back/.env');
    process.exit(1);
  }

  if (VERIFY_ONLY) {
    const targetConn = await mysql.createConnection(targetCfg);
    await ensureLegacyMapTable(targetConn);
    await verifyStructure(targetConn);
    await targetConn.end();
    return;
  }

  const rows = await loadActiveRequests(LIMIT);
  console.log(
    `Migración piloto: ${rows.length} solicitudes activas (limit=${LIMIT})${DRY_RUN ? ' [DRY-RUN]' : ''}\n`,
  );

  const targetConn = await mysql.createConnection(targetCfg);
  await ensureLegacyMapTable(targetConn);

  const log = [];
  let ok = 0;
  let skip = 0;
  let err = 0;

  for (const row of rows) {
    await migrateOne(targetConn, row, log);
    const last = log[log.length - 1];
    if (last?.status === 'skip') skip++;
    else if (last?.status === 'error') err++;
    else ok++;
  }

  const reportPath = path.join(__dirname, `migrate-creg075-pilot-${Date.now()}.json`);
  fs.writeFileSync(
    reportPath,
    JSON.stringify({ limit: LIMIT, dryRun: DRY_RUN, source: FROM_SQL ? 'sql' : 'database', log }, null, 2),
  );

  console.log('--- Resumen ---');
  console.log(`  Procesados: ${rows.length}`);
  console.log(`  OK / simulados: ${ok}`);
  console.log(`  Omitidos (ya migrados): ${skip}`);
  console.log(`  Errores: ${err}`);
  console.log(`  Reporte: ${reportPath}`);

  if (!DRY_RUN && ok > 0) {
    console.log('\nEjecute con --verify para revisar la estructura en la BD destino.');
    await verifyStructure(targetConn);
  }

  await targetConn.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
