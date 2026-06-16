const DEFAULT_LOGO_URL =
  'https://www.emcali.com.co/o/emcali-theme/images/emcali-logo.png';

/**
 * Asunto de correo: prefijo EMCALI sin corchetes y separador ASCII
 * (evita que el guion largo — se vea como ? en clientes de correo).
 */
export function buildEmcaliMailSubject(texto: string, codigo?: string): string {
  const limpio = String(texto || '')
    .replace(/\u2014/g, '-')
    .replace(/\u2013/g, '-')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  const cod = String(codigo || '').trim();
  return cod ? `EMCALI ${limpio} - ${cod}` : `EMCALI ${limpio}`;
}

/** Logo público de la app (front /images/logo-emcali.webp). */
export function getAppLogoUrl(): string {
  const explicit = String(process.env.EMCALI_MAIL_LOGO_URL || '').trim();
  if (explicit) return explicit;
  const base = String(process.env.APP_PUBLIC_URL || process.env.FRONT_PUBLIC_URL || '')
    .trim()
    .replace(/\/$/, '');
  if (base) return `${base}/images/logo-emcali.webp`;
  return DEFAULT_LOGO_URL;
}

function socialIcon(label: string): string {
  return `<td style="padding:0 6px;">
    <span style="display:inline-block;width:28px;height:28px;line-height:28px;text-align:center;
      background-color:#518610;color:#ffffff;font-size:12px;font-weight:bold;border-radius:50%;
      font-family:Arial,sans-serif;">${label}</span>
  </td>`;
}

export type EmcaliMailLayoutOptions = {
  title: string;
  bodyHtml: string;
  logoUrl?: string;
  subtitle?: string;
  year?: number;
};

