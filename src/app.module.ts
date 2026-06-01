import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ProyectosAuthModule } from './proyectos-auth/proyectos-auth.module';
import { ProyectosModule } from './proyectos/proyectos.module';
import { UsuariosModule } from './usuarios/usuarios.module';
import { MailModule } from './mail/mail.module';
import { DatabaseModule } from './database/database.module';

@Module({
  imports: [
    ConfigModule.forRoot(),
    DatabaseModule,
    TypeOrmModule.forRoot({
      type: 'mysql',
      host: process.env.DB_HOST,
      port: +process.env.DB_PORT,
      username: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      autoLoadEntities: true,
      synchronize: false,
    }),
    ProyectosAuthModule,
    ProyectosModule,
    UsuariosModule,
    MailModule,
  ],
  controllers: [],
  providers: [],
})
export class AppModule {}
