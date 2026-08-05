/**
 * Compara /usuarios vs un endpoint protegido de proyectos con el mismo token.
 */
const path = require('path');
const fs = require('fs');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}

function decodeJwt(token) {
  const parts = String(token).split('.');
  if (parts.length < 2) return null;
  const payload = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return JSON.parse(payload);
}

async function main() {
  loadEnvFile(path.join(__dirname, '..', '.env'));
  const base = 'https://numeracioncontratosbk.emcali.com.co/creg075/proyectos';
  const usuario = String(process.env.BOOTSTRAP_ADMIN_USUARIO || 'admin').trim();
  const contraseña = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Proyectos202611+').trim();

  const loginRes = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario, contraseña }),
  });
  const loginBody = await loginRes.json();
  const token = loginBody.token;
  console.log('login', loginRes.status, 'payload', decodeJwt(token));

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const endpoints = [
    'usuarios/obtenerUsuariosProyectos',
    'listado',
    'siguiente-codigo',
  ];

  for (const ep of endpoints) {
    const res = await fetch(`${base}/${ep}`, { headers });
    const text = await res.text();
    console.log(`\nGET /${ep} => ${res.status}`);
    console.log(text.slice(0, 250));
  }

  // Probar verify local con secretos conocidos
  const { JwtService } = require('@nestjs/jwt');
  const secrets = [
    process.env.JWT_SECRET,
    'proyectos-secret',
    'defina_un_secreto_largo_y_unico',
  ].filter(Boolean);

  console.log('\nVerify local con secretos:');
  for (const secret of secrets) {
    const jwt = new JwtService({ secret });
    try {
      const p = jwt.verify(token);
      console.log(`  OK secret="${secret}" sub=${p.sub} rol=${p.rol}`);
    } catch (e) {
      console.log(`  FAIL secret="${secret}" => ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
