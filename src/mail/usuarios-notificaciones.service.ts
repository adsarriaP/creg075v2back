import { Injectable, Logger } from '@nestjs/common';
import { EmcaliMailService } from './emcali-mail.service';
import {
  buildEmcaliMailHtml,
  buildEmcaliMailSubject,
  buildRecuperacionClaveBody,
  buildUsuarioCredencialesBody,
  getAppLogoUrl,
} from './emcali-mail.template';

@Injectable()
export class UsuariosNotificacionesService {
  private readonly logger = new Logger(UsuariosNotificacionesService.name);

  constructor(private readonly mail: EmcaliMailService) {}

  private getFrontBaseUrl(): string {
    return String(process.env.APP_PUBLIC_URL || process.env.FRONT_PUBLIC_URL || '')
      .trim()
      .replace(/\/$/, '');
  }

  private linkLogin(): string {
    const base = this.getFrontBaseUrl();
    return base ? `${base}/` : '/';
  }

  private safe(fn: () => Promise<void>): void {
    void fn().catch((err) => {
      this.logger.warn(`Correo de usuario omitido: ${err?.message || err}`);
    });
  }

  notificarUsuarioCreado(params: {
    to: string;
    nombre: string;
    usuario: string;
    contraseña: string;
    generadaAutomaticamente: boolean;
  }): void {
    this.safe(async () => {
      const html = buildEmcaliMailHtml({
        title: 'Su cuenta en proyectos EMCALI',
        subtitle: 'CREDENCIALES DE ACCESO',
        logoUrl: getAppLogoUrl(),
        bodyHtml: buildUsuarioCredencialesBody({
          nombre: params.nombre,
          usuario: params.usuario,
          contraseña: params.contraseña,
          generadaAutomaticamente: params.generadaAutomaticamente,
          linkLogin: this.linkLogin(),
        }),
      });
      await this.mail.enviarCorreo({
        to: params.to,
        subject: buildEmcaliMailSubject('Acceso al módulo de proyectos - credenciales'),
        html,
      });
    });
  }

  notificarRecuperacionClave(params: {
    to: string;
    nombre: string;
    usuario: string;
    token: string;
    horasValidez: number;
  }): void {
    this.safe(async () => {
      const base = this.getFrontBaseUrl();
      const link = base
        ? `${base}/restablecer-clave?token=${encodeURIComponent(params.token)}`
        : `/restablecer-clave?token=${encodeURIComponent(params.token)}`;

      const html = buildEmcaliMailHtml({
        title: 'Restablecer contraseña',
        subtitle: 'RECUPERACIÓN DE ACCESO',
        logoUrl: getAppLogoUrl(),
        bodyHtml: buildRecuperacionClaveBody({
          nombre: params.nombre,
          usuario: params.usuario,
          linkRestablecer: link,
          horasValidez: params.horasValidez,
        }),
      });
      await this.mail.enviarCorreo({
        to: params.to,
        subject: buildEmcaliMailSubject('Restablecer contraseña - módulo de proyectos'),
        html,
      });
    });
  }
}
