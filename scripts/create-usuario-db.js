/**
 * Crea un usuario del módulo proyectos directo en la BD remota
 * (workaround mientras /proyectos/usuarios responde 401 en el API).
 *
 * Uso (desde /back):
 *   node scripts/create-usuario-db.js --usuario=jperez --nombre="Juan Perez" --correo=jperez@emcali.com.co --rol=administrador
 *   node scripts/create-usuario-db.js --usuario=jperez --rol=jefe --password=Temporal123
 *
 * Roles: administrador | jefe | factibilidad | disenador | liquidacion_diseno |
 *         supervisor | operacion | mantenimiento | laboratorio | control_energia
 */
const path = require('path');
const fs = require('fs');
const mysql = require('mysql2/promise');

const CARGO_ID_POR_ROL = {
  administrador: 1,
  jefe: 20,
  factibilidad: 19,
  disenador: 21,
  liquidacion_diseno: 27,
  supervisor: 22,
  operacion: 23,
  mantenimiento: 24,
  laboratorio: 25,
  control_energia: 26,
};

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

function parseArgs(argv) {
  const out = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq < 0) {
      out[raw.slice(2)] = true;
      continue;
    }
    out[raw.slice(2, eq)] = raw.slice(eq + 1);
  }
  return out;
}

function randomPassword() {
  return `Tmp${Math.random().toString(36).slice(2, 8)}A1`;
}

async function main() {
  loadEnvFile(path.join(__dirname, '..', '.env'));
  const args = parseArgs(process.argv.slice(2));

  const usuario = String(args.usuario || '').trim();
  const nombre = String(args.nombre || usuario).trim();
  const correo = String(args.correo || `${usuario}@emcali.com.co`).trim().toLowerCase();
  const rol = String(args.rol || 'operacion').trim().toLowerCase();
  const password = String(args.password || randomPassword()).trim();

  if (!usuario) {
    console.error('Falta --usuario=...');
    process.exit(1);
  }
  if (!(rol in CARGO_ID_POR_ROL)) {
    console.error('Rol inválido. Use uno de:', Object.keys(CARGO_ID_POR_ROL).join(', '));
    process.exit(1);
  }

  const idCargo = CARGO_ID_POR_ROL[rol];
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  const [existing] = await conn.query(
    'SELECT id FROM usuarios WHERE BINARY usuario = BINARY ? OR LOWER(correo) = LOWER(?) LIMIT 1',
    [usuario, correo],
  );

  if (existing.length) {
    await conn.query(
      'UPDATE usuarios SET nombre = ?, correo = ?, contraseña = ?, id_cargo = ? WHERE id = ?',
      [nombre, correo, password, idCargo, existing[0].id],
    );
    console.log('Usuario ACTUALIZADO id=', existing[0].id);
  } else {
    const [ins] = await conn.query(
      'INSERT INTO usuarios (nombre, usuario, contraseña, correo, fecha, id_cargo) VALUES (?, ?, ?, ?, NOW(), ?)',
      [nombre, usuario, password, correo, idCargo],
    );
    console.log('Usuario CREADO id=', ins.insertId);
  }

  await conn.query(
    'INSERT INTO proyectos_roles_usuarios (usuario, rol) VALUES (?, ?) ON DUPLICATE KEY UPDATE rol = VALUES(rol)',
    [usuario, rol],
  );

  const flags =
    rol === 'administrador'
      ? [1, 1, 1, 1, 1]
      : [0, 1, 1, 1, 0];

  await conn.query(
    `INSERT INTO proyectos_permisos_usuarios
      (usuario, puede_crear, puede_ver_index_completo, puede_gestionar, puede_editar, puede_eliminar, permisos_campos_json)
     VALUES (?, ?, ?, ?, ?, ?, '{}')
     ON DUPLICATE KEY UPDATE
       puede_crear = VALUES(puede_crear),
       puede_ver_index_completo = VALUES(puede_ver_index_completo),
       puede_gestionar = VALUES(puede_gestionar),
       puede_editar = VALUES(puede_editar),
       puede_eliminar = VALUES(puede_eliminar)`,
    [usuario, ...flags],
  );

  const [row] = await conn.query(
    `SELECT u.id, u.usuario, u.nombre, u.correo, u.id_cargo, r.rol
     FROM usuarios u
     LEFT JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
     WHERE BINARY u.usuario = BINARY ?`,
    [usuario],
  );
  console.log('Resultado:', row[0]);
  console.log('Contraseña:', password);
  await conn.end();
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
