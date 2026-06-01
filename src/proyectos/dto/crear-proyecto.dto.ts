import {
  IsDateString,
  IsEmail,
  IsNumberString,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CrearProyectoDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  codigo: string;

  @IsString()
  @MaxLength(180)
  nombre: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  solicitante?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  tipo_proyecto?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  nivel_tension?: string;

  @IsOptional()
  @IsNumberString()
  capacidad_mva?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  municipio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  responsable_emcali?: string;

  @IsEmail()
  @MaxLength(180)
  correo_notificacion: string;

  @IsOptional()
  @IsDateString()
  fecha_radicado?: string;

  @IsOptional()
  @IsString()
  created_by?: string;

  @IsOptional()
  @IsString()
  solicitud_resumen_json?: string;
}
