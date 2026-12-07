import { DEFAULT_FAVICON_BASE_URL } from '../../constants/TwentyIconsBaseUrl';

const getFaviconBaseUrl = () => {
  const runtime = globalThis as typeof globalThis & {
    _env_?: { FAVICON_BASE_URL?: string };
  };

  return (
    runtime._env_?.FAVICON_BASE_URL ||
    (typeof process !== 'undefined'
      ? process.env.FAVICON_BASE_URL
      : undefined) ||
    DEFAULT_FAVICON_BASE_URL
  );
};

export const sanitizeURL = (link: string | null | undefined) => {
  return link
    ? link
        .replace(/(^https?:\/\/)/i, '')
        .replace(/(^www\.)/i, '')
        .replace(/\/$/, '')
    : '';
};

export const getLogoUrlFromDomainName = (
  domainName?: string,
): string | undefined => {
  const sanitizedDomain = sanitizeURL(domainName);
  return sanitizedDomain
    ? `${getFaviconBaseUrl().replace(/\/+$/, '')}/${encodeURIComponent(sanitizedDomain)}`
    : undefined;
};
