import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const front = new URL('../../twenty-front/', import.meta.url);
const frontRequire = createRequire(new URL('package.json', front));
const { build } = frontRequire('esbuild');
const { transform } = frontRequire('@swc/core');
const components = fileURLToPath(
  new URL('src/modules/r26-prod/components/', front),
);
const pages = Array.from(
  { length: 16 },
  (_, index) => `R26Batch${index + 1}ConsolePage`,
);
const { outputFiles } = await build({
  stdin: {
    contents: `
    import '../testing/activateEnglish';
    import {createRoot} from 'react-dom/client';
    import {R26ProdHubPage} from './R26ProdHubPage';
    ${pages.map((page) => `import {${page}} from './${page}';`).join('\n')}
    const pages=[${pages.join(',')}];
    const index=Number(location.pathname.split('batch')[1])-1;
    const Page=pages[index]??R26ProdHubPage;
    createRoot(document.getElementById('root')).render(<Page/>);`,
    resolveDir: components,
    loader: 'tsx',
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  jsx: 'automatic',
  plugins: [
    {
      name: 'r26-lingui',
      setup(builder) {
        builder.onLoad(
          { filter: /[/\\]r26-prod[/\\].*\.tsx?$/ },
          async ({ path }) => {
            const result = await transform(await readFile(path, 'utf8'), {
              filename: path,
              swcrc: false,
              configFile: false,
              jsc: {
                target: 'es2022',
                parser: { syntax: 'typescript', tsx: path.endsWith('.tsx') },
                transform: { react: { runtime: 'automatic' } },
                experimental: {
                  plugins: [
                    [
                      frontRequire.resolve('@lingui/swc-plugin'),
                      { stripNonEssentialFields: true },
                    ],
                  ],
                },
              },
            });
            return { contents: result.code, loader: 'js' };
          },
        );
      },
    },
  ],
  bundle: true,
  minify: true,
  write: false,
});
export const bundle = outputFiles[0].contents;
