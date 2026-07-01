/**
 * Exporta la base de datos MySQL a un archivo .sql listo para importar
 * con Charset utf8mb4 y Collation utf8mb4_0900_ai_ci (formato phpMyAdmin / MySQL 8).
 *
 * USO (desde la carpeta back/):
 *   npm run export:database
 *   node scripts/export-database.js
 *   node scripts/export-database.js --output=./exports/mi_backup.sql
 *   node scripts/export-database.js --mysqldump   (usa mysqldump si está instalado)
 *
 * Requiere back/.env con DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');

const CHARSET = 'utf8mb4';
const COLLATION = 'utf8mb4_0900_ai_ci';

function loadEnvFile() {
  const envPath = path.join(__dirname, '..', '.env');
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function env(key, fallback = '') {
  const fromFile = loadEnvFile()[key];
  if (fromFile !== undefined && fromFile !== '') return fromFile;
  return process.env[key] ?? fallback;
}

function sqlHeader(dbName) {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  return `-- Exportación EMCALI Proyectos
-- Generado: ${now}
-- Charset: ${CHARSET}
-- Collation: ${COLLATION}
--
-- Compatible con phpMyAdmin / MySQL 8.x

SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";
SET time_zone = "+00:00";
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES ${CHARSET} */;

CREATE DATABASE IF NOT EXISTS \`${dbName}\` DEFAULT CHARACTER SET ${CHARSET} COLLATE ${COLLATION};
USE \`${dbName}\`;

`;
}

function sqlFooter() {
  return `
/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
`;
}

function normalizeCreateTable(ddl) {
  let s = String(ddl || '');
  s = s.replace(/utf8mb4_uca1400_ai_ci/gi, COLLATION);
  s = s.replace(/utf8mb4_unicode_ci/gi, COLLATION);
  s = s.replace(/utf8mb4_general_ci/gi, COLLATION);
  s = s.replace(/utf8_unicode_ci/gi, COLLATION);
  s = s.replace(/utf8_general_ci/gi, COLLATION);
  if (!/COLLATE=/i.test(s) && /DEFAULT CHARSET=utf8mb4/i.test(s)) {
    s = s.replace(/DEFAULT CHARSET=utf8mb4/i, `DEFAULT CHARSET=${CHARSET} COLLATE=${COLLATION}`);
  }
  return s;
}

function normalizeSqlContent(content) {
  return normalizeCreateTable(content);
}

function defaultOutputPath(dbName) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');
  const dir = path.join(__dirname, '..', 'exports');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${dbName}_${stamp}.sql`);
}

async function exportWithNode(conn, dbName, outputPath) {
  const ws = fs.createWriteStream(outputPath, { encoding: 'utf8' });
  ws.write(sqlHeader(dbName));

  const [tables] = await conn.query(
    `SELECT TABLE_NAME AS name
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = ?
     ORDER BY TABLE_NAME`,
    [dbName],
  );

  for (const row of tables) {
    const table = row.name;
    const [createRows] = await conn.query(`SHOW CREATE TABLE \`${table}\``);
    const ddl = normalizeCreateTable(createRows[0]['Create Table']);
    ws.write(`\n-- --------------------------------------------------------\n`);
    ws.write(`-- Estructura de tabla \`${table}\`\n`);
    ws.write(`-- --------------------------------------------------------\n\n`);
    ws.write(`DROP TABLE IF EXISTS \`${table}\`;\n`);
    ws.write(`${ddl};\n\n`);

    const [rows] = await conn.query(`SELECT * FROM \`${table}\``);
    if (!rows.length) continue;

    const cols = Object.keys(rows[0]);
    const colList = cols.map((c) => `\`${c}\``).join(', ');

    ws.write(`-- Datos de la tabla \`${table}\`\n\n`);
    const batchSize = 100;
    for (let i = 0; i < rows.length; i += batchSize) {
      const chunk = rows.slice(i, i + batchSize);
      const values = chunk
        .map((r) => {
          const vals = cols.map((c) => conn.escape(r[c]));
          return `(${vals.join(', ')})`;
        })
        .join(',\n  ');
      ws.write(`INSERT INTO \`${table}\` (${colList}) VALUES\n  ${values};\n`);
    }
    ws.write('\n');
  }

  ws.write(sqlFooter());
  await new Promise((resolve, reject) => {
    ws.end(() => resolve());
    ws.on('error', reject);
  });
}

function exportWithMysqldump(cfg, outputPath) {
  const args = [
    '-h',
    cfg.host,
    '-P',
    String(cfg.port),
    '-u',
    cfg.user,
    `--default-character-set=${CHARSET}`,
    '--set-charset',
    '--single-transaction',
    '--routines',
    '--triggers',
    '--add-drop-table',
    '--result-file=' + outputPath,
    cfg.database,
  ];
  const envWithPass = { ...process.env, MYSQL_PWD: cfg.password };
  const r = spawnSync('mysqldump', args, { env: envWithPass, encoding: 'utf8' });
  if (r.error) {
    return { ok: false, error: r.error.message };
  }
  if (r.status !== 0) {
    return { ok: false, error: r.stderr || r.stdout || `mysqldump exit ${r.status}` };
  }

  let content = fs.readFileSync(outputPath, 'utf8');
  if (!content.includes('SET NAMES utf8mb4')) {
    const header = sqlHeader(cfg.database);
    content = header + content.replace(/^--.*\n/m, '');
  }
  content = normalizeSqlContent(content);
  if (!content.includes(`COLLATE=${COLLATION}`)) {
    content = content.replace(/utf8mb4_unicode_ci/gi, COLLATION);
    content = content.replace(/utf8mb4_general_ci/gi, COLLATION);
  }
  fs.writeFileSync(outputPath, content, 'utf8');
  return { ok: true };
}

async function main() {
  const args = process.argv.slice(2);
  const useMysqldump = args.includes('--mysqldump');
  const outArg = args.find((a) => a.startsWith('--output='));
  const host = env('DB_HOST', '127.0.0.1');
  const port = Number(env('DB_PORT', '3306'));
  const user = env('DB_USERNAME', 'root');
  const password = env('DB_PASSWORD', '');
  const database = env('DB_NAME', '');

  if (!database) {
    console.error('Falta DB_NAME en back/.env');
    process.exit(1);
  }

  const outputPath = outArg
    ? path.resolve(outArg.slice('--output='.length))
    : defaultOutputPath(database);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  console.log(`Exportando base de datos: ${database}`);
  console.log(`Destino: ${outputPath}`);
  console.log(`Charset: ${CHARSET} | Collation: ${COLLATION}`);

  if (useMysqldump) {
    const r = exportWithMysqldump(
      { host, port, user, password, database },
      outputPath,
    );
    if (!r.ok) {
      console.error('mysqldump falló:', r.error);
      console.error('Intente sin --mysqldump (exportación con Node).');
      process.exit(1);
    }
    console.log('Exportación completada (mysqldump).');
    return;
  }

  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    charset: CHARSET,
  });

  try {
    await exportWithNode(conn, database, outputPath);
    console.log('Exportación completada.');
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
