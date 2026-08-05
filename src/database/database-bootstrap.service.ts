import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseBootstrapService implements OnModuleInit {
  private readonly logger = new Logger(DatabaseBootstrapService.name);

  constructor(private readonly dataSource: DataSource) {}

  async onModuleInit() {
    await this.bootstrap();
  }

  /** true si el esquema principal ya fue creado (no recrear tablas ni datos semilla). */
  private async schemaYaExiste(): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT COUNT(*) AS n
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'proyectos_creg075'`,
    );
    return Number(rows?.[0]?.n || 0) > 0;
  }

  private modoBootstrapSchema(): 'auto' | 'force' | 'off' {
    const raw = String(process.env.BOOTSTRAP_SCHEMA || 'auto').trim().toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'off' || raw === 'no') return 'off';
    if (raw === 'force' || raw === 'true' || raw === '1' || raw === 'yes') return 'force';
    return 'auto';
  }

  async bootstrap() {
    const modo = this.modoBootstrapSchema();
    const existe = await this.schemaYaExiste();

    if (modo === 'off') {
      this.logger.log('BOOTSTRAP_SCHEMA=off: no se modifica el esquema ni datos iniciales.');
      await this.ensureUsuariosCorreoColumn();
      return;
    }

    if (modo === 'auto' && existe) {
      this.logger.log(
        'La base de datos ya existe (tabla proyectos_creg075 detectada). Se omite la creacion de tablas y datos semilla.',
      );
      await this.ensureUsuariosCorreoColumn();
      return;
    }

    this.logger.log('Inicializando esquema de base de datos (modulo proyectos)...');
    const statements = this.getSchemaStatements();
    for (const sql of statements) {
      await this.dataSource.query(sql);
    }
    await this.ensureUsuariosCorreoColumn();
    await this.seedCargos();
    await this.seedAdminUser();
    this.logger.log('Base de datos lista.');
  }

  private getSchemaStatements(): string[] {
    return [
      `CREATE TABLE IF NOT EXISTS cargo (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        descripcion VARCHAR(80) NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY ux_cargo_descripcion (descripcion)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS usuarios (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        nombre VARCHAR(200) NOT NULL,
        usuario VARCHAR(80) NOT NULL,
        contraseña VARCHAR(255) NOT NULL DEFAULT '',
        correo VARCHAR(180) NOT NULL DEFAULT '',
        fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        id_cargo INT UNSIGNED NOT NULL,
        PRIMARY KEY (id),
        UNIQUE KEY ux_usuario (usuario),
        KEY ix_correo (correo),
        KEY ix_id_cargo (id_cargo)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS log (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        evento VARCHAR(40) NOT NULL,
        tabla VARCHAR(80) NOT NULL,
        idTabla INT NOT NULL,
        usuario VARCHAR(80) NOT NULL,
        createdAt DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        PRIMARY KEY (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_roles_usuarios (
        usuario VARCHAR(80) NOT NULL,
        rol VARCHAR(40) NOT NULL,
        PRIMARY KEY (usuario)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_permisos_usuarios (
        usuario VARCHAR(80) NOT NULL,
        puede_crear TINYINT(1) NOT NULL DEFAULT 0,
        puede_ver_index_completo TINYINT(1) NOT NULL DEFAULT 0,
        puede_gestionar TINYINT(1) NOT NULL DEFAULT 0,
        puede_editar TINYINT(1) NOT NULL DEFAULT 0,
        puede_eliminar TINYINT(1) NOT NULL DEFAULT 0,
        permisos_campos_json LONGTEXT NULL,
        PRIMARY KEY (usuario)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075 (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        codigo VARCHAR(40) NOT NULL,
        nombre VARCHAR(255) NOT NULL,
        solicitante VARCHAR(200) NULL,
        tipo_proyecto VARCHAR(80) NULL,
        nivel_tension VARCHAR(40) NULL,
        capacidad_mva DECIMAL(12,4) NULL,
        municipio VARCHAR(120) NULL,
        responsable_emcali VARCHAR(200) NULL,
        correo_notificacion VARCHAR(180) NOT NULL,
        fecha_radicado DATE NULL,
        estado_global VARCHAR(80) NULL,
        solicitud_decision VARCHAR(40) NULL,
        created_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_codigo (codigo)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_etapas (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        etapa_key VARCHAR(60) NOT NULL,
        etapa_nombre VARCHAR(120) NOT NULL,
        estado VARCHAR(40) NOT NULL DEFAULT 'Pendiente',
        porcentaje INT NOT NULL DEFAULT 0,
        fecha_inicio DATETIME NULL,
        fecha_fin DATETIME NULL,
        responsable VARCHAR(120) NULL,
        observaciones LONGTEXT NULL,
        updated_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_proyecto_etapa (proyecto_id, etapa_key),
        KEY ix_proyecto (proyecto_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_factibilidad (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        flujo_estado VARCHAR(80) NULL,
        tipo_tramite VARCHAR(40) NULL,
        numero_upm VARCHAR(40) NULL,
        nodo_referencia VARCHAR(120) NULL,
        nodo_conexion VARCHAR(120) NULL,
        capacidad_kva DECIMAL(12,2) NULL,
        proceso_estado VARCHAR(40) NULL,
        decision VARCHAR(40) NULL,
        decision_observacion TEXT NULL,
        observaciones LONGTEXT NULL,
        updated_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_proyecto (proyecto_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_revision_aprobacion (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        proceso_estado VARCHAR(40) NULL,
        observaciones LONGTEXT NULL,
        checklist_json LONGTEXT NULL,
        updated_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_proyecto (proyecto_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_ejecucion_obras (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        proceso_estado VARCHAR(40) NULL,
        observaciones LONGTEXT NULL,
        checklist_json LONGTEXT NULL,
        updated_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_proyecto (proyecto_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_puesta_servicio (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        tipo_solicitud VARCHAR(80) NULL,
        nombre VARCHAR(255) NULL,
        fecha_maniobra DATE NULL,
        fecha_fin_estimada DATE NULL,
        fecha_recepcion_correo DATE NULL,
        fecha_recepcion_fisica DATE NULL,
        fecha_maniobra_comite DATE NULL,
        maniobra_final_fecha DATE NULL,
        maniobra_solicitada_proyectos VARCHAR(80) NULL,
        dias_entrega_fisica_vs_comite INT NULL,
        fecha_instalacion_macromedicion DATE NULL,
        macromedicion VARCHAR(120) NULL,
        link_carpeta VARCHAR(500) NULL,
        contrato_macromedicion VARCHAR(120) NULL,
        revision_documentos VARCHAR(80) NULL,
        visita_previa VARCHAR(80) NULL,
        aviso_macromedicion VARCHAR(80) NULL,
        nuevos_servicios VARCHAR(80) NULL,
        devolucion VARCHAR(80) NULL,
        correccion VARCHAR(80) NULL,
        maniobra_ejecucion VARCHAR(80) NULL,
        entrega_equipos_contratista VARCHAR(80) NULL,
        cuadrilla VARCHAR(120) NULL,
        instalacion VARCHAR(80) NULL,
        enviar_soportes VARCHAR(80) NULL,
        seguimiento VARCHAR(80) NULL,
        medidor_legalizado VARCHAR(80) NULL,
        facturado VARCHAR(80) NULL,
        estado VARCHAR(80) NULL,
        alerta VARCHAR(80) NULL,
        observacion LONGTEXT NULL,
        avance_porcentaje INT NULL,
        proceso_estado VARCHAR(40) NULL,
        burden_historial_json LONGTEXT NULL,
        updated_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_proyecto (proyecto_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_creg075_documentos (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        proyecto_id INT UNSIGNED NOT NULL,
        etapa_key VARCHAR(60) NOT NULL,
        tipo_documento VARCHAR(80) NOT NULL,
        nombre_original VARCHAR(255) NULL,
        nombre_archivo VARCHAR(255) NULL,
        ruta_relativa VARCHAR(500) NOT NULL,
        mime_type VARCHAR(120) NULL,
        tamano_bytes BIGINT UNSIGNED NULL,
        uploaded_by VARCHAR(120) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY ix_proyecto (proyecto_id),
        KEY ix_tipo (proyecto_id, tipo_documento)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS usuarios_recuperacion_clave (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        usuario_id INT UNSIGNED NOT NULL,
        token VARCHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        used_at DATETIME NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY ux_token (token),
        KEY ix_usuario (usuario_id),
        KEY ix_expires (expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

      `CREATE TABLE IF NOT EXISTS proyectos_cambio_representante_solicitud (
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
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    ];
  }

  private async ensureUsuariosCorreoColumn() {
    const rows = await this.dataSource.query(
      `SELECT COUNT(*) AS n
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'usuarios'
         AND COLUMN_NAME = 'correo'`,
    );
    if (Number(rows?.[0]?.n || 0) > 0) return;
    await this.dataSource.query(
      `ALTER TABLE usuarios ADD COLUMN correo VARCHAR(180) NOT NULL DEFAULT '' AFTER contraseña`,
    );
  }

  private async seedCargos() {
    const cargos = [
      { id: 1, descripcion: 'ADMINISTRADOR' },
      { id: 2, descripcion: 'proyectos' },
      { id: 18, descripcion: 'proyetos' },
      { id: 19, descripcion: 'factibilidad' },
      { id: 20, descripcion: 'jefe' },
      { id: 21, descripcion: 'disenador' },
      { id: 22, descripcion: 'supervisor' },
      { id: 23, descripcion: 'operacion' },
      { id: 24, descripcion: 'mantenimiento' },
      { id: 25, descripcion: 'laboratorio' },
      { id: 26, descripcion: 'control_energia' },
    ];
    for (const c of cargos) {
      await this.dataSource.query(
        `INSERT INTO cargo (id, descripcion) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE descripcion = VALUES(descripcion)`,
        [c.id, c.descripcion],
      );
    }
  }

  private async seedAdminUser() {
    if (String(process.env.BOOTSTRAP_SEED_ADMIN || 'true').toLowerCase() === 'false') {
      return;
    }
    const usuario = String(process.env.BOOTSTRAP_ADMIN_USUARIO || 'admin').trim();
    const nombre = String(process.env.BOOTSTRAP_ADMIN_NOMBRE || 'Administrador proyectos').trim();
    const correo = String(process.env.BOOTSTRAP_ADMIN_CORREO || 'admin@emcali.com.co').trim();
    const contraseña = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Proyectos202611+').trim();

    const exists = await this.dataSource.query(
      `SELECT id FROM usuarios WHERE BINARY usuario = BINARY ? LIMIT 1`,
      [usuario],
    );

    if (!exists?.length) {
      await this.dataSource.query(
        `INSERT INTO usuarios (nombre, usuario, contraseña, correo, fecha, id_cargo)
         VALUES (?, ?, ?, ?, NOW(), 1)`,
        [nombre, usuario, contraseña, correo],
      );
      this.logger.log(
        `Usuario administrador inicial creado: "${usuario}" (BOOTSTRAP_ADMIN_* en .env).`,
      );
    } else {
      // Asegura cargo admin aunque el usuario ya existiera sin rol/cargo.
      await this.dataSource.query(
        `UPDATE usuarios SET id_cargo = 1 WHERE BINARY usuario = BINARY ? AND (id_cargo IS NULL OR id_cargo <> 1)`,
        [usuario],
      );
    }

    await this.dataSource.query(
      `INSERT INTO proyectos_roles_usuarios (usuario, rol) VALUES (?, 'administrador')
       ON DUPLICATE KEY UPDATE rol = VALUES(rol)`,
      [usuario],
    );

    await this.dataSource.query(
      `INSERT INTO proyectos_permisos_usuarios
        (usuario, puede_crear, puede_ver_index_completo, puede_gestionar, puede_editar, puede_eliminar, permisos_campos_json)
       VALUES (?, 1, 1, 1, 1, 1, '{}')
       ON DUPLICATE KEY UPDATE
         puede_crear = 1,
         puede_ver_index_completo = 1,
         puede_gestionar = 1,
         puede_editar = 1,
         puede_eliminar = 1`,
      [usuario],
    );
  }
}
