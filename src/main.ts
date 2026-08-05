import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { Logger, ValidationPipe } from '@nestjs/common';
//import { HttpExceptionFilter } from './common/filters/http-exception';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const logger = new Logger('bootstrap');
  //app.useGlobalFilters(new HttpExceptionFilter());
  app.setGlobalPrefix('proyectos');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  const corsOrigins = String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (corsOrigins.length) {
    app.enableCors({
      origin: corsOrigins,
      credentials: true,
      methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    });
    logger.log(`CORS activo para: ${corsOrigins.join(', ')}`);
  } else {
    app.enableCors();
  }
  await app.listen(process.env.PORT, '0.0.0.0');
  logger.log(`App proyectos corriendo en el puerto ${process.env.PORT}`);
}
bootstrap();
