export {name as pluginName} from '../manifest.json';

let language: 'personal' | 'zh' | 'en' = 'personal';

export function setReleaseLanguage(locale: string) {
  language = /^zh(?:[-_]|$)/i.test(locale) ? 'zh' : 'en';
}

export function label(zh: string, en: string, personal = zh): string {
  if (language === 'personal') return personal;
  return language === 'zh' ? zh : en;
}
