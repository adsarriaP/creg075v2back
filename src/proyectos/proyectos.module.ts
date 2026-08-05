import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MailModule } from '../mail/mail.module';
import { ProyectosController } from './proyectos.controller';
import { ProyectosService } from './proyectos.service';
import { JwtAuthGuard } from '../proyectos-auth/jwt-auth.guard';

@Module({
  imports: [
    MailModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'proyectos-secret',
    }),
  ],
  controllers: [ProyectosController],
  providers: [ProyectosService, JwtAuthGuard],
})
export class ProyectosModule {}
