import type { Plugin, PreviewOptions } from 'vite';
export function localPreviewParts(origin: string | undefined, token: string | undefined, port?: number): {
  allowedHosts: string[];
  plugins: Plugin[];
  preview: PreviewOptions;
};
