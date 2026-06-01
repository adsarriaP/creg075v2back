import { Module } from '@nestjs/common';
import { UsuariosService } from './usuarios.service';
import { UsuariosController } from './usuarios.controller';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Usuario } from './entities/usuario.entity';
import { LogModule } from 'src/log/log.module';
import { Log } from 'src/log/entities/log.entity';
import { JwtModule } from '@nestjs/jwt';
import { MailModule } from '../mail/mail.module';

@Module({
  imports:[
    MailModule,
    TypeOrmModule.forFeature([Usuario, Log]),
    LogModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'proyectos-secret',
      signOptions: { expiresIn: '1d' },
    }),
  ],
  controllers: [UsuariosController],
  providers: [UsuariosService],
  exports:[
    TypeOrmModule, UsuariosService
  ]
})
export class UsuariosModule {}