/** Plantilla HTML EMCALI (confirmación de solicitud y notificaciones). */
export function buildEmcaliMailHtml(options: EmcaliMailLayoutOptions): string {
  const title = String(options.title || 'Notificación EMCALI').trim();
  const bodyHtml = String(options.bodyHtml || '').trim();
  const logoUrl = String(options.logoUrl || getAppLogoUrl()).trim();
  const subtitle = String(
    options.subtitle || 'CONFIRMACIÓN DE SOLICITUD',
  ).trim();
  const year = options.year ?? new Date().getFullYear();

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light" />
  <title>${title} - EMCALI</title>
  <style>body { margin:0; padding:0; }</style>
</head>
<body style="margin:0;padding:0;background-color:#f5f5f5;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table width="100%" cellpadding="0" cellspacing="0" bgcolor="#f5f5f5" style="background-color:#f5f5f5;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table width="600" cellpadding="0" cellspacing="0" bgcolor="#ffffff"
               style="background-color:#ffffff;border-radius:8px;overflow:hidden;max-width:600px;width:100%;">
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:28px 32px 8px;">
              <img src="${logoUrl}" alt="EMCALI" height="55"
                   style="display:block;margin:0 auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:4px 32px 6px;">
              <p style="margin:0;font-size:10px;color:#999999;letter-spacing:2px;text-transform:uppercase;font-family:Arial,sans-serif;">
                ${subtitle}
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:4px 32px 24px;">
              <h1 style="margin:0;font-size:18px;font-weight:700;color:#518610;font-family:Arial,sans-serif;">
                ${title}
              </h1>
            </td>
          </tr>
          ${bodyHtml}
          <tr>
            <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 32px;">
              <p style="margin:0;font-size:14px;color:#555555;line-height:1.8;font-family:Arial,sans-serif;">
                Cordialmente,<br />
                Equipo de Atención al Usuario<br />
                EMCALI
              </p>
            </td>
          </tr>
          <tr>
            <td bgcolor="#e8e8e8" style="background-color:#e8e8e8;height:1px;font-size:0;line-height:0;padding:0;">&nbsp;</td>
          </tr>
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:20px 32px 8px;">
              <table cellpadding="0" cellspacing="0" align="center">
                <tr>
                  ${socialIcon('f')}
                  ${socialIcon('X')}
                  ${socialIcon('&#9400;')}
                  ${socialIcon('&#9654;')}
                  ${socialIcon('&#9835;')}
                  ${socialIcon('@')}
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:8px 32px 4px;">
              <p style="margin:0;font-size:11px;color:#888888;font-family:Arial,sans-serif;">
                Copyright &copy; ${year} EMCALI Todos los derechos reservados
              </p>
            </td>
          </tr>
          <tr>
            <td align="center" bgcolor="#ffffff" style="background-color:#ffffff;padding:4px 32px 24px;">
              <p style="margin:0;font-size:11px;color:#aaaaaa;line-height:1.6;text-align:center;font-family:Arial,sans-serif;">
                Este correo es informativo y no requiere respuesta.<br />
                Tus datos personales son tratados conforme a la normativa vigente.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Bloque de contenido para confirmación de datos básicos al iniciar solicitud. */
export function buildConfirmacionDatosBasicosBody(params: {
  codigo: string;
  nombre: string;
  solicitante?: string;
  correo?: string;
  municipio?: string;
  tipoProyecto?: string;
}): string {
  const fila = (label: string, value: string) =>
    `<tr>
      <td style="padding:8px 0;border-bottom:1px solid #eeeeee;">
        <span style="font-size:12px;color:#888888;font-family:Arial,sans-serif;">${label}</span><br />
        <strong style="font-size:14px;color:#333333;font-family:Arial,sans-serif;">${value || '—'}</strong>
      </td>
    </tr>`;

  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 16px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Hemos registrado los datos básicos de su solicitud de proyecto. Conserve el código de seguimiento
        para consultar el estado del trámite.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0">
        ${fila('Código de seguimiento', params.codigo)}
        ${fila('Nombre del proyecto', params.nombre)}
        ${fila('Solicitante', params.solicitante || '')}
        ${fila('Correo de notificación', params.correo || '')}
        ${fila('Municipio', params.municipio || '')}
        ${fila('Tipo de proyecto', params.tipoProyecto || '')}
      </table>
    </td>
  </tr>`;
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br />');
}

/** Bloque de etapa completada y siguiente paso del flujo CREG. */
export function buildFlujoEtapasBody(params: {
  etapaCompletada: string;
  etapaSiguiente?: string;
  pasoActual?: number;
  totalPasos?: number;
}): string {
  const paso =
    params.pasoActual && params.totalPasos
      ? `<p style="margin:0 0 8px;font-size:13px;color:#518610;font-family:Arial,sans-serif;">
        <strong>Paso ${params.pasoActual} de ${params.totalPasos}</strong> del trámite
      </p>`
      : '';
  const siguiente = params.etapaSiguiente
    ? `<p style="margin:12px 0 0;font-size:14px;color:#333333;line-height:1.7;font-family:Arial,sans-serif;">
        <strong>Siguiente etapa:</strong> ${escapeHtml(params.etapaSiguiente)}
      </p>`
    : '';
  return `<div style="margin:16px 0;padding:14px;background:#f3f8eb;border-radius:6px;border-left:4px solid #518610;">
      ${paso}
      <p style="margin:0;font-size:14px;color:#333333;line-height:1.7;font-family:Arial,sans-serif;">
        <strong>Etapa completada:</strong> ${escapeHtml(params.etapaCompletada)}
      </p>
      ${siguiente}
    </div>`;
}

/** Bloque genérico de notificación de proceso (aprobaciones, devoluciones, etc.). */
export function buildNotificacionProcesoBody(params: {
  mensaje: string;
  codigo?: string;
  nombre?: string;
  detalle?: string;
  accion?: string;
  etapaFlujoHtml?: string;
  link?: string;
  linkTexto?: string;
}): string {
  const fila = (label: string, value: string) =>
    value
      ? `<tr>
      <td style="padding:8px 0;border-bottom:1px solid #eeeeee;">
        <span style="font-size:12px;color:#888888;font-family:Arial,sans-serif;">${label}</span><br />
        <strong style="font-size:14px;color:#333333;font-family:Arial,sans-serif;">${value}</strong>
      </td>
    </tr>`
      : '';

  const linkBlock = params.link
    ? `<p style="margin:16px 0 0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.link}" style="color:#518610;font-weight:bold;text-decoration:none;">
          ${params.linkTexto || 'Abrir portal'}
        </a>
      </p>`
    : '';

  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 16px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        ${params.mensaje}
      </p>
      ${params.etapaFlujoHtml || ''}
      <table width="100%" cellpadding="0" cellspacing="0">
        ${fila('Código de proyecto', params.codigo || '')}
        ${fila('Nombre', params.nombre || '')}
        ${fila('Acción registrada', params.accion || '')}
      </table>
      ${
        params.detalle
          ? `<p style="margin:16px 0 0;font-size:13px;color:#666666;line-height:1.6;font-family:Arial,sans-serif;">
        <strong>Observaciones del revisor:</strong><br />${escapeHtml(params.detalle)}
      </p>`
          : ''
      }
      ${linkBlock}
    </td>
  </tr>`;
}

/** Cuerpo para solicitud devuelta con pasos de corrección. */
export function buildSolicitudDevueltaBody(params: {
  codigo: string;
  nombre?: string;
  observaciones?: string;
  camposLabels?: string[];
  linkCorreccion: string;
}): string {
  const listaCampos =
    params.camposLabels && params.camposLabels.length
      ? `<ul style="margin:8px 0 0;padding-left:20px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        ${params.camposLabels.map((c) => `<li>${c}</li>`).join('')}
      </ul>`
      : '<p style="margin:8px 0 0;font-size:14px;color:#555555;font-family:Arial,sans-serif;">Revise los datos indicados por el revisor.</p>';

  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 12px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Su solicitud <strong>${params.codigo}</strong>${params.nombre ? ` (${params.nombre})` : ''} fue
        <strong>devuelta</strong> para corrección. Siga estos pasos:
      </p>
      <ol style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#555555;line-height:1.8;font-family:Arial,sans-serif;">
        <li>Lea con atención las <strong>observaciones del revisor</strong> al final de este correo (son obligatorias para entender qué debe corregir).</li>
        <li>Ingrese al <strong>portal de corrección</strong> (enlace abajo) con su <strong>código de proyecto</strong> y el <strong>número de documento</strong> del solicitante.</li>
        <li>Modifique únicamente los <strong>campos habilitados</strong> que se listan más abajo; los demás datos no podrá cambiarlos hasta nueva revisión.</li>
        <li>Corrija la información según las observaciones y guarde los cambios en el portal.</li>
        <li>Si se le indicó cargar documentos, adjúntelos en el mismo portal y espere la validación del equipo de proyectos EMCALI.</li>
        <li>Puede consultar el estado del trámite en cualquier momento desde el portal de estado con su código.</li>
      </ol>
      <p style="margin:0 0 8px;font-size:13px;color:#666666;font-family:Arial,sans-serif;"><strong>Campos a corregir:</strong></p>
      ${listaCampos}
      ${
        params.observaciones
          ? `<p style="margin:16px 0 0;font-size:13px;color:#666666;line-height:1.6;font-family:Arial,sans-serif;">
        <strong>Observaciones del revisor (obligatorias):</strong><br />${escapeHtml(params.observaciones || '')}
      </p>`
          : '<p style="margin:16px 0 0;font-size:13px;color:#b45309;font-family:Arial,sans-serif;">No se registraron observaciones en el sistema; contacte a EMCALI si necesita aclaración.</p>'
      }
      <p style="margin:20px 0 0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.linkCorreccion}" style="color:#518610;font-weight:bold;text-decoration:none;">
          Ir al portal de corrección
        </a>
      </p>
      <p style="margin:12px 0 0;font-size:12px;color:#888888;font-family:Arial,sans-serif;">
        Enlace directo: ${escapeHtml(params.linkCorreccion)}
      </p>
    </td>
  </tr>`;
}

/** Documentos de factibilidad devueltos (cédula / uso especial). */
export function buildFactibilidadDocumentosDevueltosBody(params: {
  codigo: string;
  nombre?: string;
  observacionesGenerales?: string;
  documentos: Array<{ etiqueta: string; observacion: string }>;
  linkCorreccion: string;
}): string {
  const listaDocs =
    params.documentos.length > 0
      ? `<ul style="margin:8px 0 0;padding-left:20px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        ${params.documentos
          .map(
            (d) =>
              `<li><strong>${escapeHtml(d.etiqueta)}</strong>${d.observacion ? `: ${escapeHtml(d.observacion)}` : ''}</li>`,
          )
          .join('')}
      </ul>`
      : '';

  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 12px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        La revisión de documentación de su solicitud <strong>${escapeHtml(params.codigo)}</strong>
        ${params.nombre ? ` (${escapeHtml(params.nombre)})` : ''} requiere que <strong>vuelva a cargar</strong>
        uno o más archivos indicados abajo.
      </p>
      <ol style="margin:0 0 16px;padding-left:20px;font-size:14px;color:#555555;line-height:1.8;font-family:Arial,sans-serif;">
        <li>Lea las observaciones de cada documento y las generales del revisor.</li>
        <li>Ingrese al <strong>portal de corrección</strong> con su código de proyecto y número de cédula del solicitante.</li>
        <li>En el portal solo verá los documentos que debe reemplazar (cédula y/o acreditación de uso especial).</li>
        <li>Suba el archivo corregido en formato PDF o imagen (JPG/PNG) y espere nueva validación de EMCALI.</li>
      </ol>
      <p style="margin:0 0 8px;font-size:13px;color:#666666;font-family:Arial,sans-serif;"><strong>Documentos a corregir:</strong></p>
      ${listaDocs}
      ${
        params.observacionesGenerales
          ? `<p style="margin:16px 0 0;font-size:13px;color:#666666;line-height:1.6;font-family:Arial,sans-serif;">
        <strong>Observaciones generales:</strong><br />${escapeHtml(params.observacionesGenerales)}
      </p>`
          : ''
      }
      <p style="margin:20px 0 0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.linkCorreccion}" style="color:#518610;font-weight:bold;text-decoration:none;">
          Ir al portal de corrección
        </a>
      </p>
      <p style="margin:12px 0 0;font-size:12px;color:#888888;font-family:Arial,sans-serif;">
        Enlace: ${escapeHtml(params.linkCorreccion)}
      </p>
    </td>
  </tr>`;
}

