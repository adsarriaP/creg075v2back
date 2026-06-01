import { IsEmail } from 'class-validator';

export class OlvidoClaveDto {
  @IsEmail({}, { message: 'Indique un correo electrónico válido.' })
  correo: string;
}
