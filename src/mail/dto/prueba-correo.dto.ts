import { Transform } from 'class-transformer';
import { IsArray, IsEmail, IsOptional, IsString } from 'class-validator';

const vacioAUndefined = ({ value }: { value: unknown }) => {
  if (value === null || value === undefined) return undefined;
  const s = String(value).trim();
  return s === '' ? undefined : s;
};

const normalizarCc = ({ value }: { value: unknown }) => {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const list = value.map((v) => String(v).trim()).filter(Boolean);
    return list.length ? list : undefined;
  }
  const s = String(value).trim();
  if (!s) return undefined;
  const list = s.split(/[,;]/).map((v) => v.trim()).filter(Boolean);
  return list.length ? list : undefined;
};

export class PruebaCorreoDto {
  @Transform(vacioAUndefined)
  @IsOptional()
  @IsEmail({}, { message: 'to debe ser un correo válido' })
  to?: string;

  @IsOptional()
  @IsString()
  subject?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @Transform(normalizarCc)
  @IsOptional()
  @IsArray()
  @IsEmail({}, { each: true, message: 'cada valor en cc debe ser un correo válido' })
  cc?: string[];
}