/** Cuerpo para solicitud rechazada (trámite descartado). */
export function buildSolicitudRechazadaBody(params: {
  codigo: string;
  nombre?: string;
  observaciones: string;
  linkEstado: string;
}): string {
  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 12px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Su solicitud <strong>${escapeHtml(params.codigo)}</strong>${params.nombre ? ` (${escapeHtml(params.nombre)})` : ''}
        fue <strong style="color:#b91c1c;">rechazada</strong> y el trámite queda <strong>totalmente descartado</strong>.
        No es posible continuar ni corregir esta solicitud en el sistema.
      </p>
      <p style="margin:0 0 16px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Si desea iniciar un nuevo proceso, deberá radicar una <strong>nueva solicitud</strong> desde el portal de creación de proyectos.
      </p>
      <p style="margin:0 0 8px;font-size:13px;color:#666666;font-family:Arial,sans-serif;">
        <strong>Motivo del rechazo (observaciones del revisor):</strong>
      </p>
      <p style="margin:0 0 16px;padding:12px;background:#fef2f2;border-radius:6px;font-size:13px;color:#444;line-height:1.6;font-family:Arial,sans-serif;">
        ${escapeHtml(params.observaciones)}
      </p>
      <p style="margin:0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.linkEstado}" style="color:#518610;font-weight:bold;text-decoration:none;">
          Consultar estado del código (solo consulta)
        </a>
      </p>
    </td>
  </tr>`;
}

/** Credenciales de acceso al crear usuario en el módulo. */
export function buildUsuarioCredencialesBody(params: {
  nombre: string;
  usuario: string;
  contraseña: string;
  generadaAutomaticamente?: boolean;
  linkLogin?: string;
}): string {
  const avisoGen = params.generadaAutomaticamente
    ? `<p style="margin:12px 0 0;font-size:13px;color:#888888;line-height:1.6;font-family:Arial,sans-serif;">
        Esta contraseña fue generada automáticamente. Le recomendamos cambiarla después de iniciar sesión.
      </p>`
    : '';
  const loginLink = params.linkLogin
    ? `<p style="margin:20px 0 0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.linkLogin}" style="color:#518610;font-weight:bold;text-decoration:none;">Ir al inicio de sesión</a>
      </p>`
    : '';

  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 16px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Hola <strong>${params.nombre}</strong>, se creó su usuario para el <strong>módulo de gestión de proyectos EMCALI</strong>.
        Utilice los siguientes datos para ingresar:
      </p>
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9f9f9;border-radius:6px;padding:12px;">
        <tr>
          <td style="padding:8px 12px;font-size:13px;color:#888888;font-family:Arial,sans-serif;">Usuario</td>
          <td style="padding:8px 12px;font-size:14px;font-weight:bold;color:#333;font-family:Arial,sans-serif;">${params.usuario}</td>
        </tr>
        <tr>
          <td style="padding:8px 12px;font-size:13px;color:#888888;font-family:Arial,sans-serif;">Contraseña</td>
          <td style="padding:8px 12px;font-size:14px;font-weight:bold;color:#333;font-family:Arial,sans-serif;">${params.contraseña}</td>
        </tr>
      </table>
      ${avisoGen}
      <p style="margin:16px 0 0;font-size:13px;color:#777777;line-height:1.6;font-family:Arial,sans-serif;">
        Por seguridad, no comparta estas credenciales. Si no solicitó esta cuenta, contacte al administrador del sistema.
      </p>
      ${loginLink}
    </td>
  </tr>`;
}

