/**
 * Crea o repara el usuario administrador en la BD remota
 * sin necesidad de acceso SSH al servidor Nest.
 *
 * Uso (desde /back):
 *   node scripts/ensure-admin-user.js
 */
const path = require('path');
const fs = require('fs');
const mysql = require('mysql2/promise');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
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

async function main() {
  loadEnvFile(path.join(__dirname, '..', '.env'));

  const usuario = String(process.env.BOOTSTRAP_ADMIN_USUARIO || 'admin').trim();
  const nombre = String(process.env.BOOTSTRAP_ADMIN_NOMBRE || 'Administrador proyectos').trim();
  const correo = String(process.env.BOOTSTRAP_ADMIN_CORREO || 'admin@emcali.com.co').trim();
  const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Proyectos202611+').trim();

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });

  const [existing] = await conn.query(
    'SELECT id, usuario, id_cargo, correo FROM usuarios WHERE BINARY usuario = BINARY ? LIMIT 1',
    [usuario],
  );
  console.log('ANTES:', existing);

  if (!existing.length) {
    await conn.query(
      'INSERT INTO usuarios (nombre, usuario, contraseña, correo, fecha, id_cargo) VALUES (?, ?, ?, ?, NOW(), 1)',
      [nombre, usuario, password, correo],
    );
    console.log('Usuario admin CREADO');
  } else {
    await conn.query(
      'UPDATE usuarios SET id_cargo = 1, contraseña = ?, correo = ?, nombre = ? WHERE BINARY usuario = BINARY ?',
      [password, correo, nombre, usuario],
    );
    console.log('Usuario admin ACTUALIZADO (id_cargo=1 + password)');
  }

  await conn.query(
    "INSERT INTO proyectos_roles_usuarios (usuario, rol) VALUES (?, 'administrador') ON DUPLICATE KEY UPDATE rol = VALUES(rol)",
    [usuario],
  );
  await conn.query(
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

  const [after] = await conn.query(
    `SELECT u.id, u.usuario, u.id_cargo, u.correo, r.rol
     FROM usuarios u
     LEFT JOIN proyectos_roles_usuarios r ON BINARY r.usuario = BINARY u.usuario
     WHERE BINARY u.usuario = BINARY ?`,
    [usuario],
  );
  console.log('DESPUES:', after);

  const [count] = await conn.query('SELECT COUNT(*) AS total FROM usuarios');
  console.log('TOTAL usuarios en BD:', count[0].total);

  await conn.end();
  console.log('');
  console.log('Listo. Ahora en https://cred075.emcalicaes.com :');
  console.log('1) Cierra sesión');
  console.log(`2) Entra con usuario="${usuario}" y la contraseña de BOOTSTRAP_ADMIN_PASSWORD`);
  console.log('3) Abre Crear y gestionar usuarios');
}

main().catch((err) => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
