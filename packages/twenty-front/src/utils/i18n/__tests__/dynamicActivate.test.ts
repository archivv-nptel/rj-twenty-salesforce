import { i18n } from '@lingui/core';

import { dynamicActivate } from '~/utils/i18n/dynamicActivate';

describe('dynamicActivate', () => {
  it('lays the document out right to left for a right-to-left locale', async () => {
    await dynamicActivate('he-IL');

    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('he-IL');
  });

  it('lays it back out left to right when the locale changes', async () => {
    await dynamicActivate('ar-SA');
    await dynamicActivate('fr-FR');

    expect(document.documentElement.dir).toBe('ltr');
    expect(document.documentElement.lang).toBe('fr-FR');
  });

  it('keeps the document attributes in sync when the locale is already active', async () => {
    await dynamicActivate('he-IL');
    document.documentElement.lang = '';
    document.documentElement.dir = '';

    await dynamicActivate('he-IL');

    expect(document.documentElement.lang).toBe('he-IL');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('does not notify listeners when the locale is already active', async () => {
    await dynamicActivate('fr-FR');
    const onChange = jest.fn();
    const unsubscribe = i18n.on('change', onChange);

    await dynamicActivate('fr-FR');

    unsubscribe();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('activates once when the same locale is requested twice concurrently', async () => {
    await dynamicActivate('en');
    const onChange = jest.fn();
    const unsubscribe = i18n.on('change', onChange);

    await Promise.all([dynamicActivate('de-DE'), dynamicActivate('de-DE')]);

    unsubscribe();
    expect(i18n.locale).toBe('de-DE');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('keeps the latest requested locale when an earlier activation resolves last', async () => {
    await dynamicActivate('en');

    const pendingFrench = dynamicActivate('fr-FR');
    await dynamicActivate('en');
    await pendingFrench;

    expect(i18n.locale).toBe('en');
    expect(document.documentElement.lang).toBe('en');
  });

  it('uses source messages for new controls without overriding existing translations', async () => {
    const { messages: french } = await import('~/locales/generated/fr-FR');
    const { messages: english } = await import('~/locales/generated/en');
    const translated = Object.keys(french).find(
      (id) =>
        Array.isArray(french[id]) &&
        french[id].length === 1 &&
        typeof french[id][0] === 'string' &&
        JSON.stringify(french[id]) !== JSON.stringify(english[id]),
    );
    if (!translated) {
      throw new Error('Expected a translated French message');
    }
    const undo = Object.keys(english).find(
      (id) => JSON.stringify(english[id]) === '["Undo merge"]',
    );
    if (!undo) {
      throw new Error('Undo merge is missing from the English catalog');
    }

    await dynamicActivate('en');
    await dynamicActivate('fr-FR');
    expect(i18n._(translated)).toEqual(french[translated][0]);
    expect(i18n._(undo)).toEqual((french[undo] ?? english[undo])[0]);
    expect(i18n.locale).toBe('fr-FR');
  });

  it('falls back to the source locale for an unknown one', async () => {
    await dynamicActivate('zz-ZZ' as 'en');

    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });
});
