import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import axios from 'axios';
import {
  buildConfirmacionDatosBasicosBody,
  buildEmcaliMailHtml,
  buildEmcaliMailSubject,
  buildPruebaCorreoBody,
  getAppLogoUrl,
} from './emcali-mail.template';

export type CorreoAdjuntoPayload = {
  filename: string;
  content: string;
  encoding?: 'base64';
  contentType?: string;
};

export type EnviarCorreoPayload = {
  to: string;
  subject: string;
  html: string;
  cc?: string[];
  attachments?: CorreoAdjuntoPayload[];
};

export type RespuestaServicioCorreo = {
  ejecuto: boolean;
  mensaje: string;
};

@Injectable()
export class EmcaliMailService {
  private readonly logger = new Logger(EmcaliMailService.name);

  private getServiceUrl(): string {
    const url = String(
      process.env.EMCALI_MAIL_SERVICE_URL ||
        'https://numeracioncontratosbk.emcali.com.co/communal_services/mail/send',
    ).trim();
    if (!url) {
      throw new BadRequestException('EMCALI_MAIL_SERVICE_URL no está configurada.');
    }
    return url;
  }

  async enviarCorreo(payload: EnviarCorreoPayload): Promise<RespuestaServicioCorreo> {
    const to = String(payload.to || '').trim();
    if (!to) {
      throw new BadRequestException('El destinatario (to) es obligatorio.');
    }
    const subject = String(payload.subject || '').trim();
    if (!subject) {
      throw new BadRequestException('El asunto (subject) es obligatorio.');
    }
    const html = String(payload.html || '').trim();
    if (!html) {
      throw new BadRequestException('El contenido HTML es obligatorio.');
    }

    const body: Record<string, unknown> = { to, subject, html };
    const cc = (payload.cc || []).map((c) => String(c).trim()).filter(Boolean);
    if (cc.length) body.cc = cc;
    if (payload.attachments?.length) {
      body.attachments = payload.attachments.map((a) => ({
        filename: String(a.filename || 'adjunto').trim(),
        content: String(a.content || ''),
        encoding: a.encoding || 'base64',
        ...(a.contentType ? { contentType: a.contentType } : {}),
      }));
    }

    const url = this.getServiceUrl();
    this.logger.log(`Enviando correo a ${to} — ${subject}`);

    try {
      const response = await axios.post<RespuestaServicioCorreo>(url, body, {
        headers: { 'Content-Type': 'application/json' },
        timeout: Number(process.env.EMCALI_MAIL_TIMEOUT_MS || 30000),
        validateStatus: () => true,
      });

      const data = response.data;
      const ejecuto = data?.ejecuto === true;
      const mensaje = String(data?.mensaje ?? response.statusText ?? 'sin mensaje');

      if (response.status < 200 || response.status >= 300 || !ejecuto) {
        this.logger.error(
          `Servicio correo respondió HTTP ${response.status}: ${JSON.stringify(data)}`,
        );
        throw new BadGatewayException({
          message: 'El servicio de correo no confirmó el envío.',
          httpStatus: response.status,
          servicio: data ?? null,
        });
      }

      this.logger.log(`Correo enviado: ${mensaje}`);
      return { ejecuto: true, mensaje };
    } catch (err: any) {
      if (err instanceof BadGatewayException || err instanceof BadRequestException) {
        throw err;
      }
      const detalle = err?.response?.data ?? err?.message ?? 'Error desconocido';
      this.logger.error(`Fallo al llamar servicio de correo: ${JSON.stringify(detalle)}`);
      throw new BadGatewayException({
        message: 'No fue posible contactar el servicio externo de correo.',
        detalle,
      });
    }
  }

  async enviarPrueba(destinatario: string, cc?: string[]): Promise<RespuestaServicioCorreo> {
    const html = buildEmcaliMailHtml({
      title: 'Prueba de correo — Gestión de proyectos',
      subtitle: 'NOTIFICACIÓN DE PROCESO',
      bodyHtml: buildPruebaCorreoBody(),
      logoUrl: getAppLogoUrl(),
    });
    return this.enviarCorreo({
      to: destinatario,
      subject: buildEmcaliMailSubject('PRUEBA - Confirmación servicio de correo - Proyectos'),
      html,
      cc,
    });
  }

  async enviarConfirmacionDatosBasicos(params: {
    to: string;
    codigo: string;
    nombre: string;
    solicitante?: string;
    correo?: string;
    municipio?: string;
    tipoProyecto?: string;
    cc?: string[];
  }): Promise<RespuestaServicioCorreo> {
    const html = buildEmcaliMailHtml({
      title: 'Registro de solicitud de proyecto',
      subtitle: 'CONFIRMACIÓN DE SOLICITUD',
      bodyHtml: buildConfirmacionDatosBasicosBody(params),
      logoUrl: getAppLogoUrl(),
    });
    return this.enviarCorreo({
      to: params.to,
      subject: buildEmcaliMailSubject('Confirmación de solicitud', params.codigo),
      html,
      cc: params.cc,
    });
  }

  estadoConfiguracion() {
    const url = this.getServiceUrl();
    const masked = url.replace(/^(https?:\/\/[^/]+).*/, '$1/...');
    return {
      servicio_url: masked,
      timeout_ms: Number(process.env.EMCALI_MAIL_TIMEOUT_MS || 30000),
      correo_prueba_default: process.env.EMCALI_MAIL_TEST_TO || null,
    };
  }
}
