import { i18n } from '@lingui/core';
import {
  APP_LOCALES,
  getLocaleTextDirection,
  SOURCE_LOCALE,
} from 'twenty-shared/translations';

let latestRequestedLocale: keyof typeof APP_LOCALES | undefined;

const loadCatalog = (locale: keyof typeof APP_LOCALES) =>
  import(`../../locales/generated/${locale}.ts`);

const applyDocumentLocale = (locale: keyof typeof APP_LOCALES) => {
  document.documentElement.lang = locale;
  document.documentElement.dir = getLocaleTextDirection(locale);
};

export const dynamicActivate = async (locale: keyof typeof APP_LOCALES) => {
  if (!Object.values(APP_LOCALES).includes(locale)) {
    // oxlint-disable-next-line no-console
    console.warn(`Invalid locale "${locale}", defaulting to "en"`);
    locale = SOURCE_LOCALE;
  }

  latestRequestedLocale = locale;

  // load() and activate() always emit "change", which hands every useLingui consumer a new t
  if (i18n.locale === locale) {
    applyDocumentLocale(locale);
    return;
  }

  // Match Lingui's configured source locale when a translated catalog predates
  // a new feature. Loading failures must still reject the activation.
  const [{ messages }, source] = await Promise.all([
    loadCatalog(locale),
    locale === SOURCE_LOCALE ? undefined : loadCatalog(SOURCE_LOCALE),
  ]);

  if (latestRequestedLocale !== locale) {
    return;
  }

  if (i18n.locale === locale) {
    applyDocumentLocale(locale);
    return;
  }

  i18n.load(locale, source ? { ...source.messages, ...messages } : messages);
  i18n.activate(locale);
  applyDocumentLocale(locale);
};
