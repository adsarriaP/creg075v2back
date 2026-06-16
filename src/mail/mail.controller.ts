import { BadRequestException, Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../proyectos-auth/jwt-auth.guard';
import { EmcaliMailService } from './emcali-mail.service';
import { PruebaCorreoDto } from './dto/prueba-correo.dto';
import { buildEmcaliMailHtml, buildEmcaliMailSubject, buildPruebaCorreoBody } from './emcali-mail.template';

@Controller('mail')
export class MailController {
  constructor(private readonly mailService: EmcaliMailService) {}

  @UseGuards(JwtAuthGuard)
  @Get('config')
  configuracion() {
    return this.mailService.estadoConfiguracion();
  }

  /**
   * Prueba de envío al servicio communal_services/mail/send.
   * Requiere JWT. Destino: body.to o variable EMCALI_MAIL_TEST_TO.
   */
  @UseGuards(JwtAuthGuard)
  @Post('prueba')
  async prueba(@Body() body: PruebaCorreoDto) {
    const to = String(body?.to || process.env.EMCALI_MAIL_TEST_TO || '').trim();
    if (!to) {
      throw new BadRequestException(
        'Indique el correo destino en el body (to) o configure EMCALI_MAIL_TEST_TO en el servidor.',
      );
    }

    const emailSimple = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailSimple.test(to)) {
      throw new BadRequestException(`El correo destino no es válido: ${to}`);
    }

    const cc = (body?.cc || []).filter((c) => emailSimple.test(c));
    if (body?.cc?.length && cc.length !== body.cc.length) {
      throw new BadRequestException(
        'Revise los correos en CC: todos deben tener formato válido (ej. usuario@dominio.com).',
      );
    }

    const title = body?.title?.trim() || 'Prueba de correo — Gestión de proyectos';
    const subject =
      body?.subject?.trim() || buildEmcaliMailSubject('PRUEBA - Confirmación servicio de correo - Proyectos');

    const html = buildEmcaliMailHtml({
      title,
      bodyHtml: buildPruebaCorreoBody(),
    });

    const servicio = await this.mailService.enviarCorreo({
      to,
      subject,
      html,
      cc: cc.length ? cc : undefined,
    });

    return {
      ok: true,
      destinatario: to,
      subject,
      servicio,
    };
  }
}
