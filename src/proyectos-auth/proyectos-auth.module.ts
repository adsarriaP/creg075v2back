import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MailModule } from '../mail/mail.module';
import { EmcaliDirectoryService } from './emcali-directory.service';
import { ProyectosAuthController } from './proyectos-auth.controller';
import { ProyectosAuthService } from './proyectos-auth.service';

@Module({
  imports: [
    MailModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'proyectos-secret',
      signOptions: { expiresIn: '8h' },
    }),
  ],
  controllers: [ProyectosAuthController],
  providers: [ProyectosAuthService, EmcaliDirectoryService],
  exports: [JwtModule, ProyectosAuthService],
})
export class ProyectosAuthModule {}
