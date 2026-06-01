import { SetMetadata } from '@nestjs/common';
import { Role } from '../../common/enums/rol.enum';


export const ROLES_KEY= 'roles';
export const roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
