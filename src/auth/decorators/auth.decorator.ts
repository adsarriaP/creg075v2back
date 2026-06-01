import { Role } from "../../common/enums/rol.enum";
import {roles} from './rol.decorator'
import { applyDecorators, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../guard/auth.guard";
import { RolesGuard } from "../guard/roles.guard";


export function Auth(role: Role){
    return applyDecorators(
        roles(role),
        UseGuards(AuthGuard, RolesGuard)
    );

}