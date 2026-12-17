import type { SkillAxis } from '../types/learning';
import type { QuestionKind } from './quizGenerator';

export const SKILL_AXES: SkillAxis[] = ['comp', 'listen', 'prod', 'ctx'];

export const SKILL_LABELS: Record<SkillAxis, { label: string; desc: string }> = {
  comp: {
    label: 'Compréhension',
    desc: 'Lire un hanzi et retrouver son sens, son pinyin ou relier des paires',
  },
  listen: {
    label: 'Écoute',
    desc: 'Reconnaître le caractère, le pinyin ou le sens à partir de la piste MP3',
  },
  prod: {
    label: 'Production / Écriture',
    desc: 'Retrouver ou assembler les caractères chinois et produire les tons exacts de chaque syllabe',
  },
  ctx: {
    label: 'Contexte',
    desc: 'Compléter une phrase, remettre ses mots dans l’ordre ou répondre à un mini-dialogue',
  },
};

export const SKILL_BY_KIND: Record<QuestionKind, SkillAxis> = {
  'hanzi-to-fr': 'comp',
  'hanzi-to-pinyin': 'comp',
  'pair-match': 'comp',
  'true-false': 'comp',
  'audio-to-hanzi': 'listen',
  'audio-to-pinyin': 'listen',
  'audio-to-fr': 'listen',
  'fr-to-hanzi': 'prod',
  'char-build': 'prod',
  'tone-pick': 'prod',
  'sentence-cloze': 'ctx',
  'sentence-order': 'ctx',
  dialogue: 'ctx',
  'usage-context': 'ctx',
};

export const KNOWN_QUESTION_KINDS: QuestionKind[] = Object.keys(SKILL_BY_KIND) as QuestionKind[];

export function getSkillForKind(kind: string): SkillAxis | null {
  if (Object.prototype.hasOwnProperty.call(SKILL_BY_KIND, kind)) {
    return SKILL_BY_KIND[kind as QuestionKind];
  }
  return null;
}
