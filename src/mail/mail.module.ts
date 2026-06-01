import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MailController } from './mail.controller';
import { EmcaliMailService } from './emcali-mail.service';
import { ProyectosNotificacionesService } from './proyectos-notificaciones.service';
import { UsuariosNotificacionesService } from './usuarios-notificaciones.service';

@Module({
  imports: [
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'proyectos-secret',
    }),
  ],
  controllers: [MailController],
  providers: [EmcaliMailService, ProyectosNotificacionesService, UsuariosNotificacionesService],
  exports: [EmcaliMailService, ProyectosNotificacionesService, UsuariosNotificacionesService],
})
export class MailModule {}
