import { APP_LOCALES } from 'twenty-shared/translations';

import { I18nService } from 'src/engine/core-modules/i18n/i18n.service';
import { RecordExportException } from 'src/engine/core-modules/record-export/record-export.exception';
import { parseRecordExportQueryOrThrow } from 'src/engine/core-modules/record-export/utils/parse-record-export-query-or-throw.util';

describe('invalid export query feedback', () => {
  const translations = new I18nService();

  beforeAll(async () => {
    await translations.loadTranslations();
  });

  it('renders the literal GraphQL example in every compiled locale', () => {
    expect.assertions(2 + Object.keys(APP_LOCALES).length * 2);

    try {
      parseRecordExportQueryOrThrow({
        query: 'query {',
        graphQLResolverNameMap: {},
        flatObjectMetadataMaps: { byUniversalIdentifier: {} },
      });
    } catch (error) {
      if (!(error instanceof RecordExportException)) {
        throw error;
      }

      expect(error.code).toBe('INVALID_QUERY');
      expect(error.statusCode).toBe(400);

      const descriptor = error.userFriendlyMessage;

      for (const locale of Object.values(APP_LOCALES)) {
        const i18n = translations.getI18nInstance(locale);

        expect(i18n.messages).toHaveProperty(descriptor.id);
        expect(i18n._(descriptor)).toContain(
          '{ companies { edges { node { name } } } }',
        );
      }
    }
  });
});
