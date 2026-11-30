// Aspect-ratio templates. Sizes are in px. "safe" = margins that keep text clear of platform UI.
export type RatioKey = '9:16' | '16:9' | '1:1' | '4:5';
export type Template = {
  key: RatioKey; id: string; width: number; height: number;
  safe: {top: number; bottom: number; side: number};
  title: number; body: number; small: number;
};
export const TEMPLATES: Record<RatioKey, Template> = {
  '9:16': {key: '9:16', id: 'Main-9x16', width: 1080, height: 1920, safe: {top: 220, bottom: 380, side: 90}, title: 112, body: 66, small: 42},
  '16:9': {key: '16:9', id: 'Main-16x9', width: 1920, height: 1080, safe: {top: 90, bottom: 110, side: 160}, title: 100, body: 58, small: 36},
  '1:1': {key: '1:1', id: 'Main-1x1', width: 1080, height: 1080, safe: {top: 110, bottom: 130, side: 90}, title: 94, body: 56, small: 36},
  '4:5': {key: '4:5', id: 'Main-4x5', width: 1080, height: 1350, safe: {top: 150, bottom: 220, side: 90}, title: 100, body: 60, small: 38},
};
