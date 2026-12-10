import { Type } from 'class-transformer';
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

export class MajListeCrmDto {
  @IsString() @MinLength(3, { message: 'Motif obligatoire.' }) @MaxLength(500) motif!: string;
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ValeurListeSaisieDto)
  valeurs!: ValeurListeSaisieDto[];
}
