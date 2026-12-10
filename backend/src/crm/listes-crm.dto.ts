import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

// Édition d'une liste du dossier CRM (Réglages › Administration, lot 1b) :
// la liste entière, dans l'ordre voulu. Sans `cle` : nouvelle valeur (clé
// tirée du libellé par le serveur).
export class ValeurListeSaisieDto {
  @IsOptional() @IsString() @Matches(/^[a-z0-9_]{1,40}$/) cle?: string;
  @IsString() @MaxLength(80) libelle!: string;
  @IsBoolean() archivee!: boolean;
}

// La liste telle que l'écran l'a chargée, dans l'ordre : le serveur refuse
// (409) si elle a changé depuis.
export class ValeurListeAttendueDto {
  @IsString() @Matches(/^[a-z0-9_]{1,40}$/) cle!: string;
  @IsString() @MaxLength(80) libelle!: string;
  @IsBoolean() archivee!: boolean;
}

export class MajListeCrmDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3, { message: 'Motif obligatoire.' })
  @MaxLength(500)
  motif!: string;
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ValeurListeAttendueDto)
  attendu!: ValeurListeAttendueDto[];
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ValeurListeSaisieDto)
  valeurs!: ValeurListeSaisieDto[];
}
