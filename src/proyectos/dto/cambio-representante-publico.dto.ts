import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class CrearCambioRepresentantePublicoDto {
  @IsString()
  @MaxLength(40)
  proyecto_codigo: string;

  @IsString()
  @MaxLength(200)
  nombre_solicitante: string;

  @IsString()
  @MaxLength(200)
  cargo_solicitante: string;

  @IsString()
  @MaxLength(32)
  cedula_solicitante: string;

  @IsString()
  @MaxLength(200)
  representante_anterior: string;

  @IsString()
  @MaxLength(200)
  nuevo_representante: string;

  @IsString()
  @MaxLength(32)
  cedula_nuevo_representante: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  observaciones?: string;
}

export class AdjuntoCambioRepresentantePublicoDto {
  @IsString()
  @MaxLength(40)
  proyecto_codigo: string;

  @IsString()
  @MaxLength(32)
  cedula_solicitante: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  etiqueta?: string;
}

export class ResolverCambioRepresentanteDto {
  @IsIn(['aprobado', 'rechazado'])
  decision: 'aprobado' | 'rechazado';

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  comentario_admin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  updated_by?: string;
}
