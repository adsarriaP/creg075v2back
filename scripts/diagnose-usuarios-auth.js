/**
 * Diagnostica login + GET usuarios contra el API de producción.
 * Uso (desde /back): node scripts/diagnose-usuarios-auth.js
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

  const base = 'https://numeracioncontratosbk.emcali.com.co/creg075/proyectos';
  const usuario = String(process.env.BOOTSTRAP_ADMIN_USUARIO || 'admin').trim();
  const contraseña = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || 'Proyectos202611+').trim();

  console.log('1) POST /auth/login ...');
  const loginRes = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usuario, contraseña }),
  });
  const loginBody = await loginRes.json().catch(() => ({}));
  console.log('   status:', loginRes.status);
  console.log('   rol:', loginBody?.rol);
  console.log('   id_cargo:', loginBody?.id_cargo);
  console.log('   token?:', loginBody?.token ? `sí (${String(loginBody.token).slice(0, 20)}...)` : 'NO');

  if (!loginRes.ok || !loginBody?.token) {
    console.log('   body:', JSON.stringify(loginBody, null, 2));
    process.exit(1);
  }

  const token = loginBody.token;
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  console.log('2) GET /usuarios/obtenerUsuariosProyectos ...');
  const listRes = await fetch(`${base}/usuarios/obtenerUsuariosProyectos`, {
    method: 'GET',
    headers: authHeaders,
  });
  const listText = await listRes.text();
  console.log('   status:', listRes.status);
  console.log('   allow-origin:', listRes.headers.get('access-control-allow-origin'));
  console.log('   body:', listText.slice(0, 500));

  console.log('3) GET /usuarios/obtenerUsuarios ...');
  const allRes = await fetch(`${base}/usuarios/obtenerUsuarios`, {
    method: 'GET',
    headers: authHeaders,
  });
  const allText = await allRes.text();
  console.log('   status:', allRes.status);
  console.log('   body:', allText.slice(0, 500));

  console.log('4) GET sin token (control) ...');
  const noTok = await fetch(`${base}/usuarios/obtenerUsuariosProyectos`);
  console.log('   status:', noTok.status);
  console.log('   body:', (await noTok.text()).slice(0, 300));
}

main().catch((e) => {
  console.error('ERROR:', e.message);
  process.exit(1);
});