/** Enlace para restablecer contraseña. */
export function buildRecuperacionClaveBody(params: {
  nombre: string;
  usuario: string;
  linkRestablecer: string;
  horasValidez: number;
}): string {
  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 16px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Hola <strong>${params.nombre}</strong>, recibimos una solicitud para restablecer la contraseña de su cuenta
        (<strong>${params.usuario}</strong>) en el módulo de proyectos EMCALI.
      </p>
      <p style="margin:0 0 12px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Haga clic en el siguiente enlace para definir una nueva contraseña. El enlace es válido por
        <strong>${params.horasValidez} hora(s)</strong>:
      </p>
      <p style="margin:16px 0;font-size:14px;font-family:Arial,sans-serif;">
        <a href="${params.linkRestablecer}" style="color:#518610;font-weight:bold;text-decoration:none;">
          Restablecer contraseña
        </a>
      </p>
      <p style="margin:0;font-size:12px;color:#999999;line-height:1.6;font-family:Arial,sans-serif;word-break:break-all;">
        Si el botón no funciona, copie y pegue esta URL en su navegador:<br />${params.linkRestablecer}
      </p>
      <p style="margin:16px 0 0;font-size:13px;color:#888888;line-height:1.6;font-family:Arial,sans-serif;">
        Si usted no solicitó este cambio, ignore este correo; su contraseña actual no se modificará.
      </p>
    </td>
  </tr>`;
}

/** Cuerpo HTML de prueba del servicio de correo. */
export function buildPruebaCorreoBody(): string {
  return `<tr>
    <td bgcolor="#ffffff" style="background-color:#ffffff;padding:0 32px 24px;">
      <p style="margin:0 0 12px;font-size:14px;color:#555555;line-height:1.7;font-family:Arial,sans-serif;">
        Este es un <strong>correo de prueba</strong> del módulo de proyectos EMCALI.
      </p>
      <p style="margin:0;font-size:13px;color:#777777;line-height:1.6;font-family:Arial,sans-serif;">
        Fecha/hora: ${new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' })}<br />
        Si recibió este mensaje, la integración con el servicio externo de correo respondió correctamente.
      </p>
    </td>
  </tr>`;
}
