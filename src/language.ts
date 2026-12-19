import {name} from '../manifest.json';

// A recovery drawing must have a string source even with an invalid manifest.
const manifestName: unknown = name;
export const pluginName =
  typeof manifestName === 'string' && manifestName.trim()
    ? manifestName
    : 'Canvas Pro';

let language: 'personal' | 'zh' | 'en' = 'personal';

export function setReleaseLanguage(locale: string) {
  language = /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en';
}

export function label(zh: string, en: string, personal = zh): string {
  if (language === 'personal') return personal;
  return language === 'zh' ? zh : en;
}
